import "server-only";
import sharp from "sharp";

// A 144-bit horizontal difference hash at several zoom levels. The centre crops
// catch the same photograph inside different borders or social cards.
export async function visualHashes(bytes) {
  const input = await sharp(bytes, { limitInputPixels: 25_000_000 })
    .autoOrient()
    .removeAlpha()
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
    // Compute both directions from the actual pixels. Negating a hash would flip ties too.
    for (const mirror of [false, true]) {
      const bits = Buffer.alloc(18);
      let bit = 0,
        edges = 0;
      for (let i = 0; i < pixels.length; i++) {
        if (i % 13 === 0) continue;
        const end = i - (i % 13) + 12;
        const index = mirror ? end - (i % 13) : i;
        const diff = pixels[index] - pixels[index + (mirror ? 1 : -1)];
        if (Math.abs(diff) > 6) edges++;
        if (diff > 0) bits[bit >> 3] |= 1 << (bit % 8);
        bit++;
      }
      if (edges >= 30) hashes.push(bits.toString("hex"));
    }
  }
  return [...new Set(hashes)];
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

// The service-only view excludes detached files and stale job fingerprints.
export async function hasVisualMatch(db, article, hashes) {
  return (await matchingPhotos(db, article, [hashes])).has(hashes);
}

// Compare the shortlist in one pass over the index, before paying for screening.
export async function matchingPhotos(db, article, candidates) {
  const pending = new Set(candidates.filter((hashes) => hashes?.length));
  const matches = new Set();
  if (!pending.size) return matches;
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db
      .from("featured_image_index")
      .select("hashes")
      .neq("article_id", article.id)
      .not("hashes", "is", null)
      .order("id")
      .range(offset, offset + 499);
    if (error) throw new Error("Could not check featured image similarity");
    for (const hashes of pending) {
      if (data.some((row) => visuallySimilar(hashes, row.hashes))) {
        matches.add(hashes);
        pending.delete(hashes);
      }
    }
    if (!pending.size || data.length < 500) return matches;
  }
}
