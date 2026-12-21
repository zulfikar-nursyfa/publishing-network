import "server-only";
import { webProvider } from "./web";
import { shutterstock } from "./shutterstock";

const providers = { web_test: webProvider, shutterstock };
export function imageMode(env = process.env, registry = providers) {
  const mode = env.FEATURED_IMAGE_MODE?.trim() || "legacy";
  return mode === "legacy" || Object.hasOwn(registry, mode) ? mode : "invalid";
}

export function resolveProvider(context, env = process.env, registry = providers) {
  const mode = imageMode(env, registry);
  if (mode === "legacy") return { mode };
  if (mode === "invalid") return { mode, warning: "Check FEATURED_IMAGE_MODE. Use legacy, web_test or shutterstock." };
  const provider = registry[mode]({ ...context, env });
  return { mode, provider, warning: provider.warning };
}
