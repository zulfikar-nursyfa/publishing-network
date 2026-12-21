import "server-only";
import sharp from "sharp";
import { wideCropLoss } from "@/lib/image-framing";
import { ImageFileError } from "./image-file";

export const MIN_WIDTH = 1200;
export const MIN_HEIGHT = 675;

export async function featuredDimensions(bytes) {
  const metadata = await sharp(bytes, { limitInputPixels: 25_000_000 }).metadata();
  const { width, height } = metadata.autoOrient ?? metadata;
  return { width, height, sizeOk: (metadata.pages ?? 1) === 1 && width >= MIN_WIDTH && height >= MIN_HEIGHT };
}

/** Validate the decoded, correctly oriented original. Never enlarge a thumbnail to pass. */
export async function featuredPreview(bytes, { automatic = true } = {}) {
  const { width, height, sizeOk } = await featuredDimensions(bytes);
  if (!sizeOk) throw new ImageFileError("Choose a single still image at least 1200×675 pixels.");
  if (automatic && (wideCropLoss(width / height) > 0.25 || width / height > 2.2))
    throw new ImageFileError("Use a landscape photo that fits both article and card crops.");
  const preview = await sharp(bytes, { limitInputPixels: 25_000_000 })
    .autoOrient()
    .resize(448, 448, { fit: "inside" })
    .jpeg()
    .toBuffer();
  return preview.toString("base64");
}

// Show both extremes of the dashboard's crops alongside the original.
// Keep a single preview per choice so its position in the model response stays unambiguous.
export async function screeningPreview(preview, { focal_x, focal_y, includeCard = false } = {}) {
  const original = Buffer.from(preview, "base64");
  const { width, height } = await sharp(original).metadata();
  // CSS object-position places the focal percentage along the overflow, not the full image.
  const crop = (target) => {
    const scale = Math.max(target / width, 144 / height);
    const w = Math.round(target / scale);
    const h = Math.round(144 / scale);
    const left = Math.round(((width - w) * (focal_x ?? 50)) / 100);
    const top = Math.round(((height - h) * (focal_y ?? 50)) / 100);
    return sharp(original).extract({ left, top, width: w, height: h }).resize(target, 144, { fit: "fill" }).toBuffer();
  };
  const [wide, square, card] = await Promise.all([crop(256), crop(144), includeCard ? crop(192) : null]);
  const top = height + 8;
  const sheet = await sharp({
    create: { width: 448, height: top + (includeCard ? 296 : 144), channels: 3, background: "#eeeeee" },
  })
    .composite([
      { input: original, top: 0, left: 0 },
      { input: wide, top, left: 16 },
      { input: square, top, left: 288 },
      ...(includeCard ? [{ input: card, top: top + 152, left: 16 }] : []),
    ])
    .jpeg({ quality: 90 })
    .toBuffer();
  return sheet.toString("base64");
}
