import type { CorrelatedChangeGroup } from "./correlator";
import type {
  AudienceRole,
  AvailabilityInfo,
  ChangeDates,
  ChangelogCategory,
  DevelopmentStatus,
  ImpactLevel,
  ReleaseStatus,
  VisibilityLevel,
} from "./schema";

export interface ReleaseRecord {
  version: string;
  tagName: string;
  tagSha: string;
  releasedAt: string;
  isDraft: boolean;
  isPrerelease: boolean;
}

export interface LifecycleClassification {
  category: ChangelogCategory;
  area: string;
  visibility: VisibilityLevel;
  publicationHold: boolean;
  developmentStatus: DevelopmentStatus;
  releaseStatus: ReleaseStatus;
  availability: AvailabilityInfo;
  version: string;
  audience: AudienceRole[];
  impactLevel: ImpactLevel;
  dates: ChangeDates;
}

export interface LifecycleContext {
  releases: ReleaseRecord[];
  isAncestor: (commitSha: string, tagSha: string) => boolean;
}

const CONVENTIONAL_RE = /^([a-z]+)(?:\(([a-z0-9_-]+)\))?(!)?:\s*(.+)$/i;
const SECURITY_HINT_RE = /\b(?:cve|xss|csrf|ssrf|sqli|auth|token|secret|credential|sanitize|cwe-\d+)\b/i;

const SCOPE_TO_AREA: Record<string, string> = {
  agent: "agent-runtime",
  ai: "ai-voice",
  ui: "cockpit-ui",
  funnel: "funnel-engine",
  mcp: "mcp-platform",
  domain: "brand-brain",
  persistence: "persistence",
  server: "api-server",
  cli: "cli",
  security: "security",
  config: "configuration",
  ci: "ci-automation",
  deps: "dependencies",
  release: "release",
  acp: "context-engine",
  learnings: "engineering-learnings",
  worker: "media-workers",
};

function parseSemverTuple(version: string): [number, number, number] {
  const clean = version.replace(/^v/, "").split("-")[0] ?? "0.0.0";
  const [maj = "0", min = "0", pat = "0"] = clean.split(".");
  return [
    Number.parseInt(maj, 10) || 0,
    Number.parseInt(min, 10) || 0,
    Number.parseInt(pat, 10) || 0,
  ];
}

function compareSemverAsc(a: ReleaseRecord, b: ReleaseRecord): number {
  const [aMaj, aMin, aPat] = parseSemverTuple(a.version);
  const [bMaj, bMin, bPat] = parseSemverTuple(b.version);
  if (aMaj !== bMaj) return aMaj - bMaj;
  if (aMin !== bMin) return aMin - bMin;
  return aPat - bPat;
}

function resolveReleaseByAncestry(
  group: CorrelatedChangeGroup,
  releases: ReleaseRecord[],
  isAncestor: (commitSha: string, tagSha: string) => boolean,
): ReleaseRecord | null {
  if (group.commits.length === 0) return null;

  const eligible = releases
    .filter((r) => !r.isDraft && !r.isPrerelease)
    .toSorted(compareSemverAsc);

  for (const release of eligible) {
    // Every commit in the correlated group must be an ancestor of the release tag
    const allContained = group.commits.every((sha) => isAncestor(sha, release.tagSha));
    if (allContained) {
      return release;
    }
  }
  return null;
}

function inferCategoryAndScope(group: CorrelatedChangeGroup): {
  category: ChangelogCategory;
  scope: string;
} {
  const match = CONVENTIONAL_RE.exec(group.primaryTitle);
  const rawType = (match?.[1] ?? "").toLowerCase();
  const scope = (match?.[2] ?? "general").toLowerCase();
  const isBangBreaking = Boolean(match?.[3]);
  const hasBreakingBody = group.prRecords.some((pr) => /BREAKING CHANGE:/i.test(pr.body));

  if (group.prMetadata?.category) {
    return {
      category: group.prMetadata.category,
      scope,
    };
  }

  if (isBangBreaking || hasBreakingBody) {
    return { category: "breaking", scope };
  }
  if (
    rawType === "chore" ||
    rawType === "ci" ||
    rawType === "test" ||
    rawType === "build" ||
    rawType === "style"
  ) {
    return { category: "internal", scope };
  }
  if (scope === "security" || SECURITY_HINT_RE.test(group.primaryTitle)) {
    return { category: "security", scope };
  }
  if (rawType === "feat") {
    return { category: "feature", scope };
  }
  if (rawType === "perf") {
    return { category: "performance", scope };
  }
  if (rawType === "fix") {
    return { category: "fix", scope };
  }
  if (rawType === "refactor" || rawType === "docs") {
    return { category: "improvement", scope };
  }

  return { category: "improvement", scope };
}

function inferImpactLevel(category: ChangelogCategory, group: CorrelatedChangeGroup): ImpactLevel {
  if (category === "breaking" || category === "security") return "high";
  if (category === "feature") return group.pullRequests.length > 1 ? "high" : "medium";
  if (category === "internal") return "low";
  return "medium";
}

function resolveAvailability(
  group: CorrelatedChangeGroup,
): AvailabilityInfo {
  if (group.isFullRevert) {
    return {
      status: "disabled",
      requiresConfiguration: false,
      notes: "Reverted",
    };
  }
  if (group.completion && !group.completion.isComplete) {
    return {
      status: "disabled",
      requiresConfiguration: false,
      notes: group.completion.summary ?? "Incomplete multi-PR change set",
    };
  }
  const requiresConfiguration = Boolean(group.prMetadata?.configRequirements);
  const status = group.prMetadata?.availability ?? "unknown";
  return {
    status,
    requiresConfiguration,
    ...(group.prMetadata?.configRequirements
      ? { notes: group.prMetadata.configRequirements }
      : {}),
  };
}

/**
 * Classifies 3D lifecycle status, release membership via Git ancestry,
 * availability, product area, and deny-first visibility.
 */
export function classifyLifecycle(
  group: CorrelatedChangeGroup,
  ctx: LifecycleContext,
): LifecycleClassification {
  const { category, scope } = inferCategoryAndScope(group);
  const area = group.prMetadata?.area ?? SCOPE_TO_AREA[scope] ?? scope;

  const isIncompleteMultiPr = Boolean(group.completion && !group.completion.isComplete);
  const matchedRelease = isIncompleteMultiPr
    ? null
    : resolveReleaseByAncestry(group, ctx.releases, ctx.isAncestor);

  const developmentStatus: DevelopmentStatus = group.isFullRevert
    ? "reverted"
    : group.pullRequests.length > 0 || group.mergedAt !== null
      ? "merged"
      : "in_progress";

  const releaseStatus: ReleaseStatus = group.isFullRevert
    ? matchedRelease
      ? "withdrawn"
      : "unreleased"
    : matchedRelease
      ? "released"
      : "unreleased";

  const version = matchedRelease ? matchedRelease.version : "unreleased";
  const availability = resolveAvailability(group);

  let visibility: VisibilityLevel = category === "internal" ? "internal" : "public";
  if (group.prMetadata?.userFacing === false || group.prMetadata?.publication === "internal") {
    visibility = "internal";
  }

  const publicationHold =
    group.isFullRevert ||
    isIncompleteMultiPr ||
    group.prMetadata?.publication === "hold";

  const audience: AudienceRole[] =
    group.prMetadata && group.prMetadata.audience.length > 0
      ? group.prMetadata.audience
      : category === "internal"
        ? ["developer"]
        : ["business-owner", "operator"];

  return {
    category,
    area,
    visibility,
    publicationHold,
    developmentStatus,
    releaseStatus,
    availability,
    version,
    audience,
    impactLevel: inferImpactLevel(category, group),
    dates: {
      mergedAt: group.mergedAt,
      releasedAt: matchedRelease?.releasedAt ?? null,
      publishedAt: matchedRelease?.releasedAt ?? null,
    },
  };
}
