import type { CSSProperties } from "react";

import {
  getAndroidDirectoryTip,
  getQueueItemBadge,
  type DirectoryTagTone,
} from "../lib/androidDirGuide";
import type { Locale } from "../types/droidark";

export function tagToneBadgeStyle(tone: DirectoryTagTone): {
  className: string;
  style?: CSSProperties;
} {
  switch (tone) {
    case "media":
      return {
        className: "bg-sky-500/12 text-sky-600 dark:text-sky-400",
      };
    case "app":
      return {
        className: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400",
      };
    case "system":
      return {
        className: "bg-violet-500/12 text-violet-600 dark:text-violet-400",
      };
    case "cache":
      return {
        className: "bg-zinc-500/12 text-zinc-500 dark:text-zinc-400",
      };
    case "neutral":
    default:
      return {
        className: "",
        style: {
          backgroundColor: "var(--bg-subtle)",
          color: "var(--text-muted)",
        },
      };
  }
}

interface DirectoryBadgeTipProps {
  /** Logical Android POSIX path (e.g. `/storage/emulated/0/DCIM` or `/system`). */
  remotePath: string;
  /** Basename of the directory. */
  entryName: string;
  locale: Locale;
  /** Hide the colored short tag pill when a higher-priority pill (e.g. virtual kernel) is already shown. */
  hideBadge?: boolean;
  /** Show the inline `· short` description beside the tag pill (default `true`). */
  showShort?: boolean;
  /** Fall back to generic queue category tag when the path is not in the curated guide. */
  allowGenericFallback?: boolean;
}

/**
 * Single source of truth for Android directory semantic badges and inline descriptions,
 * shared identically across the phone file browser, transfer queue, and read-only result browser.
 */
export function DirectoryBadgeTip({
  remotePath,
  entryName,
  locale,
  hideBadge = false,
  showShort = true,
  allowGenericFallback = false,
}: DirectoryBadgeTipProps) {
  const tip = getAndroidDirectoryTip(remotePath, entryName, locale);
  const fallback = !tip && allowGenericFallback ? getQueueItemBadge(remotePath, entryName, locale) : null;

  const tag = tip?.tag ?? fallback?.tag ?? null;
  const tone: DirectoryTagTone = tip?.tone ?? fallback?.tone ?? "neutral";
  const detail = tip?.detail ?? fallback?.detail ?? undefined;
  const short = tip?.short ?? null;

  if (!tag && !short) {
    return null;
  }

  const pill = tagToneBadgeStyle(tone);

  return (
    <>
      {!hideBadge && tag && (
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ${pill.className}`}
          style={pill.style}
          title={detail}
        >
          {tag}
        </span>
      )}
      {showShort && short && (
        <span
          className="min-w-0 flex-1 truncate text-xs"
          style={{ color: "var(--text-muted)" }}
          title={detail}
        >
          · {short}
        </span>
      )}
    </>
  );
}
