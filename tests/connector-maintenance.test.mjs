import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import test from "node:test";
import { createWordPressClient, WordPressError } from "@/lib/wordpress/client";
import { maintainConnector } from "@/lib/wordpress/connector-maintenance";
import { connectorRelease } from "@/lib/wordpress/connector-release";

const baseUrl = "https://site.test";
const release = { version: "2.5.0", authorize: (site) => ({ site }) };
const status = (version, managed = true) => ({ plugin_version: version, managed_updates: managed, site_url: baseUrl });

async function run(initial, { operation = "update", post, after } = {}) {
  const calls = [];
  const client = {
    async getStatus() {
      calls.push("GET");
      return calls.length === 1 ? initial : after;
    },
    async updateConnector(payload) {
      calls.push(["POST", payload]);
      return post?.();
    },
  };
  return { result: await maintainConnector({ client, baseUrl, operation, release }), calls };
}

test("checks, legacy versions, invalid status, wrong sites and downgrades make no writes", async () => {
  for (const [initial, operation, expected] of [
    [status("2.4.0"), "check", "available"],
    [status("1.3.0", false), "update", "manual"],
    [status("2.3.0", false), "update", "manual"],
    [status("2.5.0"), "update", "current"],
    [status("2.10.0"), "update", "current"],
    [status("bad"), "update", "failed"],
    [{ ...status("2.4.0"), site_url: "https://other.test" }, "update", "failed"],
  ]) {
    const { calls, result } = await run(initial, { operation });
    assert.deepEqual(calls, ["GET"]);
    assert.equal(result.state, expected);
  }
});

test("an update requires a second live read, even if the POST timed out", async () => {
  const post = () => {
    throw new WordPressError("private error", { code: "timeout", retryable: true });
  };
  for (const [after, handler, state] of [
    [status("2.5.0"), post, "updated"],
    [status("2.4.0"), post, "failed"],
    [status("2.4.0"), undefined, "failed"],
    [null, undefined, "failed"],
  ]) {
    const { calls, result } = await run(status("2.4.0"), { post: handler, after });
    assert.deepEqual(calls, ["GET", ["POST", { site: baseUrl }], "GET"]);
    assert.equal(result.state, state);
    assert.doesNotMatch(JSON.stringify(result), /private error/);
  }
});

test("the packaged verification key authenticates only the exact site, release, digest and expiration", async () => {
  const env = {
    NEXT_PUBLIC_APP_URL: "https://dashboard.test",
    CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
  };
  const pkg = await connectorRelease(env);
  assert.deepEqual(pkg.zip, (await connectorRelease(env)).zip);
  const source = pkg.zip.toString();
  assert.ok(!source.includes(env.CREDENTIALS_ENCRYPTION_KEY) && !source.includes("__PN_UPDATE_KEY__"));
  const key = Buffer.from(source.match(/const KEY = '([^']+)'/)[1], "base64");
  const publicKey = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key]),
  });
  const payload = pkg.authorize(baseUrl + "/");
  const { site, version, digest, expires, signature } = payload;
  assert.equal(site, baseUrl);
  assert.equal(digest, createHash("sha256").update(pkg.zip).digest("hex"));
  assert.ok(expires > Date.now() / 1000 && expires <= Date.now() / 1000 + 180);
  const message = ["pn-connector-v1", site, version, digest, expires];
  const valid = (parts) => verify(null, Buffer.from(parts.join("\n")), publicKey, Buffer.from(signature, "base64"));
  assert.ok(valid(message));
  for (let i = 0; i < message.length; i++) assert.ok(!valid(message.with(i, "changed")));

  const client = createWordPressClient(
    { baseUrl, username: "editor", appPassword: "fixture" },
    {
      fetch: async (url, options) => {
        assert.equal(url, baseUrl + "/wp-json/publishing-network/v1/connector-update");
        assert.equal(options.method, "POST");
        assert.deepEqual(JSON.parse(options.body), payload);
        return Response.json({ changed: true });
      },
    },
  );
  assert.deepEqual(await client.updateConnector(payload), { changed: true });
});
