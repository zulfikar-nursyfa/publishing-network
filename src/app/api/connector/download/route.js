import { connectorRelease } from "@/lib/wordpress/connector-release";

// Public: WordPress downloads updates without a dashboard login. The plugin holds no secrets.
export async function GET() {
  const { zip } = await connectorRelease();
  return new Response(zip, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="publishing-network.zip"',
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
