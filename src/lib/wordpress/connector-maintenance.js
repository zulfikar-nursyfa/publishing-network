import { compareVersions, WordPressError, normaliseBaseUrl } from "./client";

function version(status) {
  const value = status?.plugin_version;
  if (typeof value !== "string" || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value))
    throw new Error("Invalid connector response");
  return value;
}

function failure(error) {
  if (!(error instanceof WordPressError)) return "Could not verify the connector. Test the WordPress connection.";
  const { status, code } = error.options;
  if (code === "pn_update_digest") return "Package verification failed. Check the production release and retry.";
  if (code === "pn_update_busy") return "WordPress is already updating. Retry later.";
  if (code === "pn_update_blocked") return "Check WordPress file permissions and automatic update settings.";
  if (code === "pn_update_download") return "WordPress could not download the connector from the dashboard.";
  if (status === 401 || status === 403)
    return "WordPress denied access. Check the connection and installed connector key.";
  if (status === 404) return "Connector endpoint missing. Check that the plugin is active.";
  if (code === "timeout") return "WordPress timed out. Check the version again before retrying.";
  return "WordPress did not confirm the update. Check the connection and try again.";
}

// Always re-read the installed version. A successful POST alone does not prove the plugin loaded.
export async function maintainConnector({ client, baseUrl, operation, release }) {
  let installed = null;
  try {
    const status = await client.getStatus();
    installed = version(status);
    if (compareVersions(installed, release.version) >= 0) return { state: "current", installed };
    if (status.managed_updates !== true) {
      return {
        state: "manual",
        installed,
        message: installed.startsWith("1.")
          ? "Replace the legacy must-use connector with the regular plugin."
          : "Install the current ZIP once through WordPress or your hosting tools.",
      };
    }
    if (operation === "check") return { state: "available", installed };
    if (operation !== "update") throw new Error("Invalid task");
    if (normaliseBaseUrl(status.site_url) !== normaliseBaseUrl(baseUrl))
      return { state: "failed", installed, message: "The WordPress site URL does not match the configured address." };

    let error;
    try {
      await client.updateConnector(release.authorize(baseUrl));
    } catch (cause) {
      error = cause;
    }
    const verified = version(await client.getStatus());
    if (compareVersions(verified, release.version) >= 0)
      return { state: "updated", installed: verified, previous: installed };
    return {
      state: "failed",
      installed: verified,
      message: error ? failure(error) : "The new version is not active yet. Check again.",
    };
  } catch (error) {
    return { state: "failed", installed, message: failure(error) };
  }
}
