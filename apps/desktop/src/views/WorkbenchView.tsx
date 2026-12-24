import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Cpu,
  Eye,
  File as FileIcon,
  Folder,
  FolderLock,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Laptop,
  Link2,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";

import { ActionDialog, type ActionDialogConfig } from "../components/ActionDialog";
import { ColumnResizeHandle } from "../components/ColumnResizeHandle";
import { DirectoryBadgeTip } from "../components/DirectoryBadgeTip";
import type { ActivitySession, LiveTelemetry } from "../components/TransferActivityBar";
import type { TranslationKeys } from "../i18n/translations";
import { getAndroidDirectoryTip, isVirtualKernelPath } from "../lib/androidDirGuide";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatUnixSecs } from "../lib/format";
import { isUserStorageContentPath } from "../lib/skipClassification";
import { useResizableColumns } from "../lib/useResizableColumns";
import type {
  BackupMode,
  BackupRequest,
  DeviceInfo,
  DevicePackageHint,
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
} from "../types/keepdroid";

interface WorkbenchViewProps {
  selectedDevice: DeviceInfo | null;
  devicePackages?: ReadonlyMap<string, DevicePackageHint>;
  locale: Locale;
  defaultIncremental: IncrementalCompareMode;
  defaultVerify: VerifyLevel;
  telemetry: LiveTelemetry;
  activity: ActivitySession | null;
  onSetActivity: (next: ActivitySession | null) => void;
  onClearTelemetry: () => void;
  onBackupFinished: (record: RunRecord) => void;
  onOpenHistoryRun: (runId: string) => void;
  t: TranslationKeys;
}

const SPLIT_PANE_STORAGE_KEY = "keepdroid.splitPanePercent";

function readSavedSplitPercent(): number {
  try {
    const raw = window.localStorage.getItem(SPLIT_PANE_STORAGE_KEY);
    if (!raw) return 50;
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed) && parsed >= 28 && parsed <= 72) {
      return parsed;
    }
  } catch {
    // Ignore storage failures.
  }
  return 50;
}

type BackupModeChoice = "snapshot" | "append" | "mirror";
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
  devicePackages,
  locale,
  defaultIncremental,
  defaultVerify,
  telemetry,
  activity,
  onSetActivity,
  onClearTelemetry,
  onBackupFinished,
  onOpenHistoryRun,
  t,
}: WorkbenchViewProps) {
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const splitDragRef = useRef<{ startX: number; startPct: number; latestPct: number } | null>(null);
  const [leftPanePercent, setLeftPanePercent] = useState<number>(readSavedSplitPercent);
  const [splitting, setSplitting] = useState(false);

  const phoneCols = useResizableColumns("keepdroid.cols.phone", {
    sizeWidth: 88,
    modifiedWidth: 150,
  });
  const localCols = useResizableColumns("keepdroid.cols.local", {
    sizeWidth: 96,
    modifiedWidth: 158,
  });

  const handleSplitPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      splitDragRef.current = {
        startX: e.clientX,
        startPct: leftPanePercent,
        latestPct: leftPanePercent,
      };
      setSplitting(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [leftPanePercent],
  );

  const handleSplitPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = splitDragRef.current;
    const container = splitContainerRef.current;
    if (!drag || !container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    const deltaPct = ((e.clientX - drag.startX) / rect.width) * 100;
    const nextPct = Math.round(Math.max(28, Math.min(72, drag.startPct + deltaPct)) * 10) / 10;
    drag.latestPct = nextPct;
    setLeftPanePercent(nextPct);
  }, []);

  const finishSplitDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = splitDragRef.current;
    if (!drag) return;
    splitDragRef.current = null;
    setSplitting(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    try {
      window.localStorage.setItem(SPLIT_PANE_STORAGE_KEY, String(drag.latestPct));
    } catch {
      // Ignore storage failures.
    }
  }, []);
  const [phonePath, setPhonePath] = useState("/storage/emulated/0");
  const [phoneRoots, setPhoneRoots] = useState<QuickStorageRoot[]>([]);
  const [phoneEntries, setPhoneEntries] = useState<RemoteDirEntry[]>([]);
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneChecked, setPhoneChecked] = useState<string[]>([]);
  const [phoneSearch, setPhoneSearch] = useState("");
  const [phoneSearchActive, setPhoneSearchActive] = useState(false);

  const [scanReport, setScanReport] = useState<ScanReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanDrawerOpen, setScanDrawerOpen] = useState(false);

  const [previewEntry, setPreviewEntry] = useState<RemoteDirEntry | null>(null);
  const [previewData, setPreviewData] = useState<FilePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const [localQuick, setLocalQuick] = useState<LocalQuickPaths | null>(null);
  const [localPath, setLocalPath] = useState("");
  const [localEntries, setLocalEntries] = useState<LocalDirEntry[]>([]);
  const [localSpace, setLocalSpace] = useState<{
    available: number | null;
    total: number | null;
  }>({ available: null, total: null });
  const [localLoading, setLocalLoading] = useState(false);
  const [localChecked, setLocalChecked] = useState<string[]>([]);
  const [dialog, setDialog] = useState<ActionDialogConfig | null>(null);

  const [modeChoice, setModeChoice] = useState<BackupModeChoice>("snapshot");
  const [optionsOpen, setOptionsOpen] = useState(false);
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

  const [busyMode, setBusyMode] = useState<"idle" | "transfer" | "backup">("idle");
  const busyGuardRef = useRef(false);
  const [notice, setNotice] = useState<{
    kind: "ok" | "error";
    text: string;
    runId?: string;
  } | null>(null);

  const onlineSerial =
    selectedDevice && selectedDevice.state === "online" ? selectedDevice.serial : null;

  const loadLocalDir = useCallback(
    async (dir: string, options?: { silent?: boolean }): Promise<boolean> => {
      if (!dir) return false;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setLocalLoading(true);
      }
      try {
        const snap = await api.localListDir(dir);
        setLocalEntries(snap.entries);
        setLocalSpace({
          available: snap.available_bytes,
          total: snap.total_bytes,
        });
        setLocalPath(dir);
        if (silent) {
          const valid = new Set(snap.entries.map((e) => e.path));
          setLocalChecked((prev) => prev.filter((p) => valid.has(p)));
        } else {
          setLocalChecked([]);
        }
        return true;
      } catch (err) {
        if (!silent) {
          setNotice({ kind: "error", text: errorMessage(err) });
        }
        return false;
      } finally {
        if (!silent) {
          setLocalLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    api
      .localQuickPaths()
      .then(async (qp) => {
        setLocalQuick(qp);
        const ok = await loadLocalDir(qp.default_dir);
        if (!ok && qp.home && qp.home !== qp.default_dir) {
          await loadLocalDir(qp.home);
        }
      })
      .catch(() => {
        // Ignore outside Tauri runtime.
      });
  }, [loadLocalDir]);

  const loadPhoneDir = useCallback(
    async (dir: string, options?: { silent?: boolean }): Promise<void> => {
      if (!onlineSerial) return;
      const silent = Boolean(options?.silent);
      if (!silent) {
        setPhoneLoading(true);
        setPhoneSearchActive(false);
        setNotice(null);
      }
      try {
        const list = await api.filesListDir(onlineSerial, dir);
        setPhoneEntries(list);
        setPhonePath(dir);
        if (silent) {
          const valid = new Set(list.map((e) => e.path));
          setPhoneChecked((prev) => prev.filter((p) => valid.has(p)));
        } else {
          setPhoneChecked([]);
        }
      } catch (err) {
        if (!silent) {
          setNotice({ kind: "error", text: errorMessage(err) });
        }
      } finally {
        if (!silent) {
          setPhoneLoading(false);
        }
      }
    },
    [onlineSerial],
  );

  // Silent auto-refresh of the destination pane while backup/download/upload is running,
  // plus automatic right-pane refresh whenever the app regains window focus.
  useEffect(() => {
    if (!localPath) return;
    const onFocus = (): void => {
      void loadLocalDir(localPath, { silent: true });
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [localPath, loadLocalDir]);

  useEffect(() => {
    if (activity?.status !== "running") return;
    if (activity.kind === "download" || activity.kind === "backup") {
      if (!localPath) return;
      const id = window.setInterval(() => {
        void loadLocalDir(localPath, { silent: true });
      }, 2000);
      return () => {
        window.clearInterval(id);
      };
    }
    return undefined;
  }, [activity?.status, activity?.kind, localPath, loadLocalDir]);

  useEffect(() => {
    if (telemetry.completedQueueTicks === 0 || activity?.status !== "running") return;
    if (activity.kind === "download" || activity.kind === "backup") {
      if (localPath) {
        void loadLocalDir(localPath, { silent: true });
      }
    } else if (onlineSerial) {
      void loadPhoneDir(phonePath, { silent: true });
    }
  }, [
    telemetry.completedQueueTicks,
    activity?.status,
    activity?.kind,
    localPath,
    phonePath,
    onlineSerial,
    loadLocalDir,
    loadPhoneDir,
  ]);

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
    if (!onlineSerial || busyGuardRef.current) return;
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
    if (!onlineSerial || !localPath || phoneChecked.length === 0 || busyGuardRef.current) return;
    const selected = phoneEntries.filter((e) => phoneChecked.includes(e.path));
    if (selected.length === 0) return;

    busyGuardRef.current = true;
    setBusyMode("transfer");
    setNotice(null);
    onClearTelemetry();
    const startedAtMs = Date.now();
    onSetActivity({
      kind: "download",
      title: `${t.actTitleDownload} (${selected.length} ${t.dockItemsCount})`,
      targetPath: localPath,
      status: "running",
      startedAtMs,
      finishedAtMs: null,
      summaryText: null,
      errorText: null,
      runId: null,
    });

    try {
      const summary = await api.filesDownloadBatch(
        onlineSerial,
        selected.map((item) => ({
          remote_path: item.path,
          name: item.name,
          is_dir: item.kind === "directory",
          size_bytes: item.size_bytes,
        })),
        localPath,
        locale,
      );
      setPhoneChecked([]);
      await loadLocalDir(localPath);
      onSetActivity({
        kind: "download",
        title: `${t.actTitleDownload} (${selected.length} ${t.dockItemsCount})`,
        targetPath: localPath,
        status: "succeeded",
        startedAtMs,
        finishedAtMs: Date.now(),
        summaryText: `${t.actStatusDone} · ${summary.completed_files} ${t.actFilesUnit} (${formatBytes(summary.bytes_transferred)})`,
        errorText: null,
        runId: null,
      });
    } catch (err) {
      const msg = errorMessage(err);
      const isCancelled = msg.toLowerCase().includes("cancel");
      await loadLocalDir(localPath);
      onSetActivity({
        kind: "download",
        title: `${t.actTitleDownload} (${selected.length} ${t.dockItemsCount})`,
        targetPath: localPath,
        status: isCancelled ? "cancelled" : "failed",
        startedAtMs,
        finishedAtMs: Date.now(),
        summaryText: null,
        errorText: isCancelled ? t.actStatusCancelled : msg,
        runId: null,
      });
    } finally {
      busyGuardRef.current = false;
      setBusyMode("idle");
    }
  };

  const handleUploadMacToPhone = async (): Promise<void> => {
    if (
      !onlineSerial ||
      localChecked.length === 0 ||
      !isPhonePathWritable(phonePath) ||
      busyGuardRef.current
    ) {
      return;
    }
    const selected = localEntries.filter((e) => localChecked.includes(e.path));
    if (selected.length === 0) return;

    busyGuardRef.current = true;
    setBusyMode("transfer");
    setNotice(null);
    onClearTelemetry();
    const startedAtMs = Date.now();
    onSetActivity({
      kind: "upload",
      title: `${t.actTitleUpload} (${selected.length} ${t.dockItemsCount})`,
      targetPath: phonePath,
      status: "running",
      startedAtMs,
      finishedAtMs: null,
      summaryText: null,
      errorText: null,
      runId: null,
    });

    try {
      const summary = await api.filesUploadBatch(
        onlineSerial,
        selected.map((item) => item.path),
        phonePath,
        locale,
      );
      setLocalChecked([]);
      await loadPhoneDir(phonePath);
      onSetActivity({
        kind: "upload",
        title: `${t.actTitleUpload} (${selected.length} ${t.dockItemsCount})`,
        targetPath: phonePath,
        status: "succeeded",
        startedAtMs,
        finishedAtMs: Date.now(),
        summaryText: `${t.actStatusDone} · ${summary.completed_files} ${t.actFilesUnit} (${formatBytes(summary.bytes_transferred)})`,
        errorText: null,
        runId: null,
      });
    } catch (err) {
      const msg = errorMessage(err);
      const isCancelled = msg.toLowerCase().includes("cancel");
      await loadPhoneDir(phonePath);
      onSetActivity({
        kind: "upload",
        title: `${t.actTitleUpload} (${selected.length} ${t.dockItemsCount})`,
        targetPath: phonePath,
        status: isCancelled ? "cancelled" : "failed",
        startedAtMs,
        finishedAtMs: Date.now(),
        summaryText: null,
        errorText: isCancelled ? t.actStatusCancelled : msg,
        runId: null,
      });
    } finally {
      busyGuardRef.current = false;
      setBusyMode("idle");
    }
  };

  const isRootBrowseMode = !phonePath.startsWith("/storage");

  const handleStartBackup = async (): Promise<void> => {
    if (!onlineSerial || !localPath || busyGuardRef.current) return;
    busyGuardRef.current = true;
    setOptionsOpen(false);
    setBusyMode("backup");
    setNotice(null);
    onClearTelemetry();
    const startedAtMs = Date.now();
    const modeLabel =
      modeChoice === "snapshot"
        ? t.dockModeSnapshot
        : modeChoice === "append"
          ? t.dockModeAppend
          : t.dockModeMirror;

    onSetActivity({
      kind: "backup",
      title: `${t.actTitleBackup} · ${modeLabel}`,
      targetPath: localPath,
      status: "running",
      startedAtMs,
      finishedAtMs: null,
      summaryText: null,
      errorText: null,
      runId: null,
    });

    // Single source of truth: checked items on the left pane win immediately; otherwise back up
    // the active root view (`/storage` user storage or `/` full-root best-effort).
    const scope: ScanScope =
      phoneChecked.length > 0
        ? { kind: "custom_paths", paths: phoneChecked }
        : isRootBrowseMode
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
      const liveChangesCount = record.verification?.changed_during_backup?.length ?? 0;
      const verSummary = record.verification
        ? liveChangesCount > 0
          ? `${record.verification.matched_files} ${t.historyMatched} · ${liveChangesCount} ${t.historyLiveCompactSuffix}`
          : `${record.verification.matched_files}/${record.verification.remote_files} ${t.historyMatched}`
        : `${record.backup?.files_copied ?? 0} ${t.historyCopied}`;
      const finalStatus =
        record.status === "cancelled"
          ? "cancelled"
          : record.status === "failed"
            ? "failed"
            : record.status === "completed_with_warnings"
              ? "warnings"
              : "succeeded";
      onSetActivity({
        kind: "backup",
        title: `${t.actTitleBackup} · ${modeLabel}`,
        targetPath: record.destination,
        status: finalStatus,
        startedAtMs,
        finishedAtMs: Date.now(),
        summaryText: `${verSummary} · ${record.run_id}`,
        errorText: record.error_message,
        runId: record.run_id,
      });
    } catch (err) {
      const msg = errorMessage(err);
      const isCancelled = msg.toLowerCase().includes("cancel");
      await loadLocalDir(localPath);
      onSetActivity({
        kind: "backup",
        title: `${t.actTitleBackup} · ${modeLabel}`,
        targetPath: localPath,
        status: isCancelled ? "cancelled" : "failed",
        startedAtMs,
        finishedAtMs: Date.now(),
        summaryText: null,
        errorText: isCancelled ? t.actStatusCancelled : msg,
        runId: null,
      });
    } finally {
      busyGuardRef.current = false;
      setBusyMode("idle");
    }
  };

  const handlePhoneMkdir = (): void => {
    if (!onlineSerial) return;
    const serial = onlineSerial;
    const parent = phonePath;
    setDialog({
      kind: "input",
      title: t.actNewFolder,
      subtitle: parent,
      placeholder: t.dialogNewFolderPlaceholder,
      initialValue: "",
      confirmLabel: t.dialogCreate,
      cancelLabel: t.dialogCancel,
      invalidNameMessage: t.dialogInvalidName,
      onConfirm: async (name) => {
        await api.filesMkdir(serial, joinPosix(parent, name));
        await loadPhoneDir(parent);
      },
    });
  };

  const handlePhoneRename = (entry: RemoteDirEntry): void => {
    if (!onlineSerial) return;
    const serial = onlineSerial;
    const parent = phonePath;
    setDialog({
      kind: "input",
      title: t.actRename,
      subtitle: entry.path,
      placeholder: entry.name,
      initialValue: entry.name,
      confirmLabel: t.dialogRename,
      cancelLabel: t.dialogCancel,
      invalidNameMessage: t.dialogInvalidName,
      onConfirm: async (next) => {
        if (next === entry.name) return;
        const target = joinPosix(parentPosixPath(entry.path), next);
        await api.filesRename(serial, entry.path, target);
        await loadPhoneDir(parent);
      },
    });
  };

  const handlePhoneDelete = (entry: RemoteDirEntry): void => {
    if (!onlineSerial) return;
    const serial = onlineSerial;
    const parent = phonePath;
    setDialog({
      kind: "confirm",
      title: t.dialogDeleteTitle,
      message: t.confirmDeletePhone,
      detailPath: entry.path,
      confirmLabel: t.dialogDelete,
      cancelLabel: t.dialogCancel,
      danger: true,
      onConfirm: async () => {
        await api.filesDelete(serial, entry.path);
        if (previewEntry?.path === entry.path) {
          setPreviewEntry(null);
          setPreviewData(null);
        }
        await loadPhoneDir(parent);
      },
    });
  };

  const handleLocalMkdir = (): void => {
    if (!localPath) return;
    const parent = localPath;
    setDialog({
      kind: "input",
      title: t.actNewFolder,
      subtitle: parent,
      placeholder: t.dialogNewFolderPlaceholder,
      initialValue: "",
      confirmLabel: t.dialogCreate,
      cancelLabel: t.dialogCancel,
      invalidNameMessage: t.dialogInvalidName,
      onConfirm: async (name) => {
        await api.localMkdir(joinPosix(parent, name));
        await loadLocalDir(parent);
      },
    });
  };

  const handleLocalRename = (entry: LocalDirEntry): void => {
    const parent = localPath;
    setDialog({
      kind: "input",
      title: t.actRename,
      subtitle: entry.path,
      placeholder: entry.name,
      initialValue: entry.name,
      confirmLabel: t.dialogRename,
      cancelLabel: t.dialogCancel,
      invalidNameMessage: t.dialogInvalidName,
      onConfirm: async (next) => {
        if (next === entry.name) return;
        const target = joinPosix(parentPosixPath(entry.path), next);
        await api.localRename(entry.path, target);
        await loadLocalDir(parent);
      },
    });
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

  const folderScanLookup = new Map((scanReport?.folders ?? []).map((f) => [f.path, f]));

  const phoneWritable = isPhonePathWritable(phonePath);
  const phoneCrumbs =
    phonePath === "/"
      ? ["/"]
      : ["/", ...phonePath.split("/").filter((s) => s.length > 0)];
  const localCrumbs =
    localPath === "/" || localPath.length === 0
      ? ["/"]
      : ["/", ...localPath.split("/").filter((s) => s.length > 0)];

  const canStartBackup =
    Boolean(onlineSerial) &&
    Boolean(localPath) &&
    busyMode === "idle" &&
    !(modeChoice === "mirror" && mirrorPolicy === "permanent_delete" && !deleteConfirmed);

  const backupButtonLabel =
    busyMode === "backup"
      ? t.dockBackingUp
      : busyMode === "transfer"
        ? t.dockTransferring
        : phoneChecked.length > 0
          ? `${t.dockBackupSelectedPrefix} ${phoneChecked.length} ${t.dockItemsCount}`
          : isRootBrowseMode
            ? t.dockBackupFullRoot
            : t.dockBackupAllStorage;

  const selectablePhoneEntries = phoneEntries.filter(
    (entry) => entry.accessible !== false && !isVirtualKernelPath(entry.path),
  );

  const summaryScopeText =
    phoneChecked.length > 0
      ? `${t.summaryScopeSelectedPrefix} ${phoneChecked.length} ${t.dockItemsCount}`
      : isRootBrowseMode
        ? t.summaryScopeFullRoot
        : t.summaryScopeAllStorage;

  const summaryModeText =
    modeChoice === "snapshot"
      ? t.summaryModeSnapshot
      : modeChoice === "append"
        ? t.summaryModeAppend
        : mirrorPolicy === "permanent_delete"
          ? t.summaryModeMirrorDelete
          : t.summaryModeMirrorQuarantine;

  const targetDisplayPath = localPath || "/";

  const primaryUserRoot =
    phoneRoots.find((r) => r.kind === "primary_emulated")?.path ?? "/storage/emulated/0";
  const phoneQuickShortcuts = [
    { label: t.phoneQuickPhotos, path: `${primaryUserRoot}/DCIM` },
    { label: t.phoneQuickPictures, path: `${primaryUserRoot}/Pictures` },
    { label: t.phoneQuickDownloads, path: `${primaryUserRoot}/Download` },
    { label: t.phoneQuickDocs, path: `${primaryUserRoot}/Documents` },
    { label: t.phoneQuickAppData, path: `${primaryUserRoot}/Android/data` },
  ];

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {/* Dual-Pane Full-Bleed Split View: Left Android Phone | Right Mac Computer */}
      <div ref={splitContainerRef} className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT PANE: ANDROID PHONE */}
        <section
          className="flex min-w-0 shrink-0 flex-col"
          style={{
            width: `${leftPanePercent}%`,
            backgroundColor: "var(--bg-surface)",
          }}
        >
          {/* Phone Pane Header */}
          <div
            className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3.5"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2 overflow-x-auto [&::-webkit-scrollbar]:hidden">
              <Smartphone className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <span className="shrink-0 text-sm font-semibold">{t.panePhone}</span>

              <div
                className="flex shrink-0 items-center rounded-md p-0.5 text-[13px]"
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
                  const active = phonePath === root.path;
                  return (
                    <button
                      key={root.path}
                      type="button"
                      disabled={!onlineSerial}
                      onClick={() => loadPhoneDir(root.path)}
                      className={`whitespace-nowrap rounded px-2 py-0.5 font-medium ${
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
                  className={`whitespace-nowrap rounded px-2 py-0.5 font-medium ${
                    !phonePath.startsWith("/storage")
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {t.phoneRootFull}
                </button>
              </div>

              <div className="h-3.5 w-px shrink-0" style={{ backgroundColor: "var(--border-hairline)" }} />

              <div className="flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[13px]">
                {phoneQuickShortcuts.map((shortcut) => {
                  const active =
                    phonePath === shortcut.path || phonePath.startsWith(`${shortcut.path}/`);
                  return (
                    <button
                      key={shortcut.path}
                      type="button"
                      disabled={!onlineSerial}
                      onClick={() => loadPhoneDir(shortcut.path)}
                      className={`rounded px-2 py-0.5 disabled:opacity-40 ${
                        active
                          ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                      title={shortcut.path}
                    >
                      {shortcut.label}
                    </button>
                  );
                })}
              </div>

              {onlineSerial && !phoneWritable && (
                <span
                  className="shrink-0 truncate rounded px-2 py-0.5 text-xs"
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
                disabled={!onlineSerial || scanning || busyMode !== "idle"}
                onClick={handleScanSizes}
                className="rounded p-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-40"
                style={{ color: scanning ? "var(--accent-text)" : "var(--text-secondary)" }}
                title={scanning ? t.phoneScanning : t.phoneScanSizes}
              >
                <HardDrive className={`h-4 w-4 ${scanning ? "animate-pulse" : ""}`} />
              </button>
              <button
                type="button"
                disabled={!onlineSerial || !phoneWritable}
                onClick={handlePhoneMkdir}
                className="rounded p-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actNewFolder}
              >
                <FolderPlus className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={!onlineSerial}
                onClick={() => loadPhoneDir(phonePath)}
                className="rounded p-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actRefresh}
              >
                <RefreshCw className={`h-4 w-4 ${phoneLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Phone Breadcrumb & Search Row */}
          <div
            className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-[13px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <button
              type="button"
              disabled={!onlineSerial || phonePath === "/"}
              onClick={() => loadPhoneDir(parentPosixPath(phonePath))}
              className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-30"
              title={t.actUp}
            >
              <ArrowUp className="h-3.5 w-3.5" />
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
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2"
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
                  className="w-44 rounded border py-1 pr-6 pl-7 text-[13px] outline-none focus:border-[var(--accent)]"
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
                    className="absolute top-1/2 right-2 -translate-y-1/2"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Optional Compact Scan Summary Strip */}
          {scanReport && (
            <div
              className="shrink-0 border-b px-3.5 py-2 text-[13px]"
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
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {scanDrawerOpen && (
                <div
                  className="mt-2 max-h-40 space-y-1.5 overflow-y-auto border-t pt-2 text-xs"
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
                      className="font-mono text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      [dedup/guard] {ex.path} ({ex.reason.kind})
                    </div>
                  ))}
                  {scanReport.skipped.slice(0, 12).map((sk) => (
                    <div
                      key={`sk:${sk.path}`}
                      className="font-mono text-xs text-amber-600 dark:text-amber-400"
                    >
                      [skip] {sk.path} ({sk.reason.kind})
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Root Access Color Legend */}
          {isRootBrowseMode && onlineSerial && (
            <div
              className="flex shrink-0 items-center gap-4 border-b px-3.5 py-1 text-xs"
              style={{
                backgroundColor: "var(--bg-window)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-muted)",
              }}
            >
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: "var(--folder-icon)" }}
                />
                {t.phoneLegendReadable}
              </span>
              <span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                {t.phoneLegendLockedExpected}
              </span>
              <span className="flex items-center gap-1.5 text-violet-500 dark:text-violet-300">
                <span className="h-2 w-2 rounded-full bg-violet-400" />
                {t.phoneLegendKernel}
              </span>
            </div>
          )}

          {/* Phone File List */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {!onlineSerial ? (
              <div
                className="flex h-full items-center justify-center px-6 text-center text-sm"
                style={{ color: "var(--text-muted)" }}
              >
                {t.phoneEmptyNoDevice}
              </div>
            ) : phoneEntries.length === 0 && !phoneLoading ? (
              <div
                className="flex h-full items-center justify-center text-sm"
                style={{ color: "var(--text-muted)" }}
              >
                {t.phoneEmptyDir}
              </div>
            ) : (
              <table className="w-full table-fixed border-collapse text-left text-sm">
                <thead
                  className="sticky top-0 z-10 border-b text-[13px]"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-hairline)",
                    color: "var(--text-muted)",
                  }}
                >
                  <tr>
                    <th className="w-8 py-2 pl-3.5">
                      <input
                        type="checkbox"
                        checked={
                          selectablePhoneEntries.length > 0 &&
                          phoneChecked.length === selectablePhoneEntries.length
                        }
                        onChange={(e) => {
                          setPhoneChecked(
                            e.target.checked
                              ? selectablePhoneEntries.map((item) => item.path)
                              : [],
                          );
                        }}
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                    </th>
                    <th className="px-2 py-2 font-medium">{t.colName}</th>
                    <th
                      className="relative whitespace-nowrap px-2 py-2 text-right font-medium"
                      style={{ width: `${phoneCols.widths.sizeWidth}px` }}
                    >
                      <ColumnResizeHandle
                        active={phoneCols.draggingCol === "size"}
                        title={t.colResizeHint}
                        onPointerDown={(e) => {
                          phoneCols.startResize("size", e);
                        }}
                        onPointerMove={phoneCols.moveResize}
                        onPointerUp={phoneCols.endResize}
                        onDoubleClick={() => {
                          phoneCols.resetCol("size");
                        }}
                      />
                      {t.colSize}
                    </th>
                    <th
                      className="relative whitespace-nowrap px-2 py-2 font-medium"
                      style={{ width: `${phoneCols.widths.modifiedWidth}px` }}
                    >
                      <ColumnResizeHandle
                        active={phoneCols.draggingCol === "modified"}
                        title={t.colResizeHint}
                        onPointerDown={(e) => {
                          phoneCols.startResize("modified", e);
                        }}
                        onPointerMove={phoneCols.moveResize}
                        onPointerUp={phoneCols.endResize}
                        onDoubleClick={() => {
                          phoneCols.resetCol("modified");
                        }}
                      />
                      {t.colModified}
                    </th>
                    <th className="w-16 py-2 pr-2" />
                  </tr>
                </thead>
                <tbody>
                  {phoneEntries.map((entry) => {
                    const checked = phoneChecked.includes(entry.path);
                    const folderMeta = folderScanLookup.get(entry.path);
                    const dirTip = getAndroidDirectoryTip(
                      entry.path,
                      entry.name,
                      locale,
                      devicePackages,
                    );
                    const isKernel = isVirtualKernelPath(entry.path);
                    const isLocked = !isKernel && entry.accessible === false;
                    const isExpectedLocked = isLocked && !isUserStorageContentPath(entry.path);
                    const isUnexpectedLocked = isLocked && isUserStorageContentPath(entry.path);
                    const selectable = !isLocked && !isKernel;

                    return (
                      <tr
                        key={entry.path}
                        onClick={() => {
                          if (selectable) {
                            togglePhoneCheck(entry.path);
                          }
                        }}
                        onDoubleClick={() => {
                          if (isLocked) {
                            setNotice({
                              kind: isExpectedLocked ? "ok" : "error",
                              text: `${t.phoneLockedNotice} ${entry.path}`,
                            });
                            return;
                          }
                          if (entry.kind === "directory") {
                            void loadPhoneDir(entry.path);
                          } else if (entry.kind === "file") {
                            void handlePreviewFile(entry);
                          }
                        }}
                        className={`group cursor-default border-b ${
                          checked
                            ? "bg-[var(--accent-soft)]"
                            : isUnexpectedLocked
                              ? "bg-amber-500/[0.06] hover:bg-amber-500/[0.1]"
                              : isExpectedLocked
                                ? "bg-emerald-500/[0.03] hover:bg-emerald-500/[0.07]"
                                : isKernel
                                  ? "bg-violet-500/[0.03] hover:bg-violet-500/[0.07]"
                                  : "hover:bg-[var(--bg-hover)]"
                        }`}
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        <td
                          className="py-2 pl-3.5"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <input
                            type="checkbox"
                            disabled={!selectable}
                            checked={checked}
                            onChange={() => {
                              if (selectable) {
                                togglePhoneCheck(entry.path);
                              }
                            }}
                            title={
                              isUnexpectedLocked
                                ? t.phoneBadgeLockedUnexpected
                                : isExpectedLocked
                                  ? t.phoneBadgeLockedExpected
                                  : isKernel
                                    ? t.phoneBadgeKernel
                                    : undefined
                            }
                            className="h-4 w-4 accent-[var(--accent)] disabled:opacity-25"
                          />
                        </td>
                        <td
                          className="max-w-0 truncate px-2 py-2"
                          title={dirTip?.detail ?? entry.path}
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            {isLocked && entry.kind === "directory" ? (
                              <FolderLock
                                className={`h-4 w-4 shrink-0 ${
                                  isUnexpectedLocked ? "text-amber-500" : "text-emerald-500"
                                }`}
                              />
                            ) : isLocked ? (
                              <Lock
                                className={`h-4 w-4 shrink-0 ${
                                  isUnexpectedLocked ? "text-amber-500" : "text-emerald-500"
                                }`}
                              />
                            ) : isKernel ? (
                              <Cpu className="h-4 w-4 shrink-0 text-violet-400" />
                            ) : entry.kind === "directory" ? (
                              <Folder
                                className="h-4 w-4 shrink-0"
                                style={{ color: "var(--folder-icon)" }}
                              />
                            ) : entry.kind === "symlink" ? (
                              <Link2 className="h-4 w-4 shrink-0 text-indigo-400" />
                            ) : (
                              <FileIcon
                                className="h-4 w-4 shrink-0"
                                style={{ color: "var(--text-muted)" }}
                              />
                            )}
                            <span
                              className={`min-w-0 shrink truncate font-medium ${
                                isUnexpectedLocked
                                  ? "text-amber-600 dark:text-amber-400"
                                  : isExpectedLocked
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : isKernel
                                      ? "text-violet-600 dark:text-violet-300"
                                      : ""
                              }`}
                            >
                              {phoneSearchActive ? entry.path : entry.name}
                            </span>
                            {isExpectedLocked && (
                              <span className="shrink-0 rounded bg-emerald-500/12 px-1.5 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                                {t.phoneBadgeLockedExpected}
                              </span>
                            )}
                            {isUnexpectedLocked && (
                              <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                                {t.phoneBadgeLockedUnexpected}
                              </span>
                            )}
                            {isKernel && (
                              <span className="shrink-0 rounded bg-violet-500/15 px-1.5 py-0.5 text-xs font-medium text-violet-600 dark:text-violet-300">
                                {t.phoneBadgeKernel}
                              </span>
                            )}
                            {dirTip && (
                              <DirectoryBadgeTip
                                remotePath={entry.path}
                                entryName={entry.name}
                                locale={locale}
                                hideBadge={isKernel || isExpectedLocked || isUnexpectedLocked}
                                devicePackages={devicePackages}
                              />
                            )}
                            {!dirTip && entry.symlink_target && (
                              <span
                                className="min-w-0 flex-1 truncate font-mono text-xs"
                                style={{ color: "var(--text-muted)" }}
                              >
                                → {entry.symlink_target}
                              </span>
                            )}
                          </div>
                        </td>
                        <td
                          className="whitespace-nowrap px-2 py-2 text-right text-[13px] tabular-nums"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {entry.kind === "file"
                            ? formatBytes(entry.size_bytes)
                            : folderMeta
                              ? formatBytes(folderMeta.total_bytes)
                              : "—"}
                        </td>
                        <td
                          className="whitespace-nowrap px-2 py-2 text-[13px] tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatUnixSecs(entry.mtime_secs)}
                        </td>
                        <td
                          className="whitespace-nowrap py-1.5 pr-2.5 text-right"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <div className="inline-flex items-center gap-1 opacity-0 group-hover:opacity-100">
                            {entry.kind === "file" && (
                              <button
                                type="button"
                                onClick={() => handlePreviewFile(entry)}
                                className="rounded p-1 hover:bg-[var(--bg-hover)]"
                                title={t.actPreview}
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {phoneWritable && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    handlePhoneRename(entry);
                                  }}
                                  className="rounded p-1 hover:bg-[var(--bg-hover)]"
                                  title={t.actRename}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    handlePhoneDelete(entry);
                                  }}
                                  className="rounded p-1 text-red-500 hover:bg-red-500/10"
                                  title={t.actDelete}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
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
              className="flex max-h-60 shrink-0 flex-col border-t"
              style={{
                backgroundColor: "var(--bg-window)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <div
                className="flex items-center justify-between border-b px-3.5 py-2 text-[13px]"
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
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-3.5 text-[13px]">
                {previewLoading && (
                  <span style={{ color: "var(--text-muted)" }}>Loading...</span>
                )}
                {previewData?.kind === "text" && (
                  <pre className="whitespace-pre-wrap font-mono text-[13px]">
                    {previewData.content}
                  </pre>
                )}
                {previewData?.kind === "data_uri" && previewData.mime.startsWith("image/") && (
                  <img
                    src={previewData.data_uri}
                    alt={previewEntry.name}
                    className="max-h-44 rounded object-contain"
                  />
                )}
                {previewData?.kind === "data_uri" && previewData.mime.startsWith("audio/") && (
                  <audio controls src={previewData.data_uri} className="w-full" />
                )}
                {previewData?.kind === "data_uri" && previewData.mime.startsWith("video/") && (
                  <video controls src={previewData.data_uri} className="max-h-44 w-full" />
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
            className="flex h-8 shrink-0 items-center justify-between border-t px-3.5 text-xs tabular-nums"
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

        {/* Draggable Split-Pane Divider */}
        <div
          role="separator"
          aria-orientation="vertical"
          title={t.splitResizeHint}
          onPointerDown={handleSplitPointerDown}
          onPointerMove={handleSplitPointerMove}
          onPointerUp={finishSplitDrag}
          onPointerCancel={finishSplitDrag}
          onDoubleClick={() => {
            setLeftPanePercent(50);
            try {
              window.localStorage.setItem(SPLIT_PANE_STORAGE_KEY, "50");
            } catch {
              // Ignore storage failures.
            }
          }}
          className="group/split relative flex w-1.5 shrink-0 cursor-col-resize touch-none select-none items-center justify-center"
          style={{ backgroundColor: "var(--bg-window)" }}
        >
          <div
            className={`h-full w-px transition-colors ${
              splitting
                ? "bg-[var(--accent)]"
                : "bg-[var(--border-hairline)] group-hover/split:bg-[var(--accent)]"
            }`}
          />
        </div>

        {/* RIGHT PANE: LOCAL MAC COMPUTER */}
        <section
          className="flex min-w-0 flex-1 flex-col"
          style={{ backgroundColor: "var(--bg-surface)" }}
        >
          {/* Mac Pane Header */}
          <div
            className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3.5"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex min-w-0 items-center gap-2 overflow-x-auto [&::-webkit-scrollbar]:hidden">
              <Laptop className="h-4 w-4 shrink-0" style={{ color: "var(--text-secondary)" }} />
              <span className="shrink-0 text-sm font-semibold">{t.paneComputer}</span>

              <div className="flex items-center gap-1 whitespace-nowrap text-[13px]">
                {localQuick?.desktop && (
                  <button
                    type="button"
                    onClick={() => {
                      void loadLocalDir(localQuick.desktop ?? "");
                    }}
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
                    onClick={() => {
                      void loadLocalDir(localQuick.downloads ?? "");
                    }}
                    className={`rounded px-2 py-0.5 ${
                      localPath === localQuick.downloads
                        ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {t.computerQuickDownloads}
                  </button>
                )}
                {localQuick?.documents && (
                  <button
                    type="button"
                    onClick={() => {
                      void loadLocalDir(localQuick.documents ?? "");
                    }}
                    className={`rounded px-2 py-0.5 ${
                      localPath === localQuick.documents
                        ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {t.computerQuickDocs}
                  </button>
                )}
                {localQuick?.home && (
                  <button
                    type="button"
                    onClick={() => {
                      void loadLocalDir(localQuick.home ?? "");
                    }}
                    className={`rounded px-2 py-0.5 ${
                      localPath === localQuick.home
                        ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {t.computerQuickHome}
                  </button>
                )}
                {localQuick?.volumes.map((vol) => (
                  <button
                    key={vol.path}
                    type="button"
                    onClick={() => {
                      void loadLocalDir(vol.path);
                    }}
                    className={`flex items-center gap-1 rounded px-2 py-0.5 ${
                      localPath === vol.path || localPath.startsWith(`${vol.path}/`)
                        ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    }`}
                    title={vol.path}
                  >
                    <HardDrive className="h-3.5 w-3.5 shrink-0" />
                    <span>{vol.name}</span>
                  </button>
                ))}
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
                className="rounded p-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.computerOpenFinder}
              >
                <FolderOpen className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={!localPath}
                onClick={handleLocalMkdir}
                className="rounded p-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actNewFolder}
              >
                <FolderPlus className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={!localPath}
                onClick={() => loadLocalDir(localPath)}
                className="rounded p-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-35"
                title={t.actRefresh}
              >
                <RefreshCw className={`h-4 w-4 ${localLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Mac Breadcrumb Row */}
          <div
            className="flex h-9 shrink-0 items-center gap-2 border-b px-3 text-[13px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <button
              type="button"
              disabled={!localPath || localPath === "/"}
              onClick={() => loadLocalDir(parentPosixPath(localPath))}
              className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-30"
              title={t.actUp}
            >
              <ArrowUp className="h-3.5 w-3.5" />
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
                className="flex h-full items-center justify-center text-sm"
                style={{ color: "var(--text-muted)" }}
              >
                {t.computerEmptyDir}
              </div>
            ) : (
              <table className="w-full table-fixed border-collapse text-left text-sm">
                <thead
                  className="sticky top-0 z-10 border-b text-[13px]"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-hairline)",
                    color: "var(--text-muted)",
                  }}
                >
                  <tr>
                    <th className="w-8 py-2 pl-3.5">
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
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                    </th>
                    <th className="px-2 py-2 font-medium">{t.colName}</th>
                    <th
                      className="relative whitespace-nowrap px-2 py-2 text-right font-medium"
                      style={{ width: `${localCols.widths.sizeWidth}px` }}
                    >
                      <ColumnResizeHandle
                        active={localCols.draggingCol === "size"}
                        title={t.colResizeHint}
                        onPointerDown={(e) => {
                          localCols.startResize("size", e);
                        }}
                        onPointerMove={localCols.moveResize}
                        onPointerUp={localCols.endResize}
                        onDoubleClick={() => {
                          localCols.resetCol("size");
                        }}
                      />
                      {t.colSize}
                    </th>
                    <th
                      className="relative whitespace-nowrap px-2 py-2 font-medium"
                      style={{ width: `${localCols.widths.modifiedWidth}px` }}
                    >
                      <ColumnResizeHandle
                        active={localCols.draggingCol === "modified"}
                        title={t.colResizeHint}
                        onPointerDown={(e) => {
                          localCols.startResize("modified", e);
                        }}
                        onPointerMove={localCols.moveResize}
                        onPointerUp={localCols.endResize}
                        onDoubleClick={() => {
                          localCols.resetCol("modified");
                        }}
                      />
                      {t.colModified}
                    </th>
                    <th className="w-12 py-2 pr-2" />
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
                          className="py-2 pl-3.5"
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
                            className="h-4 w-4 accent-[var(--accent)]"
                          />
                        </td>
                        <td className="max-w-0 truncate px-2 py-2">
                          <div className="flex items-center gap-2">
                            {entry.is_archive ? (
                              <Archive className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                            ) : entry.is_dir ? (
                              <Folder
                                className="h-4 w-4 shrink-0"
                                style={{ color: "var(--folder-icon)" }}
                              />
                            ) : (
                              <FileIcon
                                className="h-4 w-4 shrink-0"
                                style={{ color: "var(--text-muted)" }}
                              />
                            )}
                            <span className="truncate">{entry.name}</span>
                            {entry.is_archive && (
                              <span
                                className="shrink-0 rounded px-1.5 py-0.5 text-xs"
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
                          className="whitespace-nowrap px-2 py-2 text-right text-[13px] tabular-nums"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {entry.is_dir ? "—" : formatBytes(entry.size_bytes)}
                        </td>
                        <td
                          className="whitespace-nowrap px-2 py-2 text-[13px] tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatUnixSecs(entry.mtime_secs)}
                        </td>
                        <td
                          className="whitespace-nowrap py-1.5 pr-2.5 text-right"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              handleLocalRename(entry);
                            }}
                            className="rounded p-1 opacity-0 hover:bg-[var(--bg-hover)] group-hover:opacity-100"
                            title={t.actRename}
                          >
                            <Pencil className="h-3.5 w-3.5" />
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
            className="flex h-8 shrink-0 items-center justify-between gap-3 border-t px-3.5 text-xs tabular-nums"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-muted)",
            }}
          >
            <span className="shrink-0">
              {localEntries.length} {t.dockItemsCount}
              {localChecked.length > 0 ? ` · ${t.dockItemsSelected} ${localChecked.length}` : ""}
              {localSpace.available !== null && (
                <span
                  title={
                    localSpace.total !== null
                      ? `${formatBytes(localSpace.available)} / ${formatBytes(localSpace.total)}`
                      : undefined
                  }
                >
                  {` · ${t.computerDiskFree} ${formatBytes(localSpace.available)}`}
                </span>
              )}
            </span>
            <span className="truncate font-mono">{localPath}</span>
          </div>
        </section>
      </div>

      {/* Inline Compact Notice Strip */}
      {notice && (
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-2 text-[13px]"
          style={{
            backgroundColor: "var(--bg-window)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex items-center gap-2">
            {notice.kind === "ok" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-500" />
            )}
            <span className="truncate">{notice.text}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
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
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Anchored Compact Backup Options Popover */}
      {optionsOpen && (
        <div
          className="absolute right-4 bottom-16 z-30 w-96 rounded-xl border p-4 shadow-xl"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-strong)",
          }}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-semibold">{t.optTitle}</span>
            <button
              type="button"
              onClick={() => {
                setOptionsOpen(false);
              }}
              style={{ color: "var(--text-muted)" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-3.5 text-[13px]">
            <div className="space-y-1.5">
              <div className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>
                {t.optModeGuideLabel}
              </div>
              <div className="space-y-1 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                <div>
                  <strong>{t.dockModeSnapshot}</strong>：{t.summaryModeSnapshot}
                </div>
                <div>
                  <strong>{t.dockModeAppend}</strong>：{t.summaryModeAppend}
                </div>
                <div>
                  <strong>{t.dockModeMirror}</strong>：{t.summaryModeMirrorQuarantine}
                </div>
              </div>
            </div>

            <div
              className="border-t pt-3"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="mb-1 text-xs font-medium" style={{ color: "var(--text-muted)" }}>
                {t.optDiffLabel}
              </div>
              <select
                value={diffChoice}
                onChange={(e) => {
                  setDiffChoice(e.target.value as DiffChoice);
                }}
                className="w-full rounded-md border px-2.5 py-1.5 text-[13px] outline-none"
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
                className="space-y-2 border-t pt-3"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <div className="text-xs font-medium" style={{ color: "var(--text-muted)" }}>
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
                  <label className="flex items-center gap-2 pl-5 text-xs text-red-500">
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
              className="space-y-2 border-t pt-3"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={verifyAfter}
                  onChange={(e) => {
                    setVerifyAfter(e.target.checked);
                  }}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span>{t.optVerifyAfter}</span>
              </label>
              {verifyAfter && (
                <label className="flex items-center gap-2 pl-6">
                  <input
                    type="checkbox"
                    checked={verifyChecksum}
                    onChange={(e) => {
                      setVerifyChecksum(e.target.checked);
                    }}
                    className="h-4 w-4 accent-[var(--accent)]"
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
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span>{t.optExportApps}</span>
              </label>
              <label className="flex items-center gap-2 pl-6">
                <input
                  type="checkbox"
                  checked={exportApks}
                  onChange={(e) => {
                    setExportApks(e.target.checked);
                    if (e.target.checked) setExportApps(true);
                  }}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span>{t.optExportApks}</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Plain-Language Live Action Summary Strip */}
      {!activity && (
        <div
          className="flex shrink-0 items-center justify-between gap-4 border-t px-4 py-1.5 text-xs"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
            color: "var(--text-secondary)",
          }}
        >
          <div className="truncate">
            <span className="font-medium" style={{ color: "var(--text-primary)" }}>
              {summaryScopeText}
            </span>
            <span className="mx-1.5" style={{ color: "var(--text-muted)" }}>
              →
            </span>
            <span style={{ color: "var(--text-muted)" }}>{t.summaryTargetPrefix} </span>
            <span className="font-mono" style={{ color: "var(--text-primary)" }}>
              {targetDisplayPath}
            </span>
            <span className="mx-1.5" style={{ color: "var(--text-muted)" }}>
              ·
            </span>
            <span>{summaryModeText}</span>
          </div>
        </div>
      )}

      {/* Unified Bottom Action Dock */}
      <footer
        className="flex h-14 shrink-0 items-center justify-between gap-3 border-t px-4"
        style={{
          backgroundColor: "var(--bg-window)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={
              !onlineSerial || !localPath || phoneChecked.length === 0 || busyMode !== "idle"
            }
            onClick={handleCopyPhoneToMac}
            className="flex items-center gap-1.5 rounded-md border px-3.5 py-1.5 text-sm font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <span>{t.dockCopyToMac}</span>
            {phoneChecked.length > 0 && (
              <span className="tabular-nums">({phoneChecked.length})</span>
            )}
            <ArrowRight className="h-4 w-4" />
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
            className="flex items-center gap-1.5 rounded-md border px-3.5 py-1.5 text-sm font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{t.dockUploadToPhone}</span>
            {localChecked.length > 0 && (
              <span className="tabular-nums">({localChecked.length})</span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center rounded-md p-0.5 text-[13px]"
            style={{ backgroundColor: "var(--bg-subtle)" }}
          >
            {(
              [
                {
                  id: "snapshot" as const,
                  label: t.dockModeSnapshot,
                  tip: t.summaryModeSnapshot,
                },
                {
                  id: "append" as const,
                  label: t.dockModeAppend,
                  tip: t.summaryModeAppend,
                },
                {
                  id: "mirror" as const,
                  label: t.dockModeMirror,
                  tip: t.summaryModeMirrorQuarantine,
                },
              ]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={busyMode !== "idle"}
                title={m.tip}
                onClick={() => {
                  setModeChoice(m.id);
                }}
                className={`rounded px-3 py-1 font-medium disabled:opacity-40 ${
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
            disabled={busyMode !== "idle"}
            onClick={() => {
              setOptionsOpen((v) => !v);
            }}
            className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-40 ${
              optionsOpen
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" />
            <span>{t.dockOptions}</span>
          </button>

          <button
            type="button"
            disabled={!canStartBackup}
            onClick={handleStartBackup}
            className="flex items-center gap-1.5 rounded-md px-4 py-1.5 text-sm font-medium hover:opacity-90 disabled:opacity-40"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
          >
            <span>{backupButtonLabel}</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </footer>

      <ActionDialog
        dialog={dialog}
        onClose={() => {
          setDialog(null);
        }}
      />
    </div>
  );
}
