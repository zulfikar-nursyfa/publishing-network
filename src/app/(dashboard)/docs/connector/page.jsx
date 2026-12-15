import { Code, DocLink, DocPage, List, Note, Path, Section, Step, Steps } from "../doc-parts";

export const metadata = { title: "WordPress connector plugin" };

export default function ConnectorPage() {
  return (
    <DocPage
      href="/docs/connector"
      title="WordPress connector plugin"
      description="The small plugin every WordPress site needs, how it keeps itself up to date and how to move an older site to the self-updating version."
    >
      <Section title="What it does">
        <p>The Publishing Network Connector is installed on every WordPress site. It:</p>
        <List>
          <li>marks each post with its dashboard article, so a retried publish never creates a duplicate;</li>
          <li>lets the dashboard set the Yoast SEO title, meta description and focus keyphrase;</li>
          <li>embeds X and Instagram links pasted on their own line;</li>
          <li>reports clicks on phone, email and WhatsApp links to Google Analytics;</li>
          <li>applies saved image positions to WordPress featured images from version 2.2.0.</li>
          <li>opens the saved article in the active theme with Preview on WordPress from version 2.3.0.</li>
          <li>answers the Test connection button.</li>
        </List>
      </Section>

      <Section title="Featured image positioning">
        <p>
          Update the connector to 2.2.0 or later before publishing an article with a custom position. The connector
          keeps the full source available for cropped sizes and sets the focus on standard WordPress featured images.
          The theme controls the frame. An image shown in full looks the same at every position.
        </p>
        <p>
          For custom cards, use <Code>get_the_post_thumbnail()</Code> and <Code>object-fit: cover</Code>. Background images
          and direct attachment URLs bypass the featured image hooks. Check homepage and category cards on mobile and desktop.
        </p>
      </Section>

      <Section title="Preview on WordPress">
        <p>
          The dashboard sends a saved snapshot to the connected site. The connector uses temporary image links
          to render the single article template. It discards the snapshot on first use and rejects unopened
          previews after five minutes. No draft, post or media file is added to WordPress.
        </p>
        <p>
          If a preview fails, check that the browser allows pop-ups for the dashboard, then use
          <strong> Test connection</strong> to confirm version 2.3.0 or later. Preview requires permission to edit posts.
          Scripts, shortcodes and dynamic blocks are restricted in previews.
        </p>
      </Section>

      <Section title="Managing updates">
        <p>
          Administrators can open <DocLink href="/connectors">Websites → Connectors</DocLink>. Use{" "}
          <strong>Check all</strong> to refresh installed versions. Use <strong>Update</strong> for one site or{" "}
          <strong>Update all</strong> for all connected, unarchived sites. The dashboard checks each installed version
          again after an update.
        </p>
        <p>
          From 2.4.0 the dashboard checks sites every 12 hours and installs newer releases, even on quiet or staging
          sites with WordPress scheduling disabled. It retries failures after an hour. This runs independently of
          publishing and does not change articles or themes.
        </p>
        <Note title="Setup needed">
          Versions 2.0 to 2.3 can still update through WordPress if scheduled tasks run. Otherwise install the current{" "}
          <a className="underline" href="/api/connector/download" download="publishing-network.zip">connector ZIP</a>{" "}
          once through your hosting tools or <Path>Plugins → Add New Plugin → Upload Plugin</Path>. Choose{" "}
          <strong>Replace current with uploaded</strong> and verify the result with <strong>Check</strong>. For version
          1.x follow the migration steps below.
        </Note>
        <p>
          If an update fails, check the site URL, application password, outbound HTTPS access to this dashboard,
          automatic update settings and direct filesystem access. Managed updates require a regular, active plugin on
          a single WordPress site.
        </p>
      </Section>

      <Section title="New websites">
        <p>
          Follow <DocLink href="/docs/add-a-website/wordpress">1. Prepare WordPress</DocLink>: download the zip from
          there and upload it under <Path>Plugins → Add New Plugin → Upload Plugin</Path>. That is the only manual
          step; later versions arrive on their own.
        </p>
      </Section>

      <Section title="Moving a legacy 1.x site to the regular plugin">
        <p>
          Sites set up before 2.0.0 have the old connector, a single file in <Code>wp-content/mu-plugins</Code> that
          cannot update itself. Test connection warns on these sites until they are moved. Moving takes about two
          minutes per site and does not affect published articles.
        </p>
        <Steps>
          <Step title="Download the new plugin">
            Download{" "}
            <a
              href="/api/connector/download"
              download="publishing-network.zip"
              className="font-medium text-foreground underline underline-offset-4"
            >
              publishing-network.zip
            </a>{" "}
            once; the same file works for every site.
          </Step>
          <Step title="Delete the old file">
            In SiteGround open <Path>Site Tools → Site → File Manager</Path>, go to{" "}
            <Code>public_html/wp-content/mu-plugins</Code> and delete <Code>publishing-network.php</Code>. Delete only
            that file.
          </Step>
          <Step title="Install the new plugin">
            In WordPress go to <Path>Plugins → Add New Plugin → Upload Plugin</Path>, choose the zip, click{" "}
            <strong>Install Now</strong>, then <strong>Activate Plugin</strong>.
          </Step>
          <Step title="Check it">
            In the dashboard, open the website&apos;s settings and click <strong>Test connection</strong>. The Connector
            card should show 2.4.0 or newer with no warning.
          </Step>
        </Steps>
        <Note tone="warning" title="Do the two steps together">
          Between deleting the old file and activating the new plugin, publishing to that site fails and is retried
          later, and the duplicate check is off. Pause the website&apos;s automation first, or move it at a quiet time.
        </Note>
      </Section>

      <Section title="Releasing a new version (developers)">
        <Steps>
          <Step title="Change the plugin">
            Edit <Code>wordpress/plugins/publishing-network/publishing-network.php</Code> and raise the version in both
            the <Code>Version:</Code> header and <Code>PN_CONNECTOR_VERSION</Code>. <Code>npm test</Code> fails if they
            differ.
          </Step>
          <Step title="Test it on a staging site">
            Deploy to staging, then on a test WordPress site use <Path>Dashboard → Updates → Check again</Path> and
            update. Run Test connection and Preview on WordPress.
          </Step>
          <Step title="Deploy to production">
            Before deploying, set <Code>REQUIRED_PLUGIN_VERSION</Code> in{" "}
            <Code>src/lib/wordpress/client.js</Code> to match the release. Use Websites → Connectors to monitor the rollout.
          </Step>
        </Steps>
        <Note tone="warning" title="A broken release reaches every site">
          Sites install new versions without anyone checking them. Always test on a staging site first. To undo a bad
          release, deploy a fixed version with a higher number; WordPress never installs a lower one.
        </Note>
      </Section>

      <Section title="Troubleshooting">
        <List>
          <li>
            <strong>Test connection still shows 1.x after installing 2.0.0:</strong> the old file in{" "}
            <Code>mu-plugins</Code> is still there. While it exists the new plugin stays idle. Delete it.
          </li>
          <li>
            <strong>Connector shows &quot;unknown&quot;:</strong> the plugin is not installed or was deactivated.
            Activate it under <Path>Plugins → Installed Plugins</Path>.
          </li>
          <li>
            <strong>A site never updates:</strong> check <Path>Dashboard → Updates</Path> for errors. A security plugin
            or the host may block automatic updates or outgoing requests to the dashboard.
          </li>
        </List>
      </Section>
    </DocPage>
  );
}
