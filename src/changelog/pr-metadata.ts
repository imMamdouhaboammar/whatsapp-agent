import {
  AUDIENCE_ROLES,
  AVAILABILITY_STATUSES,
  CHANGELOG_CATEGORIES,
  type AudienceRole,
  type AvailabilityStatus,
  type ChangelogCategory,
} from "./schema";

export type PrPublicationDirective = "public" | "internal" | "hold";

export interface ParsedPrChangelogMetadata {
  present: boolean;
  userFacing: boolean | null;
  productChangeKey?: string;
  category?: ChangelogCategory;
  area?: string;
  audience: AudienceRole[];
  whatChanged?: string;
  whyItMatters?: string;
  availability: AvailabilityStatus;
  configRequirements?: string;
  relatedNumbers: number[];
  upgradeNotes?: string;
  publication?: PrPublicationDirective;
}

const SECTION_HEADER_RE = /^##\s+Product Changelog\s*$/im;
const NEXT_H2_RE = /^##\s+/m;
const FIELD_LINE_RE = /^-\s+\*\*([^:*]+):\*\*\s*(.*)$/;
const ISSUE_OR_PR_NUM_RE = /#(\d+)/g;

function normalizeSlug(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function sanitizePlainText(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function isNoneValue(value: string): boolean {
  const lower = value.trim().toLowerCase();
  return lower.length === 0 || lower === "none" || lower === "n/a" || lower === "-";
}

function parseCategory(raw: string): ChangelogCategory | undefined {
  const normalized = raw.trim().toLowerCase();
  return CHANGELOG_CATEGORIES.find((item) => item === normalized);
}

function parseAvailability(raw: string): AvailabilityStatus {
  const normalized = raw.trim().toLowerCase();
  return AVAILABILITY_STATUSES.find((item) => item === normalized) ?? "unknown";
}

function parsePublication(raw: string): PrPublicationDirective | undefined {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "public") return "public";
  if (normalized === "internal") return "internal";
  if (normalized.startsWith("hold")) return "hold";
  return undefined;
}

function parseAudience(raw: string): AudienceRole[] {
  const parts = raw
    .split(/[,/]/)
    .map((part) => normalizeSlug(part))
    .filter((part): part is AudienceRole =>
      (AUDIENCE_ROLES as readonly string[]).includes(part),
    );
  return [...new Set(parts)];
}

function parseRelatedNumbers(raw: string): number[] {
  const nums: number[] = [];
  for (const match of raw.matchAll(ISSUE_OR_PR_NUM_RE)) {
    const parsed = Number.parseInt(match[1] ?? "", 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      nums.push(parsed);
    }
  }
  return [...new Set(nums)];
}

/**
 * Extracts structured `## Product Changelog` metadata from an untrusted PR body.
 * Defaults availability to `"unknown"` and treats text strictly as sanitized data.
 */
export function parsePrChangelogMetadata(body: string | null | undefined): ParsedPrChangelogMetadata {
  const empty: ParsedPrChangelogMetadata = {
    present: false,
    userFacing: null,
    audience: [],
    availability: "unknown",
    relatedNumbers: [],
  };
  if (!body || typeof body !== "string") {
    return empty;
  }

  const headerMatch = SECTION_HEADER_RE.exec(body);
  if (!headerMatch) {
    return empty;
  }

  const afterHeader = body.slice(headerMatch.index + headerMatch[0].length);
  const nextSectionMatch = NEXT_H2_RE.exec(afterHeader);
  const sectionText = nextSectionMatch
    ? afterHeader.slice(0, nextSectionMatch.index)
    : afterHeader;

  const result: ParsedPrChangelogMetadata = {
    ...empty,
    present: true,
  };

  for (const line of sectionText.split(/\r?\n/)) {
    const fieldMatch = FIELD_LINE_RE.exec(line.trim());
    if (!fieldMatch) continue;

    const key = (fieldMatch[1] ?? "").trim().toLowerCase();
    const rawValue = sanitizePlainText(fieldMatch[2] ?? "");

    if (key === "user-facing change") {
      const lower = rawValue.toLowerCase();
      if (lower === "yes" || lower === "true") result.userFacing = true;
      else if (lower === "no" || lower === "false") result.userFacing = false;
    } else if (key === "product change key" && !isNoneValue(rawValue)) {
      const slug = normalizeSlug(rawValue);
      if (slug.length > 0) result.productChangeKey = slug;
    } else if (key === "category" && !isNoneValue(rawValue)) {
      result.category = parseCategory(rawValue);
    } else if (key === "product area" && !isNoneValue(rawValue)) {
      const slug = normalizeSlug(rawValue);
      if (slug.length > 0) result.area = slug;
    } else if (key === "affected audience" && !isNoneValue(rawValue)) {
      result.audience = parseAudience(rawValue);
    } else if (key === "what changed" && !isNoneValue(rawValue)) {
      result.whatChanged = rawValue;
    } else if (key === "why it matters" && !isNoneValue(rawValue)) {
      result.whyItMatters = rawValue;
    } else if (key === "availability" && !isNoneValue(rawValue)) {
      result.availability = parseAvailability(rawValue);
    } else if (key === "feature flag or configuration requirements" && !isNoneValue(rawValue)) {
      result.configRequirements = rawValue;
    } else if (key === "related prs and issues" && !isNoneValue(rawValue)) {
      result.relatedNumbers = parseRelatedNumbers(rawValue);
    } else if (key === "upgrade or migration notes" && !isNoneValue(rawValue)) {
      result.upgradeNotes = rawValue;
    } else if (key === "publication" && !isNoneValue(rawValue)) {
      result.publication = parsePublication(rawValue);
    }
  }

  return result;
}
