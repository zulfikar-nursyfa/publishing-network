import test from "node:test";
import assert from "node:assert/strict";
import { imageMode, resolveProvider } from "@/lib/images/providers";
import { mapSearchResponse, shutterstock } from "@/lib/images/shutterstock";
import { fixture, run, plan, photo, verdict } from "./discovery-fixture.mjs";
import { discoveryStep } from "@/lib/images/pipeline";

const env = {
  FEATURED_IMAGE_MODE: "shutterstock",
  SHUTTERSTOCK_CONSUMER_KEY: "k",
  SHUTTERSTOCK_CONSUMER_SECRET: "secret-key",
  SHUTTERSTOCK_API_TOKEN: "token",
  SHUTTERSTOCK_SUBSCRIPTION_ID: "sub",
  SHUTTERSTOCK_ENABLE_PURCHASES: "true",
};
const search = {
  search_id: "s9",
  data: [
    {
      id: "99",
      description: "A care visit",
      assets: { preview_1000: { url: "https://ak.picdn.net/shutterstock/99.jpg" } },
    },
  ],
};
const license = {
  data: [{ image_id: "99", license_id: "i77", download: { url: "https://download.shutterstock.com/signed-download" } }],
};
function adapter({ purchase = async () => license, results = search } = {}) {
  let row;
  const calls = [];
  const store = {
    current: async () => row,
    reserve: async (candidate) => {
      assert.equal(row, undefined);
      row = { candidate, status: "reserved", asset_id: candidate.id };
    },
    receipt: async (id, license_id) => {
      assert.equal(id, row.asset_id);
      Object.assign(row, { license_id, status: "licensed" });
    },
  };
  const fetchImpl = async (url, init) => {
    calls.push({ url: new URL(url), init });
    if (url.includes("/search?")) return Response.json(results);
    if (url.includes("/downloads")) return Response.json({ url: "https://download.shutterstock.com/retry" });
    assert.equal(row.status, "reserved");
    return Response.json(await purchase());
  };
  const provider = shutterstock({ env, fetchImpl, store });
  return { store, config: { mode: "shutterstock", provider }, calls };
}

test("stock credentials are optional, mode is explicit, and disabled purchasing makes zero calls", async () => {
  const { context } = fixture();
  for (const key of Object.keys(env).slice(1)) {
    const config = resolveProvider({ ...context, fetchImpl: assert.fail }, { ...env, [key]: "" });
    const result = await discoveryStep(context, null, assert.fail, { config, generate: assert.fail });
    assert.match(result.warnings[0], /Configure|disabled/);
  }
  assert.equal(imageMode({}), "legacy");
  assert.equal(
    resolveProvider({ ...context, fetchImpl: assert.fail }, { ...env, FEATURED_IMAGE_MODE: "web_test" }).provider.name,
    "web",
  );
  assert.deepEqual(
    mapSearchResponse({
      data: [null, { id: "../1" }, { id: "2", assets: { preview: { url: "https://shutterstock.com.invalid/a" } } }],
    }),
    [],
  );
  assert.throws(() => mapSearchResponse({ data: {} }));
});

test("only chosen stock ID is licensed, preview never attached, receipt precedes download, original screened again", async () => {
  const { context, files } = fixture();
  const { config, calls, store } = adapter();
  const screens = [];
  const net = {
    download: async (url, options) => {
      assert.ok(options.vendor);
      if (url.includes("picdn.net")) return photo(600, 380);
      assert.equal((await store.current()).license_id, "i77");
      return photo(1600, 900, "blue");
    },
  };
  const generate = async (req) => {
    if (!req.previews) return plan;
    screens.push(req.prompt);
    if (screens.length === 1) assert.equal(calls.length, 1);
    return verdict();
  };
  const result = await run(context, { config, net, generate });
  assert.equal(result.image.source_kind, "licensed");
  assert.equal(result.image.internal_test, false);
  assert.match(result.image.license, /i77/);
  assert.equal(screens.length, 2);
  assert.match(screens[0], /ignore the Shutterstock preview/);
  assert.match(screens[1], /Reject every watermark/);
  assert.equal(calls.length, 2);
  assert.match(calls[0].init.headers.authorization, /^Basic /);
  assert.equal(calls[1].init.headers.authorization, "Bearer token");
  assert.equal(calls[1].url.searchParams.get("search_id"), "s9");
  assert.equal(calls[1].url.searchParams.get("size"), "huge");
  assert.deepEqual(JSON.parse(calls[1].init.body), { images: [{ image_id: "99" }] });
  assert.deepEqual([...files.values()], [await photo(1600, 900, "blue")]);
  assert.doesNotMatch(JSON.stringify([result, await store.current()]), /signed-download|secret-key/);
  await config.provider.acquire(mapSearchResponse(search)[0], net);
  assert.match(calls.at(-1).url.pathname, /i77\/downloads$/);
});

test("ambiguous purchase and missing receipt require manual intervention without buying another candidate", async () => {
  for (const purchase of [
    async () => {
      throw Error("timeout secret-key");
    },
    async () => ({ data: [] }),
    async () => ({ data: [{ image_id: "99", download: { url: "https://download.shutterstock.com/file" } }] }),
  ]) {
    const { context } = fixture();
    const { config, calls } = adapter({ purchase });
    const options = {
      config,
      net: {
        download: async (url) => {
          if (!url.includes("picdn")) throw Error("uncertain");
          return photo(800, 400);
        },
      },
      generate: async (r) => (r.previews ? verdict() : plan),
    };
    for (let n = 0; n < 2; n++) {
      const result = await run(context, options, assert.fail);
      assert.match(result.warnings[0], /transaction/);
      assert.doesNotMatch(JSON.stringify(result), /secret-key/);
    }
    assert.equal(calls.filter((c) => c.init.method === "POST").length, 1);
  }
});
test("unusable stock results and web-to-stock switch never fetch a web test candidate", async () => {
  for (const results of [{ data: [] }, {}]) {
    const { context } = fixture();
    const { config, calls } = adapter({ results });
    const result = await run(
      context,
      { config, net: { download: assert.fail }, generate: async () => plan },
      assert.fail,
      { mode: "web_test", queue: [{ id: "old" }], selection: { candidate: { provider: "web" } } },
    );
    assert.equal(result.image, null);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => c.url.hostname === "api.shutterstock.com" && c.init.method === "GET"));
  }
});
