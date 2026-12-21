import type { RunRecord, SkipReason } from "../types/droidark";

/**
 * Mirrors `droidark_core::types::is_user_storage_content_path`:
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
 * Returns true when a skipped entry is an expected non-root Android system permission boundary
 * outside user storage (green / expected), and false when it requires user review (amber).
 */
export function isExpectedSystemSkip(path: string, reason: SkipReason | { kind: string }): boolean {
  return reason.kind === "permission_denied" && !isUserStorageContentPath(path);
}

/**
 * Computes the effective visual tone of a persisted run record so older runs whose only
 * warnings were expected non-user system permission skips render in calm green.
 */
export function effectiveRunTone(
  record: RunRecord,
): "ok" | "warning" | "error" | "cancelled" | "running" {
  if (record.status === "running") return "running";
  if (record.status === "cancelled") return "cancelled";
  if (record.status === "failed") return "error";
  if (record.status === "completed") return "ok";

  const skips = record.verification?.skipped_on_device ?? record.backup?.skipped ?? [];
  const hasUnexpectedSkip = skips.some((s) => !isExpectedSystemSkip(s.path, s.reason));
  const hasCaseCollisions = (record.backup?.case_collisions.length ?? 0) > 0;
  return hasUnexpectedSkip || hasCaseCollisions ? "warning" : "ok";
}
