"use client";

import { internalImage, TEST_WARNING } from "@/lib/images/release";
import { ImageAlternatives } from "./image-alternatives";
import { startTransition } from "react";
import { ImageIcon, Trash2 } from "lucide-react";
import { recheckArticle } from "@/app/actions/articles";
import {
  checkSavedImage,
  chooseFeaturedImage,
  rejectFeaturedImage,
  removeFeaturedImage,
  saveFeaturedImage,
} from "@/app/actions/images";
import { ActionForm, useActionStateWithNotice, SubmitButton } from "@/components/form-controls";
import { Badge, Card } from "@/components/ui";
import { IMAGE_SOURCE_KINDS } from "@/lib/validation";
import { ImageFields } from "../image-fields";
import { ImagePosition, cropStyle } from "./image-position";

const describe = (image) => `${IMAGE_SOURCE_KINDS[image.source_kind]}${image.credit ? ` · ${image.credit}` : ""}`;

export function FeaturedImage({ websiteId, canFind, articleId, image, options = [], readOnly, canRecheck, canReject }) {
  const [state, action, pending] = useActionStateWithNotice(saveFeaturedImage.bind(null, articleId), {});
  const errors = state.fieldErrors ?? {};

  return (
    <Card
      icon={ImageIcon}
      title="Featured image"
      description="Prefer owned, then licensed, then official press images. AI illustrations are labelled as such when published."
      actions={image?.wp_media_id ? <Badge tone="green">in WordPress</Badge> : null}
    >
      {internalImage(image) && (
        <p className="mb-4 text-sm font-medium text-amber-800 dark:text-amber-300">{TEST_WARNING}</p>
      )}
      {image && readOnly ? <p className="mb-5 text-sm text-muted-foreground">{describe(image)}</p> : null}
      {readOnly ? (
        image ? (
          <ImagePosition image={image} errors={{}} readOnly />
        ) : (
          <p className="text-sm text-muted-foreground">No featured image.</p>
        )
      ) : (
        <form
          key={image ? `${image.id}-${image.updated_at}` : "new"}
          onSubmit={(event) => {
            // Keep the selected file and its focus together across validation errors.
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            startTransition(() => action(data));
          }}
        >
          <fieldset disabled={pending} className="min-w-0 space-y-4">
            <ImagePosition image={image} errors={errors} />
            <ImageFields errors={errors} image={image} idPrefix="image" />
            <SubmitButton variant="secondary" disabled={pending}>
              {pending ? "Saving…" : "Save image"}
            </SubmitButton>
          </fieldset>
        </form>
      )}
      {canFind && !readOnly && !image?.wp_media_id && (
        <ImageAlternatives key={image?.updated_at ?? "empty"} articleId={articleId} websiteId={websiteId} />
      )}
      {image?.storage_path && !readOnly ? (
        <ActionForm action={checkSavedImage.bind(null, articleId, image.id, image.updated_at)} className="mt-2">
          <SubmitButton
            variant="secondary"
            pendingLabel="Checking…"
            confirm="Check the saved image without changing it? This sends the saved headline, excerpt, image credit and a small preview with crops to Gemini for one budgeted check. Unsaved edits are excluded."
            confirmLabel="Check saved image"
          >
            Check saved image
          </SubmitButton>
        </ActionForm>
      ) : null}
      {canRecheck && !readOnly ? (
        <ActionForm action={recheckArticle.bind(null, articleId)} className="mt-2">
          <SubmitButton
            variant="secondary"
            confirm="Check the last saved draft and its sources? Unsaved edits are excluded. A missing, undersized or reused automated image may be replaced. This uses one verification call and image discovery calls, subject to budget."
            confirmLabel="Re-check saved draft"
          >
            Re-check saved draft
          </SubmitButton>
        </ActionForm>
      ) : null}
      {image && !readOnly && canReject && !image.wp_media_id ? (
        <ActionForm action={rejectFeaturedImage.bind(null, articleId, image.id, image.updated_at)} className="mt-2">
          <SubmitButton
            variant="secondary"
            confirm="Remove this image and look for a different one? This uses the saved draft and image discovery calls within your budget. If none pass review, the image will stay empty."
            confirmLabel="Reject and replace"
          >
            Reject and replace
          </SubmitButton>
        </ActionForm>
      ) : null}
      {image && !readOnly ? (
        <ActionForm action={removeFeaturedImage.bind(null, articleId)} className="mt-2">
          <SubmitButton variant="danger-outline" confirm="Remove the featured image?" confirmLabel="Remove">
            <Trash2 />
            Remove image
          </SubmitButton>
        </ActionForm>
      ) : null}
      {options.length ? (
        <div className="mt-5 space-y-2">
          <div className="text-sm font-medium">Other image{options.length === 1 ? "" : "s"}</div>
          <div className="grid gap-3 sm:grid-cols-2">
            {options.map((option) => (
              <div key={option.id} className="rounded-lg border p-2">
                {option.previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from private storage
                  <img
                    src={option.previewUrl}
                    style={cropStyle(option)}
                    alt={option.alt_text ?? ""}
                    className="mb-2 aspect-video w-full rounded-md object-contain"
                  />
                ) : null}
                <div className="mb-2 text-xs text-muted-foreground">
                  {describe(option)}
                  {internalImage(option) ? " · " + TEST_WARNING : ""}
                </div>
                {readOnly ? null : (
                  <ActionForm action={chooseFeaturedImage.bind(null, articleId, option.id)}>
                    <SubmitButton variant="secondary" size="sm" pendingLabel="Switching…">
                      Use this image
                    </SubmitButton>
                  </ActionForm>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
