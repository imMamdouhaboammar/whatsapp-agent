import { useEffect, useMemo, useState } from "react";
import { Rss, Search, Sparkles } from "lucide-react";
import {
  filterEntries,
  groupEntriesByVersion,
  resolveEntryByIdOrAlias,
} from "./changelog-utils";
import { EntryDetailDialog } from "./components/EntryDetailDialog";
import type { PublicCategory, PublicChangelogEntry } from "./types";

const CATEGORIES: Array<{ id: PublicCategory | "all"; label: string }> = [
  { id: "all", label: "All updates" },
  { id: "feature", label: "Features" },
  { id: "improvement", label: "Improvements" },
  { id: "fix", label: "Fixes" },
  { id: "performance", label: "Performance" },
  { id: "security", label: "Security" },
  { id: "breaking", label: "Breaking" },
];

export interface AppProps {
  initialEntries?: PublicChangelogEntry[];
}

export function App({ initialEntries }: AppProps) {
  const [entries, setEntries] = useState<PublicChangelogEntry[]>(initialEntries ?? []);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    initialEntries ? "ready" : "loading",
  );
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<PublicCategory | "all">("all");
  const [area, setArea] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (initialEntries) return;
    let cancelled = false;
    const loadEntries = async () => {
      try {
        const res = await fetch("./data/entries.json");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as PublicChangelogEntry[];
        if (!cancelled) {
          setEntries(Array.isArray(data) ? data : []);
          setStatus("ready");
        }
      } catch {
        if (!cancelled) setStatus("error");
      }
    };
    void loadEntries();
    return () => {
      cancelled = true;
    };
  }, [initialEntries]);

  // Sync deep-link hash (#entry-<id>) including alias resolution
  useEffect(() => {
    const syncFromHash = () => {
      const hash = window.location.hash;
      if (hash.startsWith("#entry-")) {
        const target = decodeURIComponent(hash.slice("#entry-".length));
        const resolved = resolveEntryByIdOrAlias(entries, target);
        if (resolved) setSelectedId(resolved.id);
      }
    };
    syncFromHash();
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, [entries]);

  const areas = useMemo(() => {
    const unique = new Set(entries.map((e) => e.area));
    return ["all", ...[...unique].toSorted()];
  }, [entries]);

  const filtered = useMemo(
    () => filterEntries(entries, { query, category, area }),
    [entries, query, category, area],
  );

  const versionGroups = useMemo(() => groupEntriesByVersion(filtered), [filtered]);
  const selectedEntry = useMemo(
    () => (selectedId ? resolveEntryByIdOrAlias(entries, selectedId) : null),
    [entries, selectedId],
  );

  const openEntry = (id: string) => {
    setSelectedId(id);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `#entry-${encodeURIComponent(id)}`);
    }
  };

  const closeEntry = () => {
    setSelectedId(null);
    if (typeof window !== "undefined" && window.location.hash.startsWith("#entry-")) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  };

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-6">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-stone-500">
              <Sparkles className="h-3.5 w-3.5" />
              WhatsApp Agent
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-stone-950">
              What&apos;s New
            </h1>
            <p className="mt-1 text-sm text-stone-600">
              Verified product features, improvements, fixes, and security updates.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <a
              href="./feed.xml"
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              <Rss className="h-3.5 w-3.5" />
              RSS Feed
            </a>
            <a
              href="https://github.com/imMamdouhaboammar/whatsapp-agent"
              target="_blank"
              rel="noreferrer"
              className="rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-stone-800"
            >
              GitHub
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        {/* Search & Filters */}
        <div className="space-y-4 rounded-2xl border border-stone-200 bg-white p-4">
          <div className="flex flex-col gap-3 sm:flex-row">
            <label className="relative flex-1">
              <span className="sr-only">Search product updates</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search features, fixes, PR #127, or areas..."
                className="w-full rounded-xl border border-stone-200 bg-stone-50 py-2 pl-9 pr-3 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-400 focus:bg-white focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-2 text-xs font-medium text-stone-600">
              <span>Area</span>
              <select
                value={area}
                onChange={(e) => setArea(e.target.value)}
                className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-900 focus:border-stone-400 focus:outline-none"
              >
                {areas.map((a) => (
                  <option key={a} value={a}>
                    {a === "all" ? "All areas" : a}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Category filter">
            {CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(cat.id)}
                  className={
                    active
                      ? "rounded-full bg-stone-900 px-3.5 py-1.5 text-xs font-medium text-white"
                      : "rounded-full border border-stone-200 bg-white px-3.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
                  }
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Exhaustive States */}
        {status === "loading" && (
          <div className="mt-8 space-y-4" aria-busy="true">
            <div className="h-28 animate-pulse rounded-2xl bg-stone-200/70" />
            <div className="h-28 animate-pulse rounded-2xl bg-stone-200/70" />
          </div>
        )}

        {status === "error" && (
          <div className="mt-8 rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-900">
            Unable to load product updates right now. Please refresh or check the RSS feed.
          </div>
        )}

        {status === "ready" && versionGroups.length === 0 && (
          <div className="mt-8 rounded-2xl border border-stone-200 bg-white p-8 text-center">
            <p className="text-sm font-medium text-stone-800">
              No product updates match your current search or filters.
            </p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setCategory("all");
                setArea("all");
              }}
              className="mt-3 rounded-lg bg-stone-900 px-4 py-2 text-xs font-medium text-white hover:bg-stone-800"
            >
              Reset filters
            </button>
          </div>
        )}

        {/* Sticky-Marker Changelog Timeline */}
        {status === "ready" && versionGroups.length > 0 && (
          <div className="mt-10 space-y-12">
            {versionGroups.map((group) => (
              <section
                key={group.version}
                className="relative grid gap-6 md:grid-cols-[180px_1fr]"
              >
                <div className="md:sticky md:top-6 md:self-start">
                  <div className="inline-flex items-center rounded-full bg-stone-900 px-3 py-1 text-xs font-semibold text-white">
                    {group.version === "unreleased" ? "Unreleased" : `v${group.version}`}
                  </div>
                  <p className="mt-2 text-xs font-medium text-stone-500">{group.dateLabel}</p>
                  <p className="mt-0.5 text-xs text-stone-500">
                    {group.entries.length} {group.entries.length === 1 ? "update" : "updates"}
                  </p>
                </div>

                <div className="space-y-4 border-l border-stone-200 pl-6">
                  {group.entries.map((entry) => (
                    <article
                      key={entry.id}
                      className="rounded-2xl border border-stone-200 bg-white p-5 transition-colors hover:border-stone-300"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 uppercase tracking-wide text-stone-800">
                          {entry.category}
                        </span>
                        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-stone-600">
                          {entry.area}
                        </span>
                        {entry.sources.pullRequests.map((pr) => (
                          <span key={pr} className="text-stone-500">
                            PR #{pr}
                          </span>
                        ))}
                      </div>

                      <h2 className="mt-2.5 text-base font-semibold text-stone-950">
                        {entry.title}
                      </h2>
                      <p className="mt-1.5 text-sm leading-relaxed text-stone-600">
                        {entry.summary}
                      </p>

                      <div className="mt-4 flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => openEntry(entry.id)}
                          className="text-xs font-semibold text-stone-900 underline decoration-stone-300 underline-offset-4 hover:decoration-stone-900"
                        >
                          View context & details
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>

      {selectedEntry && <EntryDetailDialog entry={selectedEntry} onClose={closeEntry} />}
    </div>
  );
}
