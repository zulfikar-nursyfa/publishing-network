import { EvidenceError, MAX_BYTES, pageTooLarge } from "./public-fetch";
import { allowedByRobots } from "./robots";

export function registryId(url) {
  if (url.hostname !== "clinicaltrials.gov" && url.hostname !== "www.clinicaltrials.gov") return null;
  return url.pathname.match(/^\/(?:study|ct2\/show)\/(NCT[0-9]{8})\/?$/i)?.[1].toUpperCase() ?? null;
}

// Keep the public citation. A registry entry describes a study and cannot establish efficacy on its own.
export async function readTrial(id, request, robots, deadline) {
  const api = new URL("https://clinicaltrials.gov/api/v2/studies/" + id);
  if (!(await allowedByRobots(api, request, robots))) return null;
  const response = await request(api, Math.max(1, deadline - Date.now()), "application/json");
  if ([401, 403, 429].includes(response.status)) return null;
  if (response.status !== 200)
    throw new EvidenceError(
      `Trial registry returned HTTP ${response.status}`,
      response.status === 429 || response.status >= 500,
    );
  if (Buffer.byteLength(response.body) > MAX_BYTES) throw pageTooLarge();
  if (
    /^\s*</.test(response.body) &&
    /captcha|checking your browser|verify you are human|just a moment/i.test(response.body)
  )
    return null;
  let study;
  try {
    study = JSON.parse(response.body);
  } catch {
    throw new EvidenceError("Unreadable trial registry response");
  }
  const protocol = study?.protocolSection;
  const identification = protocol?.identificationModule;
  const title = identification?.officialTitle || identification?.briefTitle;
  const summary = protocol?.descriptionModule?.briefSummary;
  if (identification?.nctId !== id || !title || !summary)
    throw new EvidenceError("Incomplete or mismatched trial registry record");
  const status = protocol.statusModule;
  const text = [
    id,
    title,
    summary,
    status?.overallStatus && "Study status: " + status.overallStatus,
    status?.studyFirstPostDateStruct?.date && "Registry first posted: " + status.studyFirstPostDateStruct.date,
    status?.lastUpdatePostDateStruct?.date && "Registry last updated: " + status.lastUpdatePostDateStruct.date,
    protocol.eligibilityModule?.eligibilityCriteria,
    protocol.descriptionModule?.detailedDescription,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 16000);
  return {
    url: "https://clinicaltrials.gov/study/" + id,
    source_id: null,
    publisher: "ClinicalTrials.gov",
    title: title.slice(0, 250),
    text,
    primary: false,
    published_at: null,
    image_url: null,
    accessed_at: new Date().toISOString(),
  };
}
