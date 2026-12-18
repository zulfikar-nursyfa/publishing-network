// Fraction of the original area lost when it fills the wide theme frame.
export function wideCropLoss(ratio) {
  const wide = 16 / 9;
  return 1 - Math.min(ratio / wide, wide / ratio);
}
