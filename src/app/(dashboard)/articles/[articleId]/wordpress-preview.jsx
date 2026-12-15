"use client";

import { useState } from "react";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import { prepareWordPressPreview } from "@/app/actions/wordpress-preview";
import { showActionNotice } from "@/components/action-notice";
import { buttonClass } from "@/components/ui";

// Post the one-time token in the body, away from URL history, access logs and referral links.
function openSnapshot(tab, { url, token }) {
  const form = tab.document.createElement("form");
  form.action = url;
  form.method = "post";
  const input = tab.document.createElement("input");
  input.type = "hidden";
  input.name = "pn_token";
  input.value = token;
  form.append(input);
  tab.document.body.append(form);
  form.submit();
}

export function WordPressPreview({ websiteId, articleId }) {
  const [pending, setPending] = useState(false);

  async function preview() {
    // Open synchronously from the click to preserve the editor and its unsaved fields.
    const tab = window.open("about:blank", "_blank");
    if (!tab) return showActionNotice({ error: "Allow pop-ups for this dashboard to preview on WordPress." });
    tab.opener = null;
    tab.document.title = "WordPress preview";
    tab.document.body.textContent = "Opening the last saved version on WordPress…";
    setPending(true);
    try {
      const result = await prepareWordPressPreview(websiteId, articleId);
      if (result.error) {
        tab.close();
        showActionNotice(result);
      } else if (!tab.closed) {
        openSnapshot(tab, result);
      }
    } catch (error) {
      tab.close();
      unstable_rethrow(error);
      showActionNotice({ error: "Could not open the WordPress preview. Try again." });
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      className={buttonClass("secondary")}
      onClick={preview}
      disabled={pending}
      title="Opens the last saved article and image in your WordPress theme without publishing"
    >
      {pending ? <LoaderCircle className="animate-spin" /> : <ExternalLink />}
      {pending ? "Preparing preview…" : "Preview on WordPress"}
    </button>
  );
}
