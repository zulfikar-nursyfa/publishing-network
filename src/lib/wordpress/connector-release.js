import "server-only";
import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign } from "node:crypto";
import { serverEnv } from "@/lib/env";
import { connectorSource, connectorVersion, connectorZip } from "./connector-package";
import { normaliseBaseUrl, REQUIRED_PLUGIN_VERSION } from "./client";

// Domain-separated Ed25519 signing seed. Only the public verification key is embedded in WordPress.
export function connectorKeys(secret) {
  const seed = hkdfSync("sha256", Buffer.from(secret, "base64"), "publishing-network", "connector-updates-v1", 32);
  const privateKey = createPrivateKey({
    type: "pkcs8",
    format: "der",
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(seed)]),
  });
  const publicKey = createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");
  return { privateKey, publicKey };
}

export async function connectorRelease(env = serverEnv()) {
  const keys = connectorKeys(env.CREDENTIALS_ENCRYPTION_KEY);
  const source = await connectorSource(env.NEXT_PUBLIC_APP_URL, keys.publicKey);
  const version = connectorVersion(source);
  if (version !== REQUIRED_PLUGIN_VERSION) throw new Error("Connector version mismatch");
  const zip = connectorZip(source);
  const digest = createHash("sha256").update(zip).digest("hex");
  return {
    version,
    zip,
    digest,
    authorize(baseUrl) {
      const site = normaliseBaseUrl(baseUrl);
      const expires = Math.floor(Date.now() / 1000) + 180;
      const message = ["pn-connector-v1", site, version, digest, expires].join("\n");
      return {
        site,
        version,
        digest,
        expires,
        signature: sign(null, Buffer.from(message), keys.privateKey).toString("base64"),
      };
    },
  };
}
