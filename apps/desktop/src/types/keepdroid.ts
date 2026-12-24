export type Locale = "en-US" | "zh-CN";

export type ThemePreference = "system" | "light" | "dark";

export type ColorSkin = "android" | "blue" | "mono";

export type DownloadChannel =
  | { kind: "auto" }
  | { kind: "global_official" }
  | { kind: "china_fast" }
  | { kind: "custom_url"; url: string };

export type ChecksumAlgorithm = "sha256" | "md5";

export type IncrementalCompareMode =
  | { kind: "fast"; mtime_tolerance_secs: number }
  | { kind: "size_only" }
  | { kind: "checksum"; algorithm: ChecksumAlgorithm };

export type VerifyLevel =
  | { kind: "fast_strict" }
  | { kind: "checksum"; algorithm: ChecksumAlgorithm };

export interface KeepDroidConfig {
  locale: Locale;
  adb_path: string | null;
  download_channel: DownloadChannel;
  proxy_url: string | null;
  default_incremental_mode: IncrementalCompareMode;
  default_verify_level: VerifyLevel;
  theme: ThemePreference;
  skin: ColorSkin;
  default_backup_dir: string | null;
}

export interface AdbStatus {
  available: boolean;
  path: string | null;
  source: string | null;
  version: string | null;
  diagnostic: string | null;
}

export interface DownloadSourceInfo {
  label: string;
  url: string;
}

export interface InstallOutcome {
  adb_path: string;
  version: string;
  source: string;
}

export type DeviceConnectionKind = "usb" | "wireless_tcp" | "emulator";

export type DeviceState =
  | "online"
  | "unauthorized"
  | "offline"
  | "recovery"
  | { other: string };

export interface DeviceInfo {
  serial: string;
  state: DeviceState;
  connection: DeviceConnectionKind;
  model: string | null;
  product: string | null;
  device: string | null;
  android_version: string | null;
  transport_id: string | null;
}

export type StorageRootKind =
  | "primary_emulated"
  | "secondary_user_emulated"
  | "external_removable"
  | "root_filesystem"
  | "custom_directory";

export interface StorageRoot {
  path: string;
  kind: StorageRootKind;
  label: string;
  file_count: number;
  total_bytes: number;
  readable: boolean;
}

export interface QuickStorageRoot {
  path: string;
  kind: StorageRootKind;
  label: string;
}

export interface DevicePackageHint {
  package_name: string;
  is_third_party: boolean;
  apk_hint: string | null;
}

export interface LocalDirEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size_bytes: number;
  mtime_secs: number;
  is_archive: boolean;
}

export interface LocalVolumeShortcut {
  name: string;
  path: string;
}

export interface LocalQuickPaths {
  default_dir: string;
  home: string | null;
  desktop: string | null;
  documents: string | null;
  downloads: string | null;
  volumes: LocalVolumeShortcut[];
}

export interface LocalDirSnapshot {
  entries: LocalDirEntry[];
  available_bytes: number | null;
  total_bytes: number | null;
}

export type ScanScope =
  | { kind: "all_user_storage" }
  | { kind: "full_root" }
  | { kind: "custom_paths"; paths: string[] };

export type ExclusionReason =
  | { kind: "virtual_kernel_fs"; fstype: string }
  | { kind: "duplicate_mount"; canonical: string }
  | { kind: "symlink_alias"; target: string | null };

export interface ExcludedPath {
  path: string;
  reason: ExclusionReason;
}

export type SkipReason =
  | { kind: "permission_denied" }
  | { kind: "disappeared_during_transfer" }
  | { kind: "host_filename_unsupported"; detail: string }
  | { kind: "io_error"; detail: string };

export interface SkippedEntry {
  path: string;
  reason: SkipReason;
  detail: string | null;
}

export interface FolderSummary {
  path: string;
  name: string;
  file_count: number;
  total_bytes: number;
  is_user_storage: boolean;
  readable: boolean;
}

export type StorageHintKind =
  | "high_value_android_data"
  | "vendor_local_backup"
  | "non_root_private_data_boundary";

export interface StorageHint {
  kind: StorageHintKind;
  path: string | null;
  code: string;
  message: string;
  file_count: number | null;
  total_bytes: number | null;
}

export interface ScanReport {
  device_serial: string;
  device_model: string | null;
  scope: ScanScope;
  roots: StorageRoot[];
  folders: FolderSummary[];
  excluded: ExcludedPath[];
  skipped: SkippedEntry[];
  hints: StorageHint[];
  total_files: number;
  total_bytes: number;
  scanned_at: string;
}

export type MirrorExtraPolicy = "quarantine" | "permanent_delete";

export type BackupMode =
  | { kind: "new_snapshot"; dest_root: string; folder_name: string | null }
  | { kind: "incremental_append"; target_dir: string }
  | { kind: "exact_mirror"; target_dir: string; extra_policy: MirrorExtraPolicy };

export interface BackupRequest {
  serial: string;
  scope: ScanScope;
  mode: BackupMode;
  incremental_mode: IncrementalCompareMode;
  verify_after_backup: boolean;
  verify_level: VerifyLevel;
  export_app_inventory: boolean;
  export_apks: boolean;
  locale: Locale;
}

export interface CaseCollisionRecord {
  remote_path: string;
  local_relative_path: string;
  collided_with: string;
}

export interface QuarantinedEntry {
  relative_path: string;
  moved_to: string | null;
  size_bytes: number;
}

export interface AppExportSummary {
  app_count: number;
  apks_exported: number;
  skipped: SkippedEntry[];
  inventory_file: string | null;
}

export interface BackupSummary {
  destination: string;
  mode: BackupMode;
  scope: ScanScope;
  incremental_mode: IncrementalCompareMode;
  files_copied: number;
  bytes_copied: number;
  files_skipped_unchanged: number;
  bytes_skipped_unchanged: number;
  fast_dir_streams: number;
  isolated_error_dirs: number;
  excluded: ExcludedPath[];
  skipped: SkippedEntry[];
  case_collisions: CaseCollisionRecord[];
  mirror_actions: QuarantinedEntry[];
  protected_unreadable_prefixes: string[];
  hints: StorageHint[];
  app_export: AppExportSummary | null;
  duration_ms: number;
}

export interface SizeMismatch {
  relative_path: string;
  remote_size: number;
  local_size: number;
}

export interface ChecksumMismatch {
  relative_path: string;
  algorithm: ChecksumAlgorithm;
  remote_digest: string;
  local_digest: string;
}

export interface MtimeDrift {
  relative_path: string;
  remote_mtime_secs: number;
  local_mtime_secs: number;
}

export type LiveChangeKind =
  | "modified_after_copy"
  | "created_after_copy"
  | "removed_after_copy";

export interface LiveDeviceChange {
  relative_path: string;
  kind: LiveChangeKind;
  copy_time_size: number | null;
  local_size: number | null;
  verify_time_size: number | null;
}

export type VerificationStatus = "passed" | "passed_with_skipped" | "failed";

export interface VerificationReport {
  status: VerificationStatus;
  level: VerifyLevel;
  local_dir: string;
  scope: ScanScope;
  remote_files: number;
  remote_bytes: number;
  local_files: number;
  local_bytes: number;
  matched_files: number;
  matched_bytes: number;
  missing_on_local: string[];
  extra_on_local: string[];
  size_mismatches: SizeMismatch[];
  checksum_mismatches: ChecksumMismatch[];
  mtime_drifts: MtimeDrift[];
  changed_during_backup?: LiveDeviceChange[];
  skipped_on_device: SkippedEntry[];
  excluded: ExcludedPath[];
  resolved_case_collisions: CaseCollisionRecord[];
  duration_ms: number;
  verified_at: string;
}

export type RunKind = "backup" | "verify";

export type RunStatus =
  | "running"
  | "completed"
  | "completed_with_warnings"
  | "cancelled"
  | "failed";

export interface RunRecord {
  run_id: string;
  kind: RunKind;
  status: RunStatus;
  source: string;
  device_serial: string;
  device_model: string | null;
  destination: string;
  started_at: string;
  finished_at: string | null;
  backup: BackupSummary | null;
  verification: VerificationReport | null;
  error_message: string | null;
  metadata: Record<string, string>;
}

export interface VerifyRequest {
  serial: string;
  local_dir: string;
  scope: ScanScope | null;
  level: VerifyLevel;
  known_skipped: SkippedEntry[];
  locale: Locale;
}

export type RemoteEntryKind = "file" | "directory" | "symlink" | "other";

export interface BatchDownloadItem {
  remote_path: string;
  name: string;
  is_dir: boolean;
  size_bytes: number;
}

export interface BatchTransferSummary {
  completed_files: number;
  total_files: number;
  bytes_transferred: number;
  warnings: string[];
}

export interface RemoteDirEntry {
  name: string;
  path: string;
  kind: RemoteEntryKind;
  size_bytes: number;
  mtime_secs: number;
  permissions: string | null;
  symlink_target: string | null;
  accessible?: boolean | null;
}

export type FilePreview =
  | { kind: "text"; content: string; mime: string; size_bytes: number }
  | { kind: "data_uri"; mime: string; data_uri: string; size_bytes: number }
  | { kind: "too_large"; size_bytes: number; limit_bytes: number; mime: string }
  | { kind: "unsupported"; mime: string; size_bytes: number };

export type CoreEvent =
  | {
      kind: "stage_changed";
      run_id: string | null;
      stage: string;
      message: string;
      timestamp: string;
    }
  | {
      kind: "destination_resolved";
      run_id: string | null;
      destination: string;
    }
  | {
      kind: "scan_progress";
      current_path: string;
      files_discovered: number;
      bytes_discovered: number;
    }
    | {
        kind: "transfer_progress";
        run_id: string | null;
        current_item: string;
        completed_files: number;
        total_files: number;
        completed_bytes: number;
        total_bytes: number;
        scanning_active?: boolean;
        skipped_unchanged_files?: number;
        skipped_unchanged_bytes?: number;
      }
    | {
        kind: "queue_item_updated";
        run_id: string | null;
        item_id: string;
        label: string;
        status: string;
        completed_files: number;
        total_files: number;
        completed_bytes: number;
        total_bytes: number;
        skipped_unchanged_files?: number;
        skipped_unchanged_bytes?: number;
        error_skips?: number;
        current_file?: string | null;
      }
  | {
      kind: "item_skipped";
      run_id: string | null;
      path: string;
      reason: SkipReason;
      detail: string | null;
    }
  | {
      kind: "log";
      run_id: string | null;
      level: "info" | "warn" | "error";
      message: string;
      timestamp: string;
    };
