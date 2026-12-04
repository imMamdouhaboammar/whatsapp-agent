import { describe, expect, test } from "bun:test";
import { generateRssFeed } from "../src/changelog/rss";
import type { PublicChangelogEntry } from "../src/changelog/schema";

describe("RSS feed generator (PR05)", () => {
  test("emits valid RSS 2.0 XML with stable non-permalink GUIDs", () => {
    const entries: PublicChangelogEntry[] = [
      {
        schemaVersion: 1,
        id: "change-pr-127-01",
        aliases: [],
        category: "improvement",
        area: "brand-brain",
        developmentStatus: "merged",
        releaseStatus: "released",
        availability: { status: "unknown", requiresConfiguration: false },
        version: "1.5.0",
        title: "Manage outdated brand knowledge",
        summary: "Retire outdated brand sources cleanly.",
        context: {
          why: "Stale sources polluted retrieval.",
          whatChanged: ["Added brand source retirement"],
          impact: "Cleaner workspace knowledge.",
          claims: [
            {
              text: "Added brand source retirement",
              kind: "observed",
              evidenceRefs: ["pr:127"],
              verificationStatus: "verified",
            },
          ],
        },
        audience: ["business-owner"],
        impactLevel: "medium",
        dates: {
          mergedAt: "2026-11-27T10:56:15Z",
          releasedAt: "2026-11-27T13:02:00Z",
          publishedAt: "2026-11-27T13:02:00Z",
        },
        sources: { pullRequests: [127], issues: [], commits: [] },
        links: {
          pullRequests: ["https://github.com/imMamdouhaboammar/whatsapp-agent/pull/127"],
          issues: [],
          commits: [],
        },
        supersedes: [],
        relatedChanges: [],
      },
    ];

    const xml = generateRssFeed(entries, {
      title: "WhatsApp Agent Product Updates",
      siteUrl: "https://immamdouhaboammar.github.io/whatsapp-agent",
      description: "Product updates",
    });

    expect(xml).toContain('<rss version="2.0">');
    expect(xml).toContain('<guid isPermaLink="false">change-pr-127-01</guid>');
    expect(xml).toContain("#entry-change-pr-127-01");
  });
});
