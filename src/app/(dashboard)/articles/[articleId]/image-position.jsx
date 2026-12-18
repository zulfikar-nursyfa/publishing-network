"use client";

import { useEffect, useState } from "react";
import { Field, inputClass } from "@/components/ui";
import { wideCropLoss } from "@/lib/image-framing";
import { MAX_ARTICLE_IMAGE_BYTES } from "@/lib/validation";

const center = { x: 50, y: 50 };
const crops = [
  ["Wide · 16:9", "16/9"],
  ["Card · 4:3", "4/3"],
  ["Square · 1:1", "1/1"],
];

function positionOf(image) {
  return image?.focal_x == null ? null : { x: image.focal_x, y: image.focal_y };
}

export function cropStyle(image) {
  const point = positionOf(image) ?? center;
  return { objectPosition: `${point.x}% ${point.y}%` };
}

function percent(offset, size) {
  return Math.max(0, Math.min(100, Math.round((offset / size) * 100)));
}

export function ImagePosition({ image, errors, readOnly }) {
  const [replacement, setReplacement] = useState(null);
  const [position, setPosition] = useState(() => positionOf(image));
  const [ratio, setRatio] = useState(16 / 9);
  const point = position ?? center;
  const style = { objectPosition: `${point.x}% ${point.y}%` };
  const loss = wideCropLoss(ratio);
  const src = replacement ?? image?.previewUrl;

  useEffect(
    () => () => {
      if (replacement) URL.revokeObjectURL(replacement);
    },
    [replacement],
  );

  function changeFile(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    const invalid =
      file && (file.size > MAX_ARTICLE_IMAGE_BYTES || !["image/jpeg", "image/png", "image/webp"].includes(file.type));
    input.setCustomValidity(invalid ? "Choose a PNG, JPEG or WebP up to 3 MB." : "");
    if (invalid) input.reportValidity();
    setReplacement(file && !invalid ? URL.createObjectURL(file) : null);
    setPosition(file && !invalid ? null : positionOf(image));
  }

  function place(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    setPosition({
      x: percent(event.clientX - rect.left, rect.width),
      y: percent(event.clientY - rect.top, rect.height),
    });
  }

  return (
    <>
      {!readOnly && (
        <>
          <input type="hidden" name="image_id" value={image?.id ?? ""} />
          <input type="hidden" name="image_version" value={image?.updated_at ?? ""} />
          <input type="hidden" name="focal_x" value={position?.x ?? ""} />
          <input type="hidden" name="focal_y" value={position?.y ?? ""} />
          <Field
            label={image ? "Replace image" : "Image"}
            htmlFor="image-file"
            error={errors.file}
            hint="Still PNG, JPEG or WebP, at least 1200 × 675 pixels and at most 3 MB. Prefer 16:9 landscape."
          >
            <input
              id="image-file"
              name="file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className={inputClass}
              onChange={changeFile}
            />
          </Field>
        </>
      )}
      {src && (
        <fieldset className="min-w-0 space-y-3" dir="ltr">
          <legend className="text-sm font-medium">Image position</legend>
          {!readOnly && (
            <p className="text-sm text-muted-foreground">
              Tap or drag on the original, or use the sliders to keep the subject in view.
            </p>
          )}
          <div className="overflow-hidden rounded-lg border bg-muted">
            <div className="relative mx-auto w-fit max-w-full">
              {/* eslint-disable-next-line @next/next/no-img-element -- private signed URL or local file */}
              <img
                src={src}
                alt={replacement ? "Selected image" : (image?.alt_text ?? "")}
                draggable={false}
                onLoad={({ currentTarget }) => setRatio(currentTarget.naturalWidth / currentTarget.naturalHeight)}
                className={`block max-h-72 max-w-full select-none ${readOnly ? "" : "touch-none cursor-crosshair"}`}
                onPointerDown={
                  readOnly
                    ? undefined
                    : (event) => {
                        if (!event.isPrimary || event.button !== 0 || event.currentTarget.closest("fieldset:disabled"))
                          return;
                        event.currentTarget.setPointerCapture(event.pointerId);
                        place(event);
                      }
                }
                onPointerMove={
                  readOnly
                    ? undefined
                    : (event) => {
                        if (event.currentTarget.hasPointerCapture(event.pointerId)) place(event);
                      }
                }
              />
              {!readOnly && (
                <span
                  aria-hidden="true"
                  style={{ left: `${point.x}%`, top: `${point.y}%` }}
                  className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-primary/60 ring-1 ring-black/60"
                />
              )}
            </div>
          </div>
          {!readOnly && (
            <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {["x", "y"].map((axis) => (
                <label key={axis} className="block text-sm font-medium">
                  <span className="flex justify-between">
                    {axis === "x" ? "Horizontal" : "Vertical"}
                    <span className="tabular-nums text-muted-foreground">{point[axis]}%</span>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    value={point[axis]}
                    aria-label={axis === "x" ? "Horizontal" : "Vertical"}
                    aria-valuetext={`${point[axis]}% from the ${axis === "x" ? "left" : "top"}`}
                    className="block h-8 w-full cursor-pointer accent-primary"
                    onChange={(event) => setPosition({ ...point, [axis]: event.target.valueAsNumber })}
                  />
                </label>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              {position ? `${point.x}% from left, ${point.y}% from top` : "Theme default · previews centered"}
            </span>
            {!readOnly && position && (
              <button
                type="button"
                className="font-medium text-primary underline underline-offset-4"
                onClick={() => setPosition(null)}
              >
                Use theme default
              </button>
            )}
          </div>
          {(errors.focal_x || errors.focal_y) && (
            <p role="alert" className="text-sm text-destructive">
              Choose a position between 0% and 100% on both axes.
            </p>
          )}
          <figure>
            <figcaption className="mb-1 text-sm font-medium">Vertical crop</figcaption>
            {/* Always trim the top and bottom, even when the original already matches the wide frame. */}
            {/* eslint-disable-next-line @next/next/no-img-element -- private signed URL or local file */}
            <img
              src={src}
              alt=""
              className="w-full rounded-md object-cover"
              style={{ ...style, aspectRatio: Math.max(3, ratio * 1.5) }}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              This banner shows vertical movement. A frame that already fits the full height can only shift sideways.
            </p>
          </figure>
          {loss > 0.2 && (
            <p role="status" className="text-sm font-medium text-amber-800 dark:text-amber-300">
              The wide crop hides about {Math.round(loss * 100)}% of this image. Check that the whole subject fits or
              choose a 16:9 landscape image.
            </p>
          )}
          <div className="grid grid-cols-[16fr_12fr_9fr] gap-2">
            {crops.map(([label, aspectRatio]) => (
              <figure key={label} className="min-w-0">
                {/* eslint-disable-next-line @next/next/no-img-element -- same local preview in different crops */}
                <img src={src} alt="" className="w-full rounded-md object-cover" style={{ ...style, aspectRatio }} />
                <figcaption className="mt-1 text-xs text-muted-foreground">{label}</figcaption>
              </figure>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {image?.previewUrl?.startsWith("data:") || image?.paid ? (
              "Sample crops only. Check that essential details stay visible in every frame."
            ) : (
              <>
                Sample crops only. {readOnly ? "Use" : "Save the image, then use"} Preview on WordPress to see your
                theme’s article layout.
              </>
            )}
          </p>
        </fieldset>
      )}
    </>
  );
}
