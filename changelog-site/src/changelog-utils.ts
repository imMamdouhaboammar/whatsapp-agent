import type { PublicCategory, PublicChangelogEntry } from "./types";

export interface VersionGroup {
  version: string;
  dateLabel: string;
  entries: PublicChangelogEntry[];
}

export function formatLogicalDate(iso: string | null): string {
  if (!iso) return "Pending release";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "Pending release";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(parsed));
}

export function resolveEntryByIdOrAlias(
  entries: PublicChangelogEntry[],
  idOrAlias: string,
): PublicChangelogEntry | null {
  for (const entry of entries) {
    if (entry.id === idOrAlias || entry.aliases.includes(idOrAlias)) {
      return entry;
    }
  }
  return null;
}

export function filterEntries(
  entries: PublicChangelogEntry[],
  filters: {
    query: string;
    category: PublicCategory | "all";
    area: string;
  },
): PublicChangelogEntry[] {
  const q = filters.query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (filters.category !== "all" && entry.category !== filters.category) {
      return false;
    }
    if (filters.area !== "all" && entry.area !== filters.area) {
      return false;
    }
    if (q.length === 0) {
      return true;
    }
    const haystack = [
      entry.title,
      entry.summary,
      entry.area,
      entry.version,
      entry.context.why,
      entry.context.impact,
      ...entry.context.whatChanged,
      ...entry.sources.pullRequests.map((pr) => `#${pr}`),
      ...entry.sources.issues.map((issue) => `#${issue}`),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function groupEntriesByVersion(entries: PublicChangelogEntry[]): VersionGroup[] {
  const map = new Map<string, PublicChangelogEntry[]>();
  for (const entry of entries) {
    const list = map.get(entry.version) ?? [];
    list.push(entry);
    map.set(entry.version, list);
  }

  return [...map.entries()].map(([version, groupEntries]) => {
    const first = groupEntries[0];
    const dateIso =
      first?.dates.releasedAt ?? first?.dates.publishedAt ?? first?.dates.mergedAt ?? null;
    return {
      version,
      dateLabel: version === "unreleased" ? "Upcoming" : formatLogicalDate(dateIso),
      entries: groupEntries,
    };
  });
}
