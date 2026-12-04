export type PublicCategory =
  | "feature"
  | "improvement"
  | "fix"
  | "performance"
  | "security"
  | "breaking";

export type AvailabilityStatus = "unknown" | "disabled" | "partial" | "available";

export interface EvidenceClaim {
  text: string;
  kind: "observed" | "expected" | "measured";
  evidenceRefs: string[];
  verificationStatus: "verified" | "unverified" | "contradicted";
}

export interface PublicChangelogEntry {
  schemaVersion: 1;
  id: string;
  aliases: string[];
  productChangeKey?: string;
  category: PublicCategory;
  area: string;
  developmentStatus: "planned" | "in_progress" | "merged" | "reverted";
  releaseStatus: "unreleased" | "released" | "withdrawn";
  availability: {
    status: AvailabilityStatus;
    requiresConfiguration: boolean;
    flagName?: string;
    notes?: string;
  };
  version: string;
  title: string;
  summary: string;
  context: {
    why: string;
    whatChanged: string[];
    impact: string;
    claims: EvidenceClaim[];
    upgradeNotes?: string;
    breakingDetails?: string;
  };
  audience: string[];
  impactLevel: "low" | "medium" | "high" | "critical";
  dates: {
    mergedAt: string | null;
    releasedAt: string | null;
    publishedAt: string | null;
  };
  sources: {
    pullRequests: number[];
    issues: number[];
    commits: string[];
  };
  links: {
    pullRequests: string[];
    issues: string[];
    commits: string[];
  };
  supersedes: string[];
  relatedChanges: string[];
}
