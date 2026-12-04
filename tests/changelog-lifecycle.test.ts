import { describe, expect, test } from "bun:test";
import type { CorrelatedChangeGroup } from "../src/changelog/correlator";
import { classifyLifecycle, type ReleaseRecord } from "../src/changelog/lifecycle";

const sha = (hex: string): string => hex.padEnd(40, "0").slice(0, 40);

function makeGroup(overrides: Partial<CorrelatedChangeGroup> = {}): CorrelatedChangeGroup {
  return {
    id: "change-pr-130-01",
    aliases: [],
    pullRequests: [130],
    issues: [],
    commits: [sha("a130")],
    revertedCommits: [],
    isFullRevert: false,
    primaryTitle: "feat(ui): add general settings page",
    prMetadata: null,
    commitRecords: [
      {
        sha: sha("a130"),
        parentShas: [],
        subject: "feat(ui): add general settings page",
        body: "",
        authoredAt: "2026-12-01T10:00:00Z",
        committedAt: "2026-12-01T10:00:00Z",
      },
    ],
    prRecords: [
      {
        number: 130,
        title: "feat(ui): add general settings page",
        body: "",
        mergedAt: "2026-12-01T10:00:00Z",
        mergeCommitSha: sha("a130"),
        commitShas: [sha("a130")],
        closingIssueNumbers: [],
        labels: [],
      },
    ],
    issueRecords: [],
    mergedAt: "2026-12-01T10:00:00Z",
    sourceHash: "c".repeat(64),
    ...overrides,
  };
}

describe("lifecycle classification & release reconciliation (PR03)", () => {
  test("resolves release membership by Git ancestry rather than timestamp alone", () => {
    const commitIn150 = sha("150a");
    const commitUnreleased = sha("160a");

    const releases: ReleaseRecord[] = [
      {
        version: "1.5.0",
        tagName: "v1.5.0",
        tagSha: sha("tag150"),
        releasedAt: "2026-11-27T13:02:00Z",
        isDraft: false,
        isPrerelease: false,
      },
    ];

    // Even if commitIn150 has a skewed future timestamp, ancestry says it IS in v1.5.0
    const ancestorSet = new Set<string>([`${commitIn150}->${sha("tag150")}`]);
    const isAncestor = (commitSha: string, tagSha: string): boolean =>
      ancestorSet.has(`${commitSha}->${tagSha}`);

    const released = classifyLifecycle(
      makeGroup({
        id: "change-pr-127-01",
        commits: [commitIn150],
        mergedAt: "2026-12-10T00:00:00Z",
      }),
      { releases, isAncestor },
    );

    expect(released.releaseStatus).toBe("released");
    expect(released.version).toBe("1.5.0");
    expect(released.dates.releasedAt).toBe("2026-11-27T13:02:00Z");
    expect(released.availability.status).toBe("unknown"); // strict default

    const unreleased = classifyLifecycle(
      makeGroup({
        id: "change-pr-135-01",
        commits: [commitUnreleased],
      }),
      { releases, isAncestor },
    );
    expect(unreleased.releaseStatus).toBe("unreleased");
    expect(unreleased.version).toBe("unreleased");
  });

  test("blocks release & availability for incomplete multi-PR productChangeKey", () => {
    const commit201 = sha("201a");
    const releases: ReleaseRecord[] = [
      {
        version: "1.6.0",
        tagName: "v1.6.0",
        tagSha: sha("tag160"),
        releasedAt: "2026-12-04T12:00:00Z",
        isDraft: false,
        isPrerelease: false,
      },
    ];

    const classified = classifyLifecycle(
      makeGroup({
        id: "change-agentic-team-coordinator",
        productChangeKey: "agentic-team-coordinator",
        commits: [commit201],
        completion: {
          requiredPRs: [201, 202],
          completedPRs: [201],
          isComplete: false,
          summary: "Waiting on PR #202",
        },
      }),
      {
        releases,
        isAncestor: () => true,
      },
    );

    expect(classified.developmentStatus).toBe("merged");
    expect(classified.releaseStatus).toBe("unreleased");
    expect(classified.availability.status).toBe("disabled");
    expect(classified.publicationHold).toBe(true);
  });

  test("respects feature flag disabled availability and hold directives", () => {
    const classified = classifyLifecycle(
      makeGroup({
        prMetadata: {
          present: true,
          userFacing: true,
          category: "feature",
          area: "ai-voice",
          audience: ["business-owner"],
          availability: "disabled",
          configRequirements: "Requires ENABLE_VOICE_REMIX=true",
          relatedNumbers: [],
          publication: "hold",
        },
      }),
      { releases: [], isAncestor: () => false },
    );

    expect(classified.category).toBe("feature");
    expect(classified.area).toBe("ai-voice");
    expect(classified.availability.status).toBe("disabled");
    expect(classified.availability.requiresConfiguration).toBe(true);
    expect(classified.publicationHold).toBe(true);
  });

  test("marks full revert as reverted + disabled + withdrawn when previously released", () => {
    const reverted = classifyLifecycle(
      makeGroup({
        isFullRevert: true,
        revertedCommits: [sha("a130")],
      }),
      {
        releases: [
          {
            version: "1.5.0",
            tagName: "v1.5.0",
            tagSha: sha("tag150"),
            releasedAt: "2026-11-27T13:02:00Z",
            isDraft: false,
            isPrerelease: false,
          },
        ],
        isAncestor: () => true,
      },
    );

    expect(reverted.developmentStatus).toBe("reverted");
    expect(reverted.releaseStatus).toBe("withdrawn");
    expect(reverted.availability.status).toBe("disabled");
    expect(reverted.publicationHold).toBe(true);
  });

  test("classifies chore/ci/test commits as internal visibility", () => {
    const internal = classifyLifecycle(
      makeGroup({
        primaryTitle: "chore(ci): bump action sha",
        commitRecords: [
          {
            sha: sha("c100"),
            parentShas: [],
            subject: "chore(ci): bump action sha",
            body: "",
            authoredAt: "2026-12-01T10:00:00Z",
            committedAt: "2026-12-01T10:00:00Z",
          },
        ],
      }),
      { releases: [], isAncestor: () => false },
    );

    expect(internal.category).toBe("internal");
    expect(internal.visibility).toBe("internal");
  });
});
