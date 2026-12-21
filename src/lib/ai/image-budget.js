import "server-only";
import { GeminiError } from "./gemini";

// Image limits end this selection only. Site and network budget waits still defer the job.
export class ImageLimit extends GeminiError {
  constructor(error) {
    super(error.message);
    this.code = error.code;
  }
}

// This model is billed per grounded prompt, even when Google runs multiple queries.
// Keep the reservation unit in migration 83 and settlement here in sync.
export const IMAGE_SEARCH_MODEL = "gemini-2.5-flash-lite";
export function imageSearchUnits(model, queries) {
  return model === IMAGE_SEARCH_MODEL ? 1 : queries;
}

export async function reserveImageCall(db, websiteId, request, { job, worker, editorRequest } = {}) {
  const { data, error } = await db.rpc("reserve_image_ai_call", {
    target_website: websiteId,
    target_job: job?.id ?? null,
    worker: worker ?? null,
    editor_request: editorRequest ?? null,
    ...request,
  });
  if (["PN004", "PN005", "PN006"].includes(error?.code)) throw new ImageLimit(error);
  return { data, error };
}
