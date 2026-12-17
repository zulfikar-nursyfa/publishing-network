import "server-only";
import sharp from "sharp";

// A 144-bit horizontal difference hash at several zoom levels. The centre crops
// catch the same photograph inside different borders or social cards.
export async function visualHashes(bytes) {
  const input = await sharp(bytes, { limitInputPixels: 25_000_000 })
    .autoOrient()
    .resize(128, 128, { fit: "cover" })
    .greyscale()
    .raw()
    .toBuffer();
  const hashes = [];
  for (const size of [128, 116, 104, 92, 80]) {
    const offset = (128 - size) / 2;
    const pixels = await sharp(input, { raw: { width: 128, height: 128, channels: 1 } })
      .extract({ left: offset, top: offset, width: size, height: size })
      .resize(13, 12, { fit: "fill" })
      .greyscale()
      .raw()
      .toBuffer();
    const bits = Buffer.alloc(18);
    let bit = 0,
      edges = 0;
    for (let i = 0; i < pixels.length; i++) {
      if (i % 13 === 0) continue;
      const diff = pixels[i] - pixels[i - 1];
      if (Math.abs(diff) > 6) edges++;
      if (diff > 0) bits[bit >> 3] |= 1 << (bit % 8);
      bit++;
    }
    if (edges >= 30) hashes.push(bits.toString("hex"));
  }
  return hashes;
}
const POPCOUNT = Array.from({ length: 256 }, (_, i) => i.toString(2).replaceAll("0", "").length);
export function visuallySimilar(left, right) {
  const decode = (values) =>
    (Array.isArray(values) ? values : []).filter((x) => /^[0-9a-f]{36}$/.test(x)).map((x) => Buffer.from(x, "hex"));
  const a = decode(left),
    b = decode(right);
  return a.some((x) =>
    b.some((y) => {
      let distance = 0;
      for (let i = 0; i < x.length; i++) {
        distance += POPCOUNT[x[i] ^ y[i]];
        if (distance > 16) return false;
      }
      return true;
    }),
  );
}

// Only server workers read fingerprints across sites. Keep the source paths private.
// Confirm that a matching file is still attached, since editors can replace a draft image.
export async function hasVisualMatch(db, article, hashes) {
  if (!hashes?.length) return false;
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db
      .from("jobs")
      .select("id,visual:state->featured_visual")
      .not("state->featured_visual", "is", null)
      .order("id")
      .range(offset, offset + 499);
    if (error) throw new Error("Could not check featured image similarity");
    for (const { visual } of data) {
      if (!visual?.path || !visuallySimilar(hashes, visual.hashes)) continue;
      const { data: matches, error: lookup } = await db
        .from("article_images")
        .select("id")
        .eq("role", "featured")
        .eq("storage_path", visual.path)
        .neq("article_id", article.id)
        .limit(1);
      if (lookup) throw new Error("Could not check matching featured image");
      if (matches.length) return true;
    }
    if (data.length < 500) return false;
  }
}
