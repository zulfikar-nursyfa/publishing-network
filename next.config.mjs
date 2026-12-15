/** @type {import("next").NextConfig} */
const nextConfig = {
  outputFileTracingIncludes: {
    "/connectors": ["./wordpress/plugins/publishing-network/*.php"],
    "/api/cron/connectors": ["./wordpress/plugins/publishing-network/*.php"],
    "/api/connector/info": ["./wordpress/plugins/publishing-network/*.php"],
    "/api/connector/download": ["./wordpress/plugins/publishing-network/*.php"],
  },
  experimental: {
    serverActions: { bodySizeLimit: "4mb" },
  },
};

export default nextConfig;
