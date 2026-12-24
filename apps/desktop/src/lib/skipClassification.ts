import type { RunRecord, SkipReason } from "../types/keepdroid";

/**
 * Mirrors `keepdroid_core::types::is_user_storage_content_path`:
 * returns true for user-storage volumes and paths inside them (`/storage/emulated/0/...`,
 * `/storage/emulated/999/...`, `/storage/<UUID>/...`), while treating Android's execute-only
 * `/storage/emulated` and `/storage/self` wrappers as system boundaries.
 */
export function isUserStorageContentPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\/+$/, "");
  if (!normalized.startsWith("/storage/")) {
    return false;
  }
  const rest = normalized.slice("/storage/".length);
  if (
    rest.length === 0 ||
    rest === "emulated" ||
    rest === "self" ||
    rest.startsWith("self/")
  ) {
    return false;
  }
  return true;
}

/**
 * Mirrors `keepdroid_core::types::is_android_app_data_path`:
 * returns true for paths inside `/storage/emulated/<user>/Android/data/...`, `.../Android/obb/...`,
 * or `/storage/<UUID>/Android/data|obb/...`.
 */
export function isAndroidAppDataPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\/+$/, "");
  if (!normalized.startsWith("/storage/")) {
    return false;
  }
  const rest = normalized.slice("/storage/".length);
  let afterRoot: string;
  if (rest.startsWith("emulated/")) {
    const sub = rest.slice("emulated/".length);
    const slash = sub.indexOf("/");
    if (slash < 0) return false;
    afterRoot = sub.slice(slash + 1);
  } else if (rest === "self" || rest.startsWith("self/") || rest === "emulated") {
    return false;
  } else {
    const slash = rest.indexOf("/");
    if (slash < 0) return false;
    afterRoot = rest.slice(slash + 1);
  }
  return (
    afterRoot === "Android/data" ||
    afterRoot.startsWith("Android/data/") ||
    afterRoot === "Android/obb" ||
    afterRoot.startsWith("Android/obb/")
  );
}

/**
 * Returns true when a skipped entry is an expected non-root Android system permission boundary
 * outside user storage (green / expected), and false when it sits inside user storage or is a
 * non-permission error (amber "Restricted skip" pill for visibility).
 */
export function isExpectedSystemSkip(path: string, reason: SkipReason | { kind: string }): boolean {
  return reason.kind === "permission_denied" && !isUserStorageContentPath(path);
}

/**
 * Mirrors `keepdroid_core::types::SkippedEntry::is_warning_worthy`:
 * returns true only when a skip should downgrade the overall run/verification status from green
 * to amber warning (any non-permission error, or `permission_denied` in personal folders outside
 * `Android/data` and `Android/obb`).
 */
export function isWarningWorthySkip(path: string, reason: SkipReason | { kind: string }): boolean {
  if (reason.kind !== "permission_denied") {
    return true;
  }
  if (!isUserStorageContentPath(path)) {
    return false;
  }
  return !isAndroidAppDataPath(path);
}

/**
 * Computes the effective visual tone of a persisted run record so runs whose only skips are
 * expected non-root permission boundaries (system partitions or app-private `Android/data` files)
 * render cleanly in green while still surfacing amber "Restricted skip" pills for inspection.
 */
export function effectiveRunTone(
  record: RunRecord,
): "ok" | "warning" | "error" | "cancelled" | "running" {
  if (record.status === "running") return "running";
  if (record.status === "cancelled") return "cancelled";
  if (record.status === "failed") return "error";
  if (record.status === "completed") return "ok";

  const skips = record.verification?.skipped_on_device ?? record.backup?.skipped ?? [];
  const hasWarningSkip = skips.some((s) => isWarningWorthySkip(s.path, s.reason));
  const hasCaseCollisions = (record.backup?.case_collisions.length ?? 0) > 0;
  return hasWarningSkip || hasCaseCollisions ? "warning" : "ok";
}
