/** The job waits and retries later without using an attempt (paused automation, budget). */
export class DeferredJob extends Error {}

/** The job fails now; retrying cannot help without a person changing something. */
export class PermanentJob extends Error {}

/** Another worker took over the job; this worker must stop without writing anything. */
export class LostLease extends Error {}

/** Waits for budget or a paused site without using an attempt. */
export function isDeferred(error) {
  return (
    error instanceof DeferredJob || /budget.*(?:exceeded|exhausted)|Automation is paused or off/i.test(error.message)
  );
}
