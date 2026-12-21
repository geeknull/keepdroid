import { useCallback, useEffect, useState } from "react";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Eye,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Laptop,
  Link2,
  Pencil,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Smartphone,
  Square,
  Trash2,
  X,
  AlertTriangle,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatUnixSecs } from "../lib/format";
import type {
  BackupMode,
  BackupRequest,
  CoreEvent,
  DeviceInfo,
  FilePreview,
  IncrementalCompareMode,
  LocalDirEntry,
  LocalQuickPaths,
  Locale,
  MirrorExtraPolicy,
  QuickStorageRoot,
  RemoteDirEntry,
  RunRecord,
  ScanReport,
  ScanScope,
  VerifyLevel,
} from "../types/droidark";

interface WorkbenchViewProps {
  selectedDevice: DeviceInfo | null;
  locale: Locale;
  defaultIncremental: IncrementalCompareMode;
  defaultVerify: VerifyLevel;
  events: CoreEvent[];
  onClearEvents: () => void;
  onBackupFinished: (record: RunRecord) => void;
  onOpenHistoryRun: (runId: string) => void;
  t: TranslationKeys;
}

type BackupModeChoice = "snapshot" | "append" | "mirror";
type BackupScopeChoice = "storage" | "root" | "selected";
type DiffChoice = "fast" | "size_only" | "checksum";

function isPhonePathWritable(path: string): boolean {
  return path.startsWith("/storage/") || path.startsWith("/data/local/tmp");
}

function parentPosixPath(path: string): string {
  if (path === "/" || path.length === 0) return "/";
  const idx = path.lastIndexOf("/");
  return idx <= 0 ? "/" : path.slice(0, idx);
}

function joinPosix(dir: string, name: string): string {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

export function WorkbenchView({
  selectedDevice,
  locale,
  defaultIncremental,
  defaultVerify,
  events,
  onClearEvents,
  onBackupFinished,
  onOpenHistoryRun,
  t,
}: WorkbenchViewProps) {
  // Left pane (Phone)
  const [phonePath, setPhonePath] = useState("/storage/emulated/0");
  const [phoneRoots, setPhoneRoots] = useState<QuickStorageRoot[]>([]);
  const [phoneEntries, setPhoneEntries] = useState<RemoteDirEntry[]>([]);
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneChecked, setPhoneChecked] = useState<string[]>([]);
  const [phoneSearch, setPhoneSearch] = useState("");
  const [phoneSearchActive, setPhoneSearchActive] = useState(false);

  // Scan metadata overlaid onto phone folders (optional, on-demand)
  const [scanReport, setScanReport] = useState<ScanReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanDrawerOpen, setScanDrawerOpen] = useState(false);

  // Inline preview bar for clicked phone file
  const [previewEntry, setPreviewEntry] = useState<RemoteDirEntry | null>(null);
  const [previewData, setPreviewData] = useState<FilePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Right pane (Mac local filesystem)
  const [localQuick, setLocalQuick] = useState<LocalQuickPaths | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [localEntries, setLocalEntries] = useState<LocalDirEntry[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [localChecked, setLocalChecked] = useState<string[]>([]);

  // Bottom dock backup controls & compact options popover
  const [modeChoice, setModeChoice] = useState<BackupModeChoice>("snapshot");
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [scopeChoice, setScopeChoice] = useState<BackupScopeChoice>("storage");
  const [diffChoice, setDiffChoice] = useState<DiffChoice>(() => {
    if (defaultIncremental.kind === "size_only") return "size_only";
    if (defaultIncremental.kind === "checksum") return "checksum";
    return "fast";
  });
  const [verifyAfter, setVerifyAfter] = useState(true);
  const [verifyChecksum, setVerifyChecksum] = useState(defaultVerify.kind === "checksum");
  const [exportApps, setExportApps] = useState(false);
  const [exportApks, setExportApks] = useState(false);
  const [mirrorPolicy, setMirrorPolicy] = useState<MirrorExtraPolicy>("quarantine");
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);

  // Active job state & subtle notification bar
  const [busyMode, setBusyMode] = useState<"idle" | "transfer" | "backup">("idle");
  const [notice, setNotice] = useState<{
    kind: "ok" | "error";
    text: string;
    runId?: string;
  } | null>(null);

  const onlineSerial =
    selectedDevice && selectedDevice.state === "online" ? selectedDevice.serial : null;

  const loadLocalDir = useCallback(async (dir: string): Promise<void> => {
    if (!dir) return;
    setLocalLoading(true);
    try {
      const list = await api.localListDir(dir);
      setLocalEntries(list);
      setLocalPath(dir);
      setLocalChecked([]);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setLocalLoading(false);
    }
  }, []);

  useEffect(() => {
    api
      .localQuickPaths()
      .then((qp) => {
        setLocalQuick(qp);
        void loadLocalDir(qp.default_dir);
      })
      .catch(() => {
        // Ignore outside Tauri runtime.
      });
  }, [loadLocalDir]);

  const loadPhoneDir = useCallback(
    async (dir: string): Promise<void> => {
      if (!onlineSerial) return;
      setPhoneLoading(true);
      setPhoneSearchActive(false);
      setNotice(null);
      try {
        const list = await api.filesListDir(onlineSerial, dir);
        setPhoneEntries(list);
        setPhonePath(dir);
        setPhoneChecked([]);
      } catch (err) {
        setNotice({ kind: "error", text: errorMessage(err) });
      } finally {
        setPhoneLoading(false);
      }
    },
    [onlineSerial],
  );

  useEffect(() => {
    if (!onlineSerial) {
      setPhoneEntries([]);
      setPhoneRoots([]);
      setPhoneChecked([]);
      setScanReport(null);
      return;
    }
    api
      .filesStorageRoots(onlineSerial)
      .then((roots) => {
        setPhoneRoots(roots);
      })
      .catch(() => {
        setPhoneRoots([]);
      });
    void loadPhoneDir("/storage/emulated/0");
  }, [onlineSerial, loadPhoneDir]);

  const handleScanSizes = async (): Promise<void> => {
    if (!onlineSerial) return;
    setScanning(true);
    setNotice(null);
    try {
      const scope: ScanScope =
        phonePath === "/" ? { kind: "full_root" } : { kind: "all_user_storage" };
      const report = await api.scanDevice(onlineSerial, scope, locale);
      setScanReport(report);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setScanning(false);
    }
  };

  const handlePhoneSearch = async (): Promise<void> => {
    if (!onlineSerial || phoneSearch.trim().length === 0) return;
    setPhoneLoading(true);
    setNotice(null);
    try {
      const hits = await api.filesSearch(onlineSerial, phonePath, phoneSearch.trim());
      setPhoneEntries(hits);
      setPhoneSearchActive(true);
      setPhoneChecked([]);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setPhoneLoading(false);
    }
  };

  const handlePreviewFile = async (entry: RemoteDirEntry): Promise<void> => {
    if (!onlineSerial || entry.kind !== "file") return;
    setPreviewEntry(entry);
    setPreviewData(null);
    setPreviewLoading(true);
    try {
      const data = await api.filesPreview(onlineSerial, entry.path, entry.size_bytes);
      setPreviewData(data);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleCopyPhoneToMac = async (): Promise<void> => {
    if (!onlineSerial || !localPath || phoneChecked.length === 0) return;
    setBusyMode("transfer");
    setNotice(null);
    try {
      const selected = phoneEntries.filter((e) => phoneChecked.includes(e.path));
      for (const item of selected) {
        const dest = joinPosix(localPath, item.name);
        await api.filesDownload(onlineSerial, item.path, dest, item.kind === "directory");
      }
      setPhoneChecked([]);
      await loadLocalDir(localPath);
      setNotice({
        kind: "ok",
        text: `${t.dockCopyToMac}: ${selected.length} ${t.dockItemsCount}`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setBusyMode("idle");
    }
  };

  const handleUploadMacToPhone = async (): Promise<void> => {
    if (!onlineSerial || localChecked.length === 0 || !isPhonePathWritable(phonePath)) return;
    setBusyMode("transfer");
    setNotice(null);
    try {
      const selected = localEntries.filter((e) => localChecked.includes(e.path));
      for (const item of selected) {
        const dest = joinPosix(phonePath, item.name);
        await api.filesUpload(onlineSerial, item.path, dest);
      }
      setLocalChecked([]);
      await loadPhoneDir(phonePath);
      setNotice({
        kind: "ok",
        text: `${t.dockUploadToPhone}: ${selected.length} ${t.dockItemsCount}`,
      });
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setBusyMode("idle");
    }
  };

  const handleStartBackup = async (): Promise<void> => {
    if (!onlineSerial || !localPath) return;
    setOptionsOpen(false);
    setBusyMode("backup");
    setNotice(null);
    onClearEvents();

    const scope: ScanScope =
      scopeChoice === "selected" && phoneChecked.length > 0
        ? { kind: "custom_paths", paths: phoneChecked }
        : scopeChoice === "root"
          ? { kind: "full_root" }
          : { kind: "all_user_storage" };

    let mode: BackupMode;
    switch (modeChoice) {
      case "snapshot":
        mode = { kind: "new_snapshot", dest_root: localPath, folder_name: null };
        break;
      case "append":
        mode = { kind: "incremental_append", target_dir: localPath };
        break;
      case "mirror":
        mode = {
          kind: "exact_mirror",
          target_dir: localPath,
          extra_policy: mirrorPolicy,
        };
        break;
    }

    const incrementalMode: IncrementalCompareMode =
      diffChoice === "size_only"
        ? { kind: "size_only" }
        : diffChoice === "checksum"
          ? { kind: "checksum", algorithm: "sha256" }
          : { kind: "fast", mtime_tolerance_secs: 2 };

    const verifyLevel: VerifyLevel = verifyChecksum
      ? { kind: "checksum", algorithm: "sha256" }
      : { kind: "fast_strict" };

    const req: BackupRequest = {
      serial: onlineSerial,
      scope,
      mode,
      incremental_mode: incrementalMode,
      verify_after_backup: verifyAfter,
      verify_level: verifyLevel,
      export_app_inventory: exportApps || exportApks,
      export_apks: exportApks,
      locale,
    };

    try {
      const record = await api.startBackup(req);
      onBackupFinished(record);
      await loadLocalDir(localPath);
      const verSummary = record.verification
        ? `${record.verification.matched_files}/${record.verification.remote_files} ${t.historyMatched}`
        : `${record.backup?.files_copied ?? 0} ${t.historyCopied}`;
      setNotice({
        kind: "ok",
        text: `${record.run_id} · ${verSummary}`,
        runId: record.run_id,
      });
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    } finally {
      setBusyMode("idle");
    }
  };

  const handlePhoneMkdir = async (): Promise<void> => {
    if (!onlineSerial) return;
    const name = window.prompt(t.promptNewFolder);
    if (!name || name.trim().length === 0) return;
    try {
      await api.filesMkdir(onlineSerial, joinPosix(phonePath, name.trim()));
      await loadPhoneDir(phonePath);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const handlePhoneRename = async (entry: RemoteDirEntry): Promise<void> => {
    if (!onlineSerial) return;
    const next = window.prompt(t.promptRename, entry.name);
    if (!next || next.trim().length === 0 || next.trim() === entry.name) return;
    try {
      const target = joinPosix(parentPosixPath(entry.path), next.trim());
      await api.filesRename(onlineSerial, entry.path, target);
      await loadPhoneDir(phonePath);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const handlePhoneDelete = async (entry: RemoteDirEntry): Promise<void> => {
    if (!onlineSerial) return;
    if (!window.confirm(`${t.confirmDeletePhone}\n\n${entry.path}`)) return;
    try {
      await api.filesDelete(onlineSerial, entry.path);
      if (previewEntry?.path === entry.path) {
        setPreviewEntry(null);
        setPreviewData(null);
      }
      await loadPhoneDir(phonePath);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const handleLocalMkdir = async (): Promise<void> => {
    if (!localPath) return;
    const name = window.prompt(t.promptNewFolder);
    if (!name || name.trim().length === 0) return;
    try {
      await api.localMkdir(joinPosix(localPath, name.trim()));
      await loadLocalDir(localPath);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const handleLocalRename = async (entry: LocalDirEntry): Promise<void> => {
    const next = window.prompt(t.promptRename, entry.name);
    if (!next || next.trim().length === 0 || next.trim() === entry.name) return;
    try {
      const target = joinPosix(parentPosixPath(entry.path), next.trim());
      await api.localRename(entry.path, target);
      await loadLocalDir(localPath);
    } catch (err) {
      setNotice({ kind: "error", text: errorMessage(err) });
    }
  };

  const handleChooseLocalFolder = async (): Promise<void> => {
    const picked = await api.pickDirectory(t.paneComputer);
    if (picked) {
      await loadLocalDir(picked);
    }
  };

  const togglePhoneCheck = (path: string): void => {
    setPhoneChecked((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path],
    );
  };

  const toggleLocalCheck = (path: string): void => {
    setLocalChecked((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path],
    );
  };

  const folderScanLookup = new Map(
    (scanReport?.folders ?? []).map((f) => [f.path, f]),
  );

  const phoneWritable = isPhonePathWritable(phonePath);
  const phoneCrumbs =
    phonePath === "/"
      ? ["/"]
      : ["/", ...phonePath.split("/").filter((s) => s.length > 0)];
  const localCrumbs =
    localPath === "/" || localPath.length === 0
      ? ["/"]
      : ["/", ...localPath.split("/").filter((s) => s.length > 0)];

  const latestProgress = [...events]
    .reverse()
    .find(
      (e): e is Extract<CoreEvent, { kind: "transfer_progress" }> =>
        e.kind === "transfer_progress",
    );
  const latestStage = [...events]
    .reverse()
    .find(
      (e): e is Extract<CoreEvent, { kind: "stage_changed" }> =>
        e.kind === "stage_changed",
    );

  const canStartBackup =
    Boolean(onlineSerial) &&
    Boolean(localPath) &&
    busyMode === "idle" &&
    !(modeChoice === "mirror" && mirrorPolicy === "permanent_delete" && !deleteConfirmed);

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* Dual-Pane Full-Bleed Split View: Left Android Phone | Right Mac Computer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT PANE: ANDROID PHONE */}
        <section
          className="flex min-w-0 flex-1 flex-col border-r"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          {/* Phone Pane Header */}
          <div
            className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Smartphone className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <span className="text-xs font-semibold">{t.panePhone}</span>

              <div
                className="flex items-center rounded-md p-0.5 text-[11px]"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                {(phoneRoots.length > 0
                  ? phoneRoots
                  : [
                      {
                        path: "/storage/emulated/0",
                        kind: "primary_emulated" as const,
                        label: t.phoneRootUser,
                      },
                    ]
                ).map((root) => {
                  const active = phonePath.startsWith(root.path);
                  return (
                    <button
                      key={root.path}
                      type="button"
                      disabled={!onlineSerial}
                      onClick={() => loadPhoneDir(root.path)}
                      className={`rounded px-2 py-0.5 font-medium ${
                        active
                          ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {root.kind === "primary_emulated" ? t.phoneRootUser : root.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={!onlineSerial}
                  onClick={() => loadPhoneDir("/")}
                  className={`rounded px-2 py-0.5 font-medium ${
                    !phonePath.startsWith("/storage")
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {t.phoneRootFull}
                </button>
              </div>

              {onlineSerial && !phoneWritable && (
                <span
                  className="truncate rounded px-1.5 py-0.5 text-[10px]"
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    color: "var(--text-muted)",
                  }}
                >
                  {t.phoneReadOnlyBadge}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={!onlineSerial || scanning}
                onClick={handleScanSizes}
                className="flex items-center gap-1 rounded px-2 py-1 text-[11px] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                style={{ color: "var(--text-secondary)" }}
                title={t.phoneScanSizes}
              >
                <HardDrive className={`h-3.5 w-3.5 ${scanning ? "animate-pulse" : ""}`} />
                <span>{scanning ? t.phoneScanning : t.phoneScanSizes}</span>
              </button>
              <button
                type="button"
                disabled={!onlineSerial || !phoneWritable}
                onClick={handlePhoneMkdir}
                className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actNewFolder}
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!onlineSerial}
                onClick={() => loadPhoneDir(phonePath)}
                className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actRefresh}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${phoneLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Phone Breadcrumb & Search Row */}
          <div
            className="flex h-8 shrink-0 items-center gap-1.5 border-b px-2.5 text-[11px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <button
              type="button"
              disabled={!onlineSerial || phonePath === "/"}
              onClick={() => loadPhoneDir(parentPosixPath(phonePath))}
              className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-30"
              title={t.actUp}
            >
              <ArrowUp className="h-3 w-3" />
            </button>

            <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto font-mono">
              {phoneCrumbs.map((seg, idx) => {
                const target =
                  idx === 0 ? "/" : `/${phoneCrumbs.slice(1, idx + 1).join("/")}`;
                return (
                  <span key={target} className="flex shrink-0 items-center">
                    {idx > 1 && <span style={{ color: "var(--text-muted)" }}>/</span>}
                    <button
                      type="button"
                      disabled={!onlineSerial}
                      onClick={() => loadPhoneDir(target)}
                      className="rounded px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                      style={{
                        color:
                          idx === phoneCrumbs.length - 1
                            ? "var(--text-primary)"
                            : "var(--text-muted)",
                      }}
                    >
                      {seg}
                    </button>
                  </span>
                );
              })}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2"
                  style={{ color: "var(--text-muted)" }}
                />
                <input
                  type="text"
                  disabled={!onlineSerial}
                  value={phoneSearch}
                  onChange={(e) => {
                    setPhoneSearch(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      void handlePhoneSearch();
                    }
                  }}
                  placeholder={t.phoneFilterPlaceholder}
                  className="w-36 rounded border py-0.5 pr-5 pl-6 text-[11px] outline-none focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: "var(--bg-window)",
                    borderColor: "var(--border-hairline)",
                  }}
                />
                {(phoneSearchActive || phoneSearch.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      setPhoneSearch("");
                      if (phoneSearchActive) {
                        void loadPhoneDir(phonePath);
                      }
                    }}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Optional Compact Scan Summary Strip */}
          {scanReport && (
            <div
              className="shrink-0 border-b px-3 py-1.5 text-[11px]"
              style={{
                backgroundColor: "var(--bg-window)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3 tabular-nums">
                  <span>
                    {t.scanSummaryLine}:{" "}
                    <strong>
                      {scanReport.total_files.toLocaleString()} ({formatBytes(scanReport.total_bytes)})
                    </strong>
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>
                    {t.scanSkippedLabel}: {scanReport.skipped.length}
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>
                    {t.scanExcludedLabel}: {scanReport.excluded.length}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setScanDrawerOpen((v) => !v);
                    }}
                    className="font-medium hover:underline"
                    style={{ color: "var(--accent-text)" }}
                  >
                    {scanDrawerOpen ? t.scanHideDetails : t.scanShowDetails}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScanReport(null);
                      setScanDrawerOpen(false);
                    }}
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {scanDrawerOpen && (
                <div
                  className="mt-2 max-h-36 space-y-1.5 overflow-y-auto border-t pt-2"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  {scanReport.hints.map((h) => (
                    <div
                      key={h.code + (h.path ?? "")}
                      className="leading-snug"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      • {h.message}
                    </div>
                  ))}
                  {scanReport.excluded.slice(0, 12).map((ex) => (
                    <div
                      key={`ex:${ex.path}`}
                      className="font-mono text-[10px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      [dedup/guard] {ex.path} ({ex.reason.kind})
                    </div>
                  ))}
                  {scanReport.skipped.slice(0, 12).map((sk) => (
                    <div
                      key={`sk:${sk.path}`}
                      className="font-mono text-[10px] text-amber-600 dark:text-amber-400"
                    >
                      [skip] {sk.path} ({sk.reason.kind})
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Phone File List */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {!onlineSerial ? (
              <div
                className="flex h-full items-center justify-center px-6 text-center text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                {t.phoneEmptyNoDevice}
              </div>
            ) : phoneEntries.length === 0 && !phoneLoading ? (
              <div
                className="flex h-full items-center justify-center text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                {t.phoneEmptyDir}
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead
                  className="sticky top-0 z-10 border-b text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-hairline)",
                    color: "var(--text-muted)",
                  }}
                >
                  <tr>
                    <th className="w-7 py-1.5 pl-3">
                      <input
                        type="checkbox"
                        checked={
                          phoneEntries.length > 0 &&
                          phoneChecked.length === phoneEntries.length
                        }
                        onChange={(e) => {
                          setPhoneChecked(
                            e.target.checked ? phoneEntries.map((item) => item.path) : [],
                          );
                        }}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                    </th>
                    <th className="px-2 py-1.5 font-medium">{t.colName}</th>
                    <th className="w-24 whitespace-nowrap px-2 py-1.5 text-right font-medium">
                      {t.colSize}
                    </th>
                    <th className="w-36 whitespace-nowrap px-2 py-1.5 font-medium">
                      {t.colModified}
                    </th>
                    <th className="w-20 py-1.5 pr-2" />
                  </tr>
                </thead>
                <tbody>
                  {phoneEntries.map((entry) => {
                    const checked = phoneChecked.includes(entry.path);
                    const folderMeta = folderScanLookup.get(entry.path);
                    return (
                      <tr
                        key={entry.path}
                        onClick={() => {
                          togglePhoneCheck(entry.path);
                        }}
                        onDoubleClick={() => {
                          if (entry.kind === "directory") {
                            void loadPhoneDir(entry.path);
                          } else if (entry.kind === "file") {
                            void handlePreviewFile(entry);
                          }
                        }}
                        className={`group cursor-default border-b ${
                          checked ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--bg-hover)]"
                        }`}
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        <td
                          className="py-1.5 pl-3"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              togglePhoneCheck(entry.path);
                            }}
                            className="h-3.5 w-3.5 accent-[var(--accent)]"
                          />
                        </td>
                        <td className="max-w-0 truncate px-2 py-1.5">
                          <div className="flex items-center gap-1.5">
                            {entry.kind === "directory" && (
                              <Folder className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                            )}
                            {entry.kind === "file" && (
                              <FileIcon
                                className="h-3.5 w-3.5 shrink-0"
                                style={{ color: "var(--text-muted)" }}
                              />
                            )}
                            {entry.kind === "symlink" && (
                              <Link2
                                className="h-3.5 w-3.5 shrink-0"
                                style={{ color: "var(--text-muted)" }}
                              />
                            )}
                            <span className="truncate">
                              {phoneSearchActive ? entry.path : entry.name}
                            </span>
                            {entry.symlink_target && (
                              <span
                                className="truncate font-mono text-[10px]"
                                style={{ color: "var(--text-muted)" }}
                              >
                                → {entry.symlink_target}
                              </span>
                            )}
                          </div>
                        </td>
                        <td
                          className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {entry.kind === "file"
                            ? formatBytes(entry.size_bytes)
                            : folderMeta
                              ? formatBytes(folderMeta.total_bytes)
                              : "—"}
                        </td>
                        <td
                          className="whitespace-nowrap px-2 py-1.5 text-[11px] tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatUnixSecs(entry.mtime_secs)}
                        </td>
                        <td
                          className="whitespace-nowrap py-1 pr-2 text-right"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <div className="inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100">
                            {entry.kind === "file" && (
                              <button
                                type="button"
                                onClick={() => handlePreviewFile(entry)}
                                className="rounded p-1 hover:bg-[var(--bg-hover)]"
                                title={t.actPreview}
                              >
                                <Eye className="h-3 w-3" />
                              </button>
                            )}
                            {phoneWritable && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handlePhoneRename(entry)}
                                  className="rounded p-1 hover:bg-[var(--bg-hover)]"
                                  title={t.actRename}
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePhoneDelete(entry)}
                                  className="rounded p-1 text-red-500 hover:bg-red-500/10"
                                  title={t.actDelete}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Collapsible File Preview Strip */}
          {previewEntry && (
            <div
              className="flex max-h-56 shrink-0 flex-col border-t"
              style={{
                backgroundColor: "var(--bg-window)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <div
                className="flex items-center justify-between border-b px-3 py-1.5 text-[11px]"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <span className="truncate font-medium">
                  {t.previewTitle}: {previewEntry.name} ({formatBytes(previewEntry.size_bytes)})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewEntry(null);
                    setPreviewData(null);
                  }}
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-3 text-xs">
                {previewLoading && (
                  <span style={{ color: "var(--text-muted)" }}>Loading...</span>
                )}
                {previewData?.kind === "text" && (
                  <pre className="whitespace-pre-wrap font-mono text-[11px]">
                    {previewData.content}
                  </pre>
                )}
                {previewData?.kind === "data_uri" && previewData.mime.startsWith("image/") && (
                  <img
                    src={previewData.data_uri}
                    alt={previewEntry.name}
                    className="max-h-40 rounded object-contain"
                  />
                )}
                {previewData?.kind === "data_uri" && previewData.mime.startsWith("audio/") && (
                  <audio controls src={previewData.data_uri} className="w-full" />
                )}
                {previewData?.kind === "data_uri" && previewData.mime.startsWith("video/") && (
                  <video controls src={previewData.data_uri} className="max-h-40 w-full" />
                )}
                {previewData?.kind === "too_large" && (
                  <span style={{ color: "var(--text-secondary)" }}>{t.previewTooLarge}</span>
                )}
                {previewData?.kind === "unsupported" && (
                  <span style={{ color: "var(--text-muted)" }}>{t.previewUnsupported}</span>
                )}
              </div>
            </div>
          )}

          {/* Phone Footer */}
          <div
            className="flex h-7 shrink-0 items-center justify-between border-t px-3 text-[11px] tabular-nums"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-muted)",
            }}
          >
            <span>
              {phoneEntries.length} {t.dockItemsCount}
              {phoneChecked.length > 0 ? ` · ${t.dockItemsSelected} ${phoneChecked.length}` : ""}
            </span>
            <span className="truncate font-mono">{phonePath}</span>
          </div>
        </section>

        {/* RIGHT PANE: LOCAL MAC COMPUTER */}
        <section
          className="flex min-w-0 flex-1 flex-col"
          style={{ backgroundColor: "var(--bg-surface)" }}
        >
          {/* Mac Pane Header */}
          <div
            className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Laptop className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <span className="text-xs font-semibold">{t.paneComputer}</span>

              <div className="flex items-center gap-1 text-[11px]">
                {localQuick?.documents && (
                  <button
                    type="button"
                    onClick={() => loadLocalDir(localQuick.documents ?? "")}
                    className={`rounded px-2 py-0.5 ${
                      localPath === localQuick.documents
                        ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {t.computerQuickDocs}
                  </button>
                )}
                {localQuick?.desktop && (
                  <button
                    type="button"
                    onClick={() => loadLocalDir(localQuick.desktop ?? "")}
                    className={`rounded px-2 py-0.5 ${
                      localPath === localQuick.desktop
                        ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {t.computerQuickDesktop}
                  </button>
                )}
                {localQuick?.downloads && (
                  <button
                    type="button"
                    onClick={() => loadLocalDir(localQuick.downloads ?? "")}
                    className={`rounded px-2 py-0.5 ${
                      localPath === localQuick.downloads
                        ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {t.computerQuickDownloads}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleChooseLocalFolder}
                  className="rounded px-2 py-0.5 text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
                >
                  {t.computerChooseFolder}
                </button>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={!localPath}
                onClick={() => api.localOpenInFileManager(localPath)}
                className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.computerOpenFinder}
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!localPath}
                onClick={handleLocalMkdir}
                className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actNewFolder}
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!localPath}
                onClick={() => loadLocalDir(localPath)}
                className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actRefresh}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${localLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Mac Breadcrumb Row */}
          <div
            className="flex h-8 shrink-0 items-center gap-1.5 border-b px-2.5 text-[11px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <button
              type="button"
              disabled={!localPath || localPath === "/"}
              onClick={() => loadLocalDir(parentPosixPath(localPath))}
              className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-30"
              title={t.actUp}
            >
              <ArrowUp className="h-3 w-3" />
            </button>

            <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto font-mono">
              {localCrumbs.map((seg, idx) => {
                const target =
                  idx === 0 ? "/" : `/${localCrumbs.slice(1, idx + 1).join("/")}`;
                return (
                  <span key={target} className="flex shrink-0 items-center">
                    {idx > 1 && <span style={{ color: "var(--text-muted)" }}>/</span>}
                    <button
                      type="button"
                      onClick={() => loadLocalDir(target)}
                      className="rounded px-1 py-0.5 hover:bg-[var(--bg-hover)]"
                      style={{
                        color:
                          idx === localCrumbs.length - 1
                            ? "var(--text-primary)"
                            : "var(--text-muted)",
                      }}
                    >
                      {seg}
                    </button>
                  </span>
                );
              })}
            </div>
          </div>

          {/* Mac Directory Table */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {localEntries.length === 0 && !localLoading ? (
              <div
                className="flex h-full items-center justify-center text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                {t.computerEmptyDir}
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead
                  className="sticky top-0 z-10 border-b text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-hairline)",
                    color: "var(--text-muted)",
                  }}
                >
                  <tr>
                    <th className="w-7 py-1.5 pl-3">
                      <input
                        type="checkbox"
                        checked={
                          localEntries.length > 0 &&
                          localChecked.length === localEntries.length
                        }
                        onChange={(e) => {
                          setLocalChecked(
                            e.target.checked ? localEntries.map((item) => item.path) : [],
                          );
                        }}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                    </th>
                    <th className="px-2 py-1.5 font-medium">{t.colName}</th>
                    <th className="w-24 whitespace-nowrap px-2 py-1.5 text-right font-medium">
                      {t.colSize}
                    </th>
                    <th className="w-36 whitespace-nowrap px-2 py-1.5 font-medium">
                      {t.colModified}
                    </th>
                    <th className="w-10 py-1.5 pr-2" />
                  </tr>
                </thead>
                <tbody>
                  {localEntries.map((entry) => {
                    const checked = localChecked.includes(entry.path);
                    return (
                      <tr
                        key={entry.path}
                        onClick={() => {
                          toggleLocalCheck(entry.path);
                        }}
                        onDoubleClick={() => {
                          if (entry.is_dir) {
                            void loadLocalDir(entry.path);
                          }
                        }}
                        className={`group cursor-default border-b ${
                          checked ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--bg-hover)]"
                        }`}
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        <td
                          className="py-1.5 pl-3"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              toggleLocalCheck(entry.path);
                            }}
                            className="h-3.5 w-3.5 accent-[var(--accent)]"
                          />
                        </td>
                        <td className="max-w-0 truncate px-2 py-1.5">
                          <div className="flex items-center gap-1.5">
                            {entry.is_archive ? (
                              <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                            ) : entry.is_dir ? (
                              <Folder className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                            ) : (
                              <FileIcon
                                className="h-3.5 w-3.5 shrink-0"
                                style={{ color: "var(--text-muted)" }}
                              />
                            )}
                            <span className="truncate">{entry.name}</span>
                            {entry.is_archive && (
                              <span
                                className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                                style={{
                                  backgroundColor: "var(--accent-soft)",
                                  color: "var(--accent-text)",
                                }}
                              >
                                {t.computerArchiveTag}
                              </span>
                            )}
                          </div>
                        </td>
                        <td
                          className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {entry.is_dir ? "—" : formatBytes(entry.size_bytes)}
                        </td>
                        <td
                          className="whitespace-nowrap px-2 py-1.5 text-[11px] tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatUnixSecs(entry.mtime_secs)}
                        </td>
                        <td
                          className="whitespace-nowrap py-1 pr-2 text-right"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => handleLocalRename(entry)}
                            className="rounded p-1 opacity-0 hover:bg-[var(--bg-hover)] group-hover:opacity-100"
                            title={t.actRename}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Mac Footer */}
          <div
            className="flex h-7 shrink-0 items-center justify-between border-t px-3 text-[11px] tabular-nums"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-muted)",
            }}
          >
            <span>
              {localEntries.length} {t.dockItemsCount}
              {localChecked.length > 0 ? ` · ${t.dockItemsSelected} ${localChecked.length}` : ""}
            </span>
            <span className="truncate font-mono">{localPath}</span>
          </div>
        </section>
      </div>

      {/* Inline Compact Notice Strip (Result or Error) */}
      {notice && (
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-2 text-xs"
          style={{
            backgroundColor: "var(--bg-window)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex items-center gap-2">
            {notice.kind === "ok" ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
            )}
            <span className="truncate">{notice.text}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {notice.runId && (
              <button
                type="button"
                onClick={() => {
                  if (notice.runId) onOpenHistoryRun(notice.runId);
                }}
                className="font-medium hover:underline"
                style={{ color: "var(--accent-text)" }}
              >
                {t.dockViewReport}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setNotice(null);
              }}
              style={{ color: "var(--text-muted)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Anchored Compact Backup Options Popover */}
      {optionsOpen && (
        <div
          className="absolute right-4 bottom-14 z-30 w-88 rounded-xl border p-4 shadow-xl"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-strong)",
          }}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-semibold">{t.optTitle}</span>
            <button
              type="button"
              onClick={() => {
                setOptionsOpen(false);
              }}
              style={{ color: "var(--text-muted)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <div className="mb-1 text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>
                {t.optScopeLabel}
              </div>
              <select
                value={scopeChoice}
                onChange={(e) => {
                  setScopeChoice(e.target.value as BackupScopeChoice);
                }}
                className="w-full rounded-md border px-2 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: "var(--bg-window)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <option value="storage">{t.optScopeStorage}</option>
                <option value="root">{t.optScopeRoot}</option>
                <option value="selected" disabled={phoneChecked.length === 0}>
                  {t.optScopeSelected} ({phoneChecked.length})
                </option>
              </select>
            </div>

            <div>
              <div className="mb-1 text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>
                {t.optDiffLabel}
              </div>
              <select
                value={diffChoice}
                onChange={(e) => {
                  setDiffChoice(e.target.value as DiffChoice);
                }}
                className="w-full rounded-md border px-2 py-1.5 text-xs outline-none"
                style={{
                  backgroundColor: "var(--bg-window)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <option value="fast">{t.optDiffFast}</option>
                <option value="size_only">{t.optDiffSizeOnly}</option>
                <option value="checksum">{t.optDiffChecksum}</option>
              </select>
            </div>

            {modeChoice === "mirror" && (
              <div
                className="space-y-1.5 border-t pt-2.5"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <div className="text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>
                  {t.optMirrorPolicyLabel}
                </div>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="mirrorPol"
                    checked={mirrorPolicy === "quarantine"}
                    onChange={() => {
                      setMirrorPolicy("quarantine");
                      setDeleteConfirmed(false);
                    }}
                    className="accent-[var(--accent)]"
                  />
                  <span>{t.optMirrorQuarantine}</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="mirrorPol"
                    checked={mirrorPolicy === "permanent_delete"}
                    onChange={() => {
                      setMirrorPolicy("permanent_delete");
                    }}
                    className="accent-red-500"
                  />
                  <span className="text-red-500">{t.optMirrorDelete}</span>
                </label>
                {mirrorPolicy === "permanent_delete" && (
                  <label className="flex items-center gap-2 pl-5 text-[11px] text-red-500">
                    <input
                      type="checkbox"
                      checked={deleteConfirmed}
                      onChange={(e) => {
                        setDeleteConfirmed(e.target.checked);
                      }}
                      className="accent-red-500"
                    />
                    <span>{t.optMirrorDeleteConfirm}</span>
                  </label>
                )}
              </div>
            )}

            <div
              className="space-y-1.5 border-t pt-2.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={verifyAfter}
                  onChange={(e) => {
                    setVerifyAfter(e.target.checked);
                  }}
                  className="accent-[var(--accent)]"
                />
                <span>{t.optVerifyAfter}</span>
              </label>
              {verifyAfter && (
                <label className="flex items-center gap-2 pl-5">
                  <input
                    type="checkbox"
                    checked={verifyChecksum}
                    onChange={(e) => {
                      setVerifyChecksum(e.target.checked);
                    }}
                    className="accent-[var(--accent)]"
                  />
                  <span>{t.optVerifyChecksum}</span>
                </label>
              )}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={exportApps}
                  onChange={(e) => {
                    setExportApps(e.target.checked);
                  }}
                  className="accent-[var(--accent)]"
                />
                <span>{t.optExportApps}</span>
              </label>
              <label className="flex items-center gap-2 pl-5">
                <input
                  type="checkbox"
                  checked={exportApks}
                  onChange={(e) => {
                    setExportApks(e.target.checked);
                    if (e.target.checked) setExportApps(true);
                  }}
                  className="accent-[var(--accent)]"
                />
                <span>{t.optExportApks}</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Unified Bottom Action Dock: Two-Way Transfer + Integrated One-Way Verifiable Backup */}
      <footer
        className="flex h-12 shrink-0 items-center justify-between gap-3 border-t px-4"
        style={{
          backgroundColor: "var(--bg-window)",
          borderColor: "var(--border-hairline)",
        }}
      >
        {/* Two-Way Direct File Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!onlineSerial || !localPath || phoneChecked.length === 0 || busyMode !== "idle"}
            onClick={handleCopyPhoneToMac}
            className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <span>{t.dockCopyToMac}</span>
            {phoneChecked.length > 0 && (
              <span className="tabular-nums">({phoneChecked.length})</span>
            )}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={
              !onlineSerial ||
              localChecked.length === 0 ||
              !phoneWritable ||
              busyMode !== "idle"
            }
            onClick={handleUploadMacToPhone}
            title={!phoneWritable ? t.dockUploadReadOnlyHint : t.dockUploadToPhone}
            className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t.dockUploadToPhone}</span>
            {localChecked.length > 0 && (
              <span className="tabular-nums">({localChecked.length})</span>
            )}
          </button>
        </div>

        {/* One-Way Verifiable Backup Action */}
        {busyMode === "backup" ? (
          <div className="flex min-w-0 flex-1 items-center justify-end gap-3">
            <div className="flex min-w-0 max-w-md flex-1 flex-col gap-1">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate">{latestStage?.message ?? t.dockBackingUp}</span>
                {latestProgress && (
                  <span className="shrink-0 tabular-nums" style={{ color: "var(--text-muted)" }}>
                    {latestProgress.completed_files}/{latestProgress.total_files} ·{" "}
                    {formatBytes(latestProgress.completed_bytes)}
                  </span>
                )}
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                <div
                  className="h-full transition-all"
                  style={{
                    width:
                      latestProgress && latestProgress.total_bytes > 0
                        ? `${Math.min(100, Math.round((latestProgress.completed_bytes / latestProgress.total_bytes) * 100))}%`
                        : "35%",
                    backgroundColor: "var(--accent)",
                  }}
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => api.cancelActiveOperation()}
              className="flex items-center gap-1 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
            >
              <Square className="h-3 w-3" />
              {t.dockCancel}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {/* Compact Mode Segmented Control */}
            <div
              className="flex items-center rounded-md p-0.5 text-xs"
              style={{ backgroundColor: "var(--bg-subtle)" }}
            >
              {(
                [
                  { id: "snapshot" as const, label: t.dockModeSnapshot },
                  { id: "append" as const, label: t.dockModeAppend },
                  { id: "mirror" as const, label: t.dockModeMirror },
                ]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setModeChoice(m.id);
                  }}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                    modeChoice === m.id
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setOptionsOpen((v) => !v);
              }}
              className={`flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                optionsOpen
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                  : "border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{t.dockOptions}</span>
            </button>

            <button
              type="button"
              disabled={!canStartBackup}
              onClick={handleStartBackup}
              className="flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <span>{busyMode === "transfer" ? t.dockTransferring : t.dockBackupBtn}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </footer>
    </div>
  );
}
