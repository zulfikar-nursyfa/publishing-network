export const TEST_WARNING = "INTERNAL TEST ONLY. Replace before launch. Publication rights not cleared.";

export function internalImage(image) {
  return Boolean(
    image?.internal_test ||
    [image?.license, image?.credit, image?.caption, image?.alt_text].some((value) => value?.includes(TEST_WARNING)),
  );
}
