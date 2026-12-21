import "server-only";
import sharp from "sharp";
import { MAX_BYTES } from "@/lib/automation/public-fetch";
import { MAX_ARTICLE_IMAGE_BYTES } from "@/lib/validation";
import { featuredDimensions, MIN_WIDTH, MIN_HEIGHT } from "@/lib/storage/featured-quality";
import { sniffImage } from "@/lib/storage/image-file";
import { visualHashes } from "@/lib/storage/visual-match";
import { fileIdentity } from "@/lib/storage/article-images";

const options = { limitInputPixels: 25_000_000, failOn: "warning" };
// Detect animated PNG even on builds where libpng only exposes its first frame.
function animatedPng(bytes) {
  for (let i = 8; i + 12 <= bytes.length; i += 12 + bytes.readUInt32BE(i)) {
    const chunk = bytes.toString("ascii", i + 4, i + 8);
    if (chunk === "acTL") return true;
    if (chunk === "IDAT") break;
  }
  return false;
}

export async function preparePhoto(bytes, { previewOnly = false, maxBytes = MAX_ARTICLE_IMAGE_BYTES } = {}) {
  const limit = Math.min(maxBytes, MAX_ARTICLE_IMAGE_BYTES);
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES) throw Error("download size");
  const original = sniffImage(bytes);
  if (!original || (original.extension === "png" && animatedPng(bytes))) throw Error("format");
  const info = await sharp(bytes, options).metadata();
  const { width, height } = info.autoOrient ?? info;
  if ((info.pages ?? 1) !== 1 || !["jpeg", "png", "webp"].includes(info.format)) throw Error("format");
  if (!previewOnly && (width < MIN_WIDTH || height < MIN_HEIGHT)) throw Error("undersized");
  let file = original;
  if (!previewOnly && (bytes.length > limit || info.orientation > 1 || width > 2400)) {
    for (const [target, q] of [
      [1920, 90],
      [1600, 84],
      [1200, 76],
      [1200, 65],
    ]) {
      const scale = Math.min(1, Math.max(target / width, MIN_HEIGHT / height));
      const encoded = await sharp(bytes, options)
        .autoOrient()
        .resize({ width: Math.ceil(width * scale), withoutEnlargement: true })
        .flatten({ background: "#fff" })
        .jpeg({ quality: q, mozjpeg: true })
        .toBuffer();
      file = sniffImage(encoded);
      if (file && encoded.length <= limit) break;
    }
  }
  const final = await featuredDimensions(file.bytes);
  if (!previewOnly && (!final.sizeOk || file.bytes.length > limit)) throw Error("optimisation");
  const reduced = await sharp(file.bytes, options)
    .autoOrient()
    .resize(448, 448, { fit: "inside", withoutEnlargement: true })
    .jpeg()
    .toBuffer();
  const hashes = await visualHashes(file.bytes);
  if (file !== original) hashes.push(...(await visualHashes(bytes)));
  return {
    file,
    preview: reduced.toString("base64"),
    width: final.width,
    height: final.height,
    identity: fileIdentity(file.bytes),
    originalIdentity: fileIdentity(bytes),
    hashes: [...new Set(hashes)],
    previewOnly,
    ...(await focus(reduced)),
  };
}

// libvips gives the offset of a saliency crop in scaled pixels. object-position is a fraction of overflow.
async function focus(input) {
  const { width, height } = await sharp(input).metadata();
  async function offset(w, h, horizontal) {
    const scale = Math.max(w / width, h / height);
    const overflow = horizontal ? width * scale - w : height * scale - h;
    if (overflow < 1) return 50;
    const { info } = await sharp(input)
      .resize(w, h, { position: sharp.strategy.attention })
      .toBuffer({ resolveWithObject: true });
    const left = horizontal ? info.cropOffsetLeft : info.cropOffsetTop;
    return Math.min(100, Math.round((Math.abs(left ?? overflow / 2) * 100) / overflow));
  }
  return { focal_x: await offset(144, 144, true), focal_y: await offset(256, 144, false) };
}
