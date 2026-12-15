import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";

export const CONNECTOR_SOURCE = "wordpress/plugins/publishing-network/publishing-network.php";
const ZIP_ENTRY = "publishing-network/publishing-network.php";

/** The connector's PHP with this dashboard's address filled in, so installed copies update from here. */
export async function connectorSource(dashboardUrl, publicKey) {
  const source = await readFile(path.join(process.cwd(), CONNECTOR_SOURCE), "utf8");
  // Keep the single-file package compatible with the connector's existing self-updater.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(publicKey)) throw new Error("Missing connector verification key");
  const updates = await readFile(path.join(process.cwd(), path.dirname(CONNECTOR_SOURCE), "updates.php"), "utf8");
  const preview = await readFile(path.join(process.cwd(), path.dirname(CONNECTOR_SOURCE), "preview.php"), "utf8");
  const include = "require_once __DIR__ . '/preview.php';";
  const updateInclude = "require_once __DIR__ . '/updates.php';";
  if (!source.includes(include) || !source.includes(updateInclude))
    throw new Error("Connector preview include is missing");
  return source
    .replace(include, () => preview.replace(/^<\?php\s*/, ""))
    .replace(updateInclude, () => updates.replace(/^<\?php\s*/, ""))
    .replaceAll("__PN_UPDATE_KEY__", publicKey)
    .replaceAll("__PN_DASHBOARD_URL__", dashboardUrl.replace(/\/+$/, ""));
}

export function connectorVersion(source) {
  return source.match(/^ \* Version:\s*(\S+)/m)?.[1] ?? null;
}

/** The installable plugin zip: one file inside a publishing-network/ folder, as WordPress expects. */
export function connectorZip(source) {
  return storedZip(ZIP_ENTRY, Buffer.from(source, "utf8"));
}

// Single uncompressed entry; WordPress's ZipArchive and PclZip both read it. Fixed 1980-01-01 timestamp.
function storedZip(name, data) {
  const fileName = Buffer.from(name, "utf8");
  const crc = crc32(data);
  const shared = (header) => {
    header.writeUInt16LE(0x0800, 0); // UTF-8 names
    header.writeUInt16LE(0, 2); // stored
    header.writeUInt16LE(0, 4); // time
    header.writeUInt16LE(0x21, 6); // date
    header.writeUInt32LE(crc, 8);
    header.writeUInt32LE(data.length, 12);
    header.writeUInt32LE(data.length, 16);
    header.writeUInt16LE(fileName.length, 20);
    return header;
  };

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  shared(local.subarray(6)).writeUInt16LE(0, 22); // extra length

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  shared(central.subarray(8)); // extra, comment, disk, attributes and offset stay 0

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + fileName.length, 12);
  end.writeUInt32LE(local.length + fileName.length + data.length, 16);

  return Buffer.concat([local, fileName, data, central, fileName, end]);
}
