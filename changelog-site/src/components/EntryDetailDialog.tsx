import { useEffect, useRef } from "react";
import { ArrowUpRight, CheckCircle2, ShieldAlert, X } from "lucide-react";
import { formatLogicalDate } from "../changelog-utils";
import type { PublicChangelogEntry } from "../types";

export interface EntryDetailDialogProps {
  entry: PublicChangelogEntry;
  onClose: () => void;
}

export function EntryDetailDialog({ entry, onClose }: EntryDetailDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeBtnRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "Tab" && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
      previousFocus?.focus();
    };
  }, [onClose]);

  const dateLabel = formatLogicalDate(
    entry.dates.releasedAt ?? entry.dates.publishedAt ?? entry.dates.mergedAt,
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="changelog-dialog-title"
        className="w-full max-w-2xl overflow-y-auto rounded-2xl border border-stone-200 bg-white p-6 text-stone-900 shadow-xl"
        style={{ maxHeight: "min(90dvh, 720px)" }}
      >
        <div className="flex items-start justify-between gap-4 border-b border-stone-200 pb-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-stone-600">
              <span className="rounded-full bg-stone-900 px-2.5 py-0.5 text-white">
                {entry.version === "unreleased" ? "Unreleased" : `v${entry.version}`}
              </span>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 uppercase tracking-wide text-stone-700">
                {entry.category}
              </span>
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-stone-700">
                {entry.area}
              </span>
              <span>{dateLabel}</span>
            </div>
            <h2 id="changelog-dialog-title" className="text-xl font-semibold text-stone-950">
              {entry.title}
            </h2>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close update details"
            className="rounded-lg border border-stone-200 p-2 text-stone-600 hover:bg-stone-100 hover:text-stone-950"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-5 text-sm leading-relaxed text-stone-700">
          <p className="text-base text-stone-800">{entry.summary}</p>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              Why It Matters
            </h3>
            <p className="mt-1 text-stone-800">{entry.context.why}</p>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              What Changed
            </h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-stone-800">
              {entry.context.whatChanged.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
              Impact & Availability
            </h3>
            <p className="mt-1 text-stone-800">{entry.context.impact}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 rounded-md bg-stone-100 px-2.5 py-1 font-medium text-stone-800">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                Availability: {entry.availability.status}
              </span>
              {entry.availability.requiresConfiguration && (
                <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2.5 py-1 font-medium text-amber-900">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {entry.availability.notes ?? "Requires configuration"}
                </span>
              )}
            </div>
          </section>

          {entry.context.upgradeNotes && (
            <section className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-amber-950">
              <h3 className="text-xs font-semibold uppercase tracking-wider">Upgrade Notes</h3>
              <p className="mt-1">{entry.context.upgradeNotes}</p>
            </section>
          )}

          {(entry.links.pullRequests.length > 0 || entry.links.issues.length > 0) && (
            <section className="border-t border-stone-200 pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                Verified References
              </h3>
              <div className="mt-2 flex flex-wrap gap-2">
                {entry.links.pullRequests.map((url, idx) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100"
                  >
                    PR #{entry.sources.pullRequests[idx]}
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </a>
                ))}
                {entry.links.issues.map((url, idx) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100"
                  >
                    Issue #{entry.sources.issues[idx]}
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </a>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
