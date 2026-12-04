import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "../src/App";
import {
  filterEntries,
  groupEntriesByVersion,
  resolveEntryByIdOrAlias,
} from "../src/changelog-utils";
import { EntryDetailDialog } from "../src/components/EntryDetailDialog";
import type { PublicChangelogEntry } from "../src/types";

const SAMPLE_ENTRIES: PublicChangelogEntry[] = [
  {
    schemaVersion: 1,
    id: "change-agentic-team-coordinator",
    aliases: ["change-pr-201-01"],
    productChangeKey: "agentic-team-coordinator",
    category: "feature",
    area: "agent-runtime",
    developmentStatus: "merged",
    releaseStatus: "released",
    availability: { status: "available", requiresConfiguration: false },
    version: "1.6.0",
    title: "Agentic Team Coordinator",
    summary: "Coordinates multi-step agent tasks across specialized workers.",
    context: {
      why: "Complex tasks required coordinated execution.",
      whatChanged: ["Added coordinator routing", "Added worker handoff contracts"],
      impact: "Higher reliability for multi-step workflows.",
      claims: [
        {
          text: "Added coordinator routing and worker handoff contracts.",
          kind: "observed",
          evidenceRefs: ["pr:201"],
          verificationStatus: "verified",
        },
      ],
    },
    audience: ["business-owner"],
    impactLevel: "high",
    dates: {
      mergedAt: "2026-12-04T10:00:00Z",
      releasedAt: "2026-12-04T12:00:00Z",
      publishedAt: "2026-12-04T12:00:00Z",
    },
    sources: { pullRequests: [201], issues: [], commits: [] },
    links: {
      pullRequests: ["https://github.com/imMamdouhaboammar/whatsapp-agent/pull/201"],
      issues: [],
      commits: [],
    },
    supersedes: [],
    relatedChanges: [],
  },
];

describe("changelog-site UI & utilities (PR05)", () => {
  test("renders sticky version timeline, filters, and RSS link", () => {
    const html = renderToStaticMarkup(<App initialEntries={SAMPLE_ENTRIES} />);
    expect(html).toContain("What&#x27;s New");
    expect(html).toContain("v1.6.0");
    expect(html).toContain("Agentic Team Coordinator");
    expect(html).toContain("./feed.xml");
  });

  test("renders accessible EntryDetailDialog with role=dialog and context", () => {
    const entry = SAMPLE_ENTRIES[0];
    expect(entry).toBeDefined();
    if (!entry) return;
    const html = renderToStaticMarkup(<EntryDetailDialog entry={entry} onClose={() => {}} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Why It Matters");
    expect(html).toContain("PR #201");
  });

  test("resolves aliases and filters by query/category/area", () => {
    const resolved = resolveEntryByIdOrAlias(SAMPLE_ENTRIES, "change-pr-201-01");
    expect(resolved?.id).toBe("change-agentic-team-coordinator");

    expect(
      filterEntries(SAMPLE_ENTRIES, { query: "coordinator", category: "all", area: "all" }),
    ).toHaveLength(1);
    expect(
      filterEntries(SAMPLE_ENTRIES, { query: "nonexistent", category: "all", area: "all" }),
    ).toHaveLength(0);
    expect(groupEntriesByVersion(SAMPLE_ENTRIES)[0]?.version).toBe("1.6.0");
  });
});
