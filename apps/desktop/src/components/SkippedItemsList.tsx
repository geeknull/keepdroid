import { useEffect, useMemo, useState } from "react";
import { Folder, Search, X } from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import type { SkipReason } from "../types/keepdroid";

export type SkippedFilter = "all" | "restricted" | "expected";

export interface SkippedItemEntry {
  path: string;
  reason: SkipReason;
  detail?: string | null;
}

interface SkippedItemsListProps {
  restrictedItems: SkippedItemEntry[];
  expectedItems: SkippedItemEntry[];
  filter: SkippedFilter;
  onFilterChange: (next: SkippedFilter) => void;
  t: TranslationKeys;
}

const INITIAL_VISIBLE = 200;
const LOAD_MORE_STEP = 300;

function formatSkipReason(reason: SkipReason, t: TranslationKeys): string {
  switch (reason.kind) {
    case "permission_denied":
      return t.actSkipReasonPermDenied;
    case "disappeared_during_transfer":
      return t.actSkipReasonDisappeared;
    case "host_filename_unsupported":
      return t.actSkipReasonUnsupportedName;
    case "io_error":
      return t.actSkipReasonIoError;
    default:
      return t.actSkipReasonOther;
  }
}

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "/";
  return path.slice(0, idx);
}

function compactDirLabel(dir: string): string {
  const stripped = dir.replace(/^\/storage\/emulated\/\d+\//, "");
  const parts = stripped.split("/").filter(Boolean);
  if (parts.length <= 3) return stripped || dir;
  return `…/${parts.slice(-3).join("/")}`;
}

export function SkippedItemsList({
  restrictedItems,
  expectedItems,
  filter,
  onFilterChange,
  t,
}: SkippedItemsListProps) {
  const [query, setQuery] = useState("");
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE);

  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE);
    if (filter === "expected") {
      setSelectedFolder(null);
    }
  }, [filter]);

  useEffect(() => {
    setVisibleLimit(INITIAL_VISIBLE);
  }, [query, selectedFolder]);

  const totalCount = restrictedItems.length + expectedItems.length;

  const restrictedFolders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of restrictedItems) {
      const parent = parentDirOf(item.path);
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8);
  }, [restrictedItems]);

  const pool = useMemo(() => {
    if (filter === "restricted") {
      return restrictedItems.map((item) => ({ item, expected: false }));
    }
    if (filter === "expected") {
      return expectedItems.map((item) => ({ item, expected: true }));
    }
    return [
      ...restrictedItems.map((item) => ({ item, expected: false })),
      ...expectedItems.map((item) => ({ item, expected: true })),
    ];
  }, [expectedItems, filter, restrictedItems]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return pool.filter(({ item, expected }) => {
      if (selectedFolder && !expected && parentDirOf(item.path) !== selectedFolder) {
        return false;
      }
      if (selectedFolder && expected) {
        return false;
      }
      if (!needle) return true;
      return (
        item.path.toLowerCase().includes(needle) ||
        (item.detail?.toLowerCase().includes(needle) ?? false)
      );
    });
  }, [pool, query, selectedFolder]);

  if (totalCount === 0) {
    return (
      <div className="py-1 font-mono text-xs" style={{ color: "var(--text-muted)" }}>
        {t.actNoSkippedYet}
      </div>
    );
  }

  const visibleItems = filtered.slice(0, visibleLimit);
  const remainingCount = Math.max(0, filtered.length - visibleItems.length);

  return (
    <div className="flex flex-col gap-2">
      {/* Filter Pills + Path Search */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => {
              onFilterChange("all");
              setSelectedFolder(null);
            }}
            className={`rounded px-2 py-1 font-medium transition-colors ${
              filter === "all"
                ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {t.actSkipFilterAll} ({totalCount})
          </button>

          <button
            type="button"
            onClick={() => {
              onFilterChange("restricted");
            }}
            className={`rounded px-2 py-1 font-medium transition-colors ${
              filter === "restricted"
                ? "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                : restrictedItems.length > 0
                  ? "text-amber-600/80 hover:bg-amber-500/10 dark:text-amber-400/80"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {t.actUnexpectedSkipPrefix} ({restrictedItems.length})
          </button>

          <button
            type="button"
            onClick={() => {
              onFilterChange("expected");
              setSelectedFolder(null);
            }}
            className={`rounded px-2 py-1 font-medium transition-colors ${
              filter === "expected"
                ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300"
                : expectedItems.length > 0
                  ? "text-emerald-600/80 hover:bg-emerald-500/10 dark:text-emerald-400/80"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {t.actExpectedSkipPrefix} ({expectedItems.length})
          </button>
        </div>

        <div
          className="flex items-center gap-1.5 rounded border px-2 py-1 text-xs"
          style={{
            backgroundColor: "var(--bg-window)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <Search className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder={t.actSkipSearchPlaceholder}
            className="w-44 bg-transparent text-xs outline-none placeholder:text-[var(--text-muted)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
              }}
              className="rounded p-0.5 hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Folder Summary Chips for Restricted Skips */}
      {filter !== "expected" && restrictedFolders.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span style={{ color: "var(--text-muted)" }}>{t.actSkipByFolder}:</span>
          {restrictedFolders.map(([dir, count]) => {
            const active = selectedFolder === dir;
            return (
              <button
                key={dir}
                type="button"
                onClick={() => {
                  if (active) {
                    setSelectedFolder(null);
                  } else {
                    onFilterChange("restricted");
                    setSelectedFolder(dir);
                  }
                }}
                title={dir}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                  active
                    ? "border-amber-500/50 bg-amber-500/20 text-amber-700 dark:text-amber-300"
                    : "border-amber-500/25 bg-amber-500/8 text-amber-700/90 hover:bg-amber-500/15 dark:text-amber-300/90"
                }`}
              >
                <Folder className="h-3 w-3 shrink-0" />
                <span>{compactDirLabel(dir)}</span>
                <span className="font-sans font-semibold">({count})</span>
              </button>
            );
          })}
          {selectedFolder && (
            <button
              type="button"
              onClick={() => {
                setSelectedFolder(null);
              }}
              className="rounded px-1.5 py-0.5 text-xs hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              {t.actSkipClearFolder}
            </button>
          )}
        </div>
      )}

      {/* Filtered List */}
      {filtered.length === 0 ? (
        <div className="py-2 text-xs" style={{ color: "var(--text-muted)" }}>
          {t.actSkipNoMatch}
        </div>
      ) : (
        <>
          <ul
            className="divide-y font-mono text-xs"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            {visibleItems.map(({ item, expected }) => (
              <li
                key={item.path}
                className="flex items-start justify-between gap-3 py-1.5"
                style={{ borderColor: "var(--border-hairline)" }}
                title={item.detail ?? item.path}
              >
                <span
                  className={`min-w-0 break-all leading-relaxed ${
                    expected
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-amber-600 dark:text-amber-400"
                  }`}
                >
                  {item.path}
                </span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 font-sans text-xs ${
                    expected
                      ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                      : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  }`}
                >
                  {expected
                    ? t.actSkipTagExpected
                    : `${t.actSkipTagUnexpected} · ${formatSkipReason(item.reason, t)}`}
                </span>
              </li>
            ))}
          </ul>

          {remainingCount > 0 && (
            <div className="flex items-center gap-2 pt-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setVisibleLimit((v) => v + LOAD_MORE_STEP);
                }}
                className="rounded border px-2.5 py-1 font-medium hover:bg-[var(--bg-hover)]"
                style={{
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)",
                }}
              >
                {t.actSkipLoadMore} ({remainingCount})
              </button>
              <button
                type="button"
                onClick={() => {
                  setVisibleLimit(filtered.length);
                }}
                className="rounded px-2 py-1 hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-muted)" }}
              >
                {t.actSkipShowAll} ({filtered.length})
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
