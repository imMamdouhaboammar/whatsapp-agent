import type { PublicChangelogEntry } from "./schema";

export interface RssFeedOptions {
  title: string;
  siteUrl: string;
  description: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function toRfc822(iso: string | null): string {
  if (!iso) return new Date(0).toUTCString();
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? new Date(0).toUTCString() : new Date(parsed).toUTCString();
}

/**
 * Generates an RSS 2.0 XML feed using stable date-free entry IDs as `<guid>`
 * so subscribers never receive duplicate notifications when dates are corrected.
 */
export function generateRssFeed(
  entries: PublicChangelogEntry[],
  options: RssFeedOptions,
): string {
  const baseUrl = options.siteUrl.replace(/\/+$/, "");
  const items = entries
    .map((entry) => {
      const link = `${baseUrl}/#entry-${encodeURIComponent(entry.id)}`;
      const pubDate = toRfc822(entry.dates.publishedAt ?? entry.dates.releasedAt ?? entry.dates.mergedAt);
      const descriptionParts = [
        entry.summary,
        entry.context.why ? `Why: ${entry.context.why}` : "",
        entry.context.whatChanged.length > 0
          ? `What changed: ${entry.context.whatChanged.join("; ")}`
          : "",
      ].filter((part) => part.length > 0);

      return [
        "    <item>",
        `      <title>${escapeXml(`[${entry.version}] ${entry.title}`)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="false">${escapeXml(entry.id)}</guid>`,
        `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
        `      <category>${escapeXml(entry.category)}</category>`,
        `      <category>${escapeXml(entry.area)}</category>`,
        `      <description>${escapeXml(descriptionParts.join(" — "))}</description>`,
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    "  <channel>",
    `    <title>${escapeXml(options.title)}</title>`,
    `    <link>${escapeXml(baseUrl)}</link>`,
    `    <description>${escapeXml(options.description)}</description>`,
    `    <lastBuildDate>${escapeXml(new Date().toUTCString())}</lastBuildDate>`,
    items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
