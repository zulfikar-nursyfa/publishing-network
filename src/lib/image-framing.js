// Fraction of the original area lost when it fills the wide theme frame.
export function wideCropLoss(ratio) {
  const wide = 16 / 9;
  return 1 - Math.min(ratio / wide, wide / ratio);
}

// CSS object-position is a percentage of overflow. Intersect the positions that
// keep the subject inside every crop, with 3% breathing room where available.
export function cropPosition({ width, height, focal_x, focal_y }, box, fixed = false) {
  if (
    !(width > 0 && height > 0) ||
    !Array.isArray(box) ||
    box.length !== 4 ||
    !box.every((v) => Number.isInteger(v) && v >= 0 && v <= 1000)
  )
    return null;
  const [top, left, bottom, right] = box;
  if (left >= right || top >= bottom) return null;
  const ratios = [16 / 9, 4 / 3, 1];
  function axis(start, end, visible, preferred) {
    let lo = 0,
      hi = 100;
    for (const size of visible) {
      if (size >= 1) continue;
      const margin = size * 0.03;
      lo = Math.max(lo, Math.ceil((100 * (Math.min(1, end / 1000 + margin) - size)) / (1 - size) - 1e-8));
      hi = Math.min(hi, Math.floor((100 * Math.max(0, start / 1000 - margin)) / (1 - size) + 1e-8));
    }
    if (lo > hi) return null;
    const position = preferred ?? 50;
    if (fixed) return position >= lo && position <= hi ? position : null;
    if (position >= lo && position <= hi) return position;
    const size = Math.min(...visible);
    const centered = Math.round((100 * ((start + end) / 2000 - size / 2)) / (1 - size));
    return Math.max(lo, Math.min(hi, centered));
  }
  const x = axis(
    left,
    right,
    ratios.map((r) => (r * height) / width),
    focal_x,
  );
  const y = axis(
    top,
    bottom,
    ratios.map((r) => width / height / r),
    focal_y,
  );
  return x === null || y === null ? null : { focal_x: x, focal_y: y };
}
