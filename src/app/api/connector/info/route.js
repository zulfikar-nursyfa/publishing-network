import { serverEnv } from "@/lib/env";
import { connectorRelease } from "@/lib/wordpress/connector-release";

// Public: every connected WordPress site polls this (about twice a day) to find connector updates.
export async function GET() {
  const appUrl = serverEnv().NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const { version, digest } = await connectorRelease();
  return Response.json(
    { version, sha256: digest, package: `${appUrl}/api/connector/download?v=${version}` },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
