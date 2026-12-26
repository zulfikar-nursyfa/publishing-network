"use client";

import { startTransition, useMemo, useState } from "react";
import { saveCampaign } from "@/app/actions/emails";
import { SubmitButton, useActionStateWithNotice } from "@/components/form-controls";
import { Alert, Card, Field, buttonClass, inputClass } from "@/components/ui";
import { emailDirection, formatRecipients, MAX_RECIPIENTS, personalize, readRecipients } from "@/lib/email/message";
import { importRecipients } from "@/lib/email/import";

export function Composer({ initial, userEmail, canSend, cron }) {
  const [state, action, pending] = useActionStateWithNotice(saveCampaign, {});
  const [subject, setSubject] = useState(initial.subject ?? "");
  const [body, setBody] = useState(initial.body ?? "");
  const [language, setLanguage] = useState(
    () => initial.language ?? (/\p{Script=Arabic}/u.test(subject + body) ? "ar" : "en"),
  );
  const dir = emailDirection(language);
  const [recipients, setRecipients] = useState(formatRecipients(initial.recipients ?? []));
  const [scheduled, setScheduled] = useState(initial.scheduled ?? "");
  const [deadline, setDeadline] = useState(initial.deadline ?? "");
  const [later, setLater] = useState(true);
  const [selected, setSelected] = useState("");
  const [upload, setUpload] = useState({});
  const { people = [], error, duplicates } = useMemo(() => readRecipients(recipients), [recipients]);
  const preview = people.find((person) => person.email === selected) ?? people[0];
  const missingNames = (subject.includes("{{name}}") || body.includes("{{name}}")) && people.some((p) => !p.name);
  const count = `${people.length} recipient${people.length === 1 ? "" : "s"}`;
  const blocked =
    pending || upload.loading || !canSend || !cron || !people.length || missingNames || !body.trim() || !!upload.error;

  async function loadFile(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 1000000) return setUpload({ error: "Choose a CSV smaller than 1 MB." });
    setUpload({ loading: true });
    try {
      const parsed = importRecipients(await file.text());
      if (parsed.error) return setUpload({ error: parsed.error });
      const added = formatRecipients(parsed.people);
      setRecipients((current) => [current.trim(), added].filter(Boolean).join("\n"));
      setUpload({
        message: `Imported ${parsed.people.length} addresses from ${file.name}.${parsed.duplicates ? ` Skipped ${parsed.duplicates} duplicates.` : ""}`,
      });
    } catch {
      setUpload({ error: "Could not read this CSV. Choose a UTF-8 file." });
    }
  }

  return (
    <form
      method="post"
      onSubmit={(event) => {
        // Keep the preview recipient after a test or validation error.
        event.preventDefault();
        const data = new FormData(event.currentTarget, event.nativeEvent.submitter);
        startTransition(() => action(data));
      }}
      className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(21rem,1fr)]"
    >
      <input type="hidden" name="campaign_id" value={initial.id} />
      <input type="hidden" name="version" value={initial.updated_at ?? ""} />
      <div className="grid min-w-0 gap-4">
        <Card title="Message">
          <div className="space-y-4">
            <Field label="Email language" htmlFor="language">
              <select
                id="language"
                name="language"
                className={inputClass}
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
              >
                <option value="en">English (left to right)</option>
                <option value="ar">Arabic (right to left)</option>
              </select>
            </Field>
            <Field label="Subject" htmlFor="subject">
              <input
                id="subject"
                name="subject"
                lang={language}
                dir={dir}
                className={inputClass}
                value={subject}
                required
                maxLength={200}
                onChange={(e) => setSubject(e.target.value)}
              />
            </Field>
            <Field label="Body" htmlFor="body" hint="Use {{name}} in the subject or body to personalize each message.">
              <textarea
                id="body"
                name="body"
                className={inputClass}
                lang={language}
                dir={dir}
                value={body}
                rows={7}
                maxLength={20000}
                onChange={(e) => setBody(e.target.value)}
              />
            </Field>
          </div>
        </Card>
        <Card
          title="Recipients"
          description="Each address receives its own copy."
          actions={
            <label className={buttonClass("secondary", "cursor-pointer has-focus-visible:ring-2", "sm")}>
              <input
                type="file"
                className="sr-only"
                accept=".csv,text/csv"
                disabled={upload.loading || pending}
                onChange={loadFile}
              />
              {upload.loading ? "Reading…" : "Upload CSV"}
            </label>
          }
        >
          <Field
            htmlFor="recipients"
            label="Email addresses"
            error={error || upload.error || (missingNames ? "Add a name for every recipient to use {{name}}." : null)}
            hint={`CSV columns: email, name (optional). Up to ${MAX_RECIPIENTS} recipients.`}
          >
            <textarea
              id="recipients"
              name="recipients"
              rows={4}
              value={recipients}
              className={inputClass}
              spellCheck={false}
              placeholder={"Paste emails separated by commas or new lines, or enter Name <email> on each line."}
              onChange={(e) => {
                setRecipients(e.target.value);
                setUpload({});
              }}
              readOnly={upload.loading}
            />
          </Field>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span aria-live="polite">
              {upload.message} {!error && count}
              {duplicates > 0 && ` · ${duplicates} duplicates ignored`}
            </span>
            <a
              download="recipients.csv"
              href="data:text/csv;charset=utf-8,email%2Cname%0D%0A"
              className="underline underline-offset-4"
            >
              CSV template
            </a>
          </div>
        </Card>
      </div>
      <div className="grid min-w-0 gap-4">
        <Card title="Delivery" description="All times are in Cairo.">
          <div className="space-y-4">
            {!canSend && (
              <Alert tone="warning">
                Sending requires a Resend key in Vercel production. You can still save a draft.
              </Alert>
            )}
            {canSend && !cron && <Alert tone="warning">Set CRON_SECRET to enable delivery and retries.</Alert>}
            <fieldset className="flex gap-5 text-sm">
              <legend className="sr-only">When to send</legend>
              {["Schedule", "Send now"].map((label, i) => (
                <label key={label} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="timing"
                    checked={later === (i === 0)}
                    onChange={() => setLater(i === 0)}
                    className="size-4 accent-primary"
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            {later && (
              <>
                <Field label="Send date and time" htmlFor="scheduled">
                  <input
                    type="datetime-local"
                    id="scheduled"
                    className={inputClass}
                    value={scheduled}
                    onChange={(e) => setScheduled(e.target.value)}
                  />
                </Field>
                <Field
                  label="Stop sending after (optional)"
                  htmlFor="deadline"
                  hint="Retries stop within 23 hours of the send time."
                >
                  <input
                    type="datetime-local"
                    id="deadline"
                    className={inputClass}
                    value={deadline}
                    onChange={(e) => setDeadline(e.target.value)}
                  />
                </Field>
              </>
            )}
            <input type="hidden" name="scheduled" value={later ? scheduled : ""} />
            <input type="hidden" name="deadline" value={later ? deadline : ""} />
            <div className="flex flex-wrap gap-2">
              <SubmitButton
                name="intent"
                value="draft"
                variant="secondary"
                disabled={pending || upload.loading || !!error || !!upload.error}
                pendingLabel="Saving…"
              >
                Save draft
              </SubmitButton>
              <SubmitButton
                name="intent"
                value={later ? "schedule" : "now"}
                disabled={blocked || (later && !scheduled)}
                confirm={`${later ? "Schedule" : "Send"} “${subject}” to ${count} ${later ? `on ${scheduled.replace("T", " ")} Cairo time` : "now"}? Each email goes to one address.`}
                confirmLabel={later ? "Schedule email" : "Send now"}
              >
                {later ? "Schedule email" : "Send now"}
              </SubmitButton>
            </div>
            {state.error && <Alert tone="error">{state.error}</Alert>}
          </div>
        </Card>
        <Card title="Preview">
          {preview && (
            <select
              aria-label="Preview recipient"
              value={preview.email}
              onChange={(e) => setSelected(e.target.value)}
              className={inputClass}
            >
              {people.map((person) => (
                <option key={person.email} value={person.email}>
                  {formatRecipients([person])}
                </option>
              ))}
            </select>
          )}
          <div lang={language} dir={dir} className="my-4 space-y-3 break-words text-sm">
            <h3 className="font-semibold">
              {personalize(subject, preview?.name || "{{name}}") || (language === "ar" ? "الموضوع" : "Subject")}
            </h3>
            <p className="max-h-72 overflow-auto whitespace-pre-wrap leading-7">
              {personalize(body, preview?.name || "{{name}}") ||
                (language === "ar" ? "ستظهر رسالتك هنا." : "Your message will appear here.")}
            </p>
          </div>
          <div className="space-y-2 border-t pt-4">
            <SubmitButton
              name="intent"
              value="test"
              variant="secondary"
              size="sm"
              disabled={!canSend || pending || !body.trim()}
            >
              Send test to me
            </SubmitButton>
            <p className="break-words text-xs text-muted-foreground">
              Sends immediately to {userEmail} using your account name.
            </p>
          </div>
        </Card>
      </div>
    </form>
  );
}
