import { DocLink, DocPage, List, Note, Path, Section, Step, Steps } from "../doc-parts";

export const metadata = { title: "Reviewing and approving articles" };

export default function ReviewingPage() {
  return (
    <DocPage
      href="/docs/reviewing"
      title="Reviewing and approving articles"
      description="Approval means the saved article is ready for readers. Read the evidence, not just the AI's verdict."
    >
      <Section title="Work through the Review queue">
        <Steps>
          <Step title="Choose the website and article">
            Open the <DocLink href="/review">Review queue</DocLink>. Use its filters to focus on a website, sensitive
            stories or reviewer warnings.
          </Step>
          <Step title="Read the article and original sources">
            Check names, official titles, dates, figures, attribution and whether the headline fairly reflects the
            story. The mistakes the AI makes most often: giving an action to the wrong organisation, placing someone at
            a session the source does not mention, a figure for a wider or narrower group than the source (a whole
            country vs one region), counting a repeated item twice in a total, stronger wording than the source,
            describing a planned event as finished, million for billion, a converted currency, a quotation the source
            does not contain and a weekday that does not match the date. Follow the draft job link when you need its
            Source evidence, Research claims or AI verification.
          </Step>
          <Step title="Resolve warnings">
            Read the article&apos;s review note and <strong>Warnings for the reviewer</strong> on its job. Remove
            unsupported detail, correct mistakes or reject the article. A warning stays useful even when it did not stop
            drafting. Warnings describe the AI draft, not your edits: after correcting the article or adding sources,
            use <strong>Save and re-check</strong> on the article. It reads the article&apos;s current sources,
            fact-checks the saved text and replaces the old verification warnings. A revised sentence can still be
            flagged if the sources support only part of it. If the re-check stops, earlier findings can remain.
            For an untouched draft, use <strong>Re-check saved draft</strong> to check it without submitting edits.
            The system can fill a missing image or replace a duplicate or undersized image on an untouched automated draft. It screens
            each generated illustration and may try once more if rejected. An editor&apos;s image choice stays in place. When a warning says <strong>Re-check could not read</strong> a page (some sites refuse
            automated reading), open the page yourself and use <strong>Paste the page&apos;s text instead</strong> under
            that warning: the text is kept for that source and the article is re-checked against it.
            <span className="mt-2 block">
              You can mark a warning <strong>Warning was right</strong> or <strong>Warning was wrong</strong> on the article
              or its job, with a note when only part of it is wrong (&quot;20 is in the source as twenty; 90 is a real
              conversion&quot;). You can mark before or after editing: the mark is saved with the text the warning was
              about. Marks build the checker&apos;s test set; they do not change what needs review or let an article
              skip it. A mark on <strong>AI verification did not pass</strong> covers only the check it was given on,
              since that warning reads the same whatever the checker found; after a re-check, mark it again.
            </span>
          </Step>
          <Step title="Check safety and timing">
            For an automated draft with unresolved verification or safety concerns, correct the text and use{" "}
            <strong>Save and re-check</strong>. If you verified the flagged wording independently, you can record the
            evidence in an optional review note. Check medicine instructions, dietary promises and cooking temperatures
            against authoritative guidance. Update expired deadlines and event previews before approval. The system
            checks them again before sending a new post to WordPress.
          </Step>
          <Step title="Save the finished version">
            Check Headline, Body, Excerpt, Category and Sources. Body is a text editor with headings, bold, italic,
            lists and quotes. Its toolbar also adds a <strong>Link</strong> to the selected words, an{" "}
            <strong>Image</strong> inside the article (saved articles only; same source and credit rules as the featured
            image) and an <strong>Embed</strong> of a YouTube video, X post or Instagram post (X and Instagram need
            connector plugin 1.2.0). Check <strong>Search engines (Yoast SEO)</strong>: SEO title, Meta description,
            Focus keyphrase and Tags. <strong>Generate with AI</strong> fills all four from the title and body and
            counts against the website&apos;s AI budget. Save edits before using <strong>Preview</strong>, which shows
            the last saved article.
          </Step>
          <Step title="Choose and check the image">
            Choose <strong>Use this image</strong> for an existing option, or upload a PNG, JPEG or WebP of at most 3
            MB. Check Source, Credit, Alt text, Caption, Source page and Licence or usage terms. Alt text is required;
            licensed and press images also require a credit and either usage terms or a source page recording
            permission. Use <strong>Save image</strong> after editing those fields. AI images must be presented as
            illustrations, not photographs of a real event. On an unpublished automated draft, choose{" "}
            <strong>Reject and replace</strong> to exclude this photo and request another within the site budget.
            If no alternative passes review, upload a different image before approval. Choose{" "}
            <strong>Remove image</strong> to remove it without requesting a replacement.
          </Step>
          <Step title="Check the featured image crops">
            In <strong>Image position</strong>, drag the point onto the subject or adjust the Horizontal and Vertical sliders.
            The banner shows how the vertical setting trims the top or bottom. A frame that fits the full height has no room to move vertically. Each theme sets its own frame. Choose <strong>Save image</strong> to keep
            the position with this image. Other options keep their own positions. Replacing the file starts with the theme
            default. To clear a position, choose <strong>Use theme default</strong> and save.
          </Step>
          <Step title="Preview on WordPress">
            Save your text and image first. Select <strong>Preview on WordPress</strong> to open the saved article in
            the site’s own theme in a new tab. The article keeps its current status. WordPress creates no post or
            Media Library entry. Close the tab to finish. Click the button again for a fresh preview after edits.
            The one-time preview expires after five minutes if unopened. Homepage cards and category pages use their own layouts.
          </Step>
          <Step title="Approve or explain a rejection">
            Use <Path>Review and publish → Approve</Path> when it is ready. You can approve without a note even if
            warnings remain. <strong>Reject</strong> requires a review
            note explaining why.
          </Step>
        </Steps>
      </Section>
      <Section title="What each state means">
        <List>
          <li>
            <strong>Draft</strong> is editable work. Add a featured image before choosing <strong>Submit for review</strong>.
            If no automatic image passes screening, the article stays here until an editor takes action.
          </li>
          <li>
            <strong>In review</strong>: editable and waiting for a decision.
          </li>
          <li>
            <strong>Approved</strong>: the text and image are locked. The dashboard checks older approvals for missing, undersized and reused featured images before publishing. Use Return to draft to change the image, then approve the article again.
          </li>
          <li>
            <strong>Rejected</strong>: revise it, save, then Submit for review again.
          </li>
          <li>
            <strong>Published</strong>: live content is locked. Use Unpublish before correcting it through the
            dashboard.
          </li>
          <li>
            <strong>Unpublished</strong>: off the live site, with its WordPress post kept as a draft. Return to draft to
            edit it.
          </li>
        </List>
        <p>
          If a save says{" "}
          <strong>
            This article was changed by someone else since you opened it. Reload to see the latest version.
          </strong>
          , reload and compare the latest text before making your changes again.
        </p>
      </Section>
      <Section title="When an article can be auto-approved">
        <p>This exists, but Review is the safe starting mode. Automatic approval requires all of these:</p>
        <List>
          <li>The website is in Automatic mode and its category has Allow auto-publish enabled.</li>
          <li>The draft is not sensitive or consequential.</li>
          <li>The research has the required independent support.</li>
          <li>AI verification passed and there are no reviewer warnings, including image warnings.</li>
        </List>
        <p>Otherwise it stays in review. Passing AI verification alone does not make an article eligible.</p>
      </Section>
      <Note title="Approval is separate from publication">
        Approved AI articles can be used by automatic slots. Manual articles need <strong>Schedule</strong> or{" "}
        <strong>Publish to WordPress</strong>. See{" "}
        <DocLink href="/docs/publishing">Publishing times and quotas</DocLink>.
      </Note>
    </DocPage>
  );
}
