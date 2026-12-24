import type { CSSProperties } from "react";

import {
  getAndroidDirectoryTip,
  getQueueItemBadge,
  type DirectoryTagTone,
} from "../lib/androidDirGuide";
import type { DevicePackageHint, Locale } from "../types/keepdroid";

export function tagToneBadgeStyle(tone: DirectoryTagTone): {
  className: string;
  style?: CSSProperties;
} {
  switch (tone) {
    // Tier 1: High-value personal assets — follows active skin accent cleanly
    case "personal":
      return {
        className: "border",
        style: {
          backgroundColor: "var(--tag-personal-bg)",
          color: "var(--tag-personal-text)",
          borderColor: "var(--tag-personal-border)",
        },
      };
    // Tier 2: App data, OEM services, and OS partitions — crisp neutral bordered badge
    case "ecosystem":
      return {
        className: "border",
        style: {
          backgroundColor: "transparent",
          borderColor: "var(--border-strong)",
          color: "var(--text-secondary)",
        },
      };
    // Tier 3b: Disposable caches & crash logs (low-emphasis dashed outline)
    case "cache":
      return {
        className: "border border-dashed opacity-80",
        style: {
          borderColor: "var(--border-strong)",
          color: "var(--text-muted)",
        },
      };
    // Tier 3a: AOSP pre-created auxiliary folders & unclassified user dirs (calm monochrome)
    case "muted":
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
  /** Optional on-device package map queried from ADB `pm list packages -f`. */
  devicePackages?: ReadonlyMap<string, DevicePackageHint>;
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
  devicePackages,
}: DirectoryBadgeTipProps) {
  const tip = getAndroidDirectoryTip(remotePath, entryName, locale, devicePackages);
  const fallback = !tip && allowGenericFallback ? getQueueItemBadge(remotePath, entryName, locale) : null;

  const tag = tip?.tag ?? fallback?.tag ?? null;
  const tone: DirectoryTagTone = tip?.tone ?? fallback?.tone ?? "muted";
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
