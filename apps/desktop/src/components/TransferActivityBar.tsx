import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  Folder,
  Loader2,
  Maximize2,
  Minimize2,
  Square,
  X,
  XCircle,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { formatBytes } from "../lib/format";
import { isExpectedSystemSkip } from "../lib/skipClassification";
import type { CoreEvent, DevicePackageHint, Locale } from "../types/keepdroid";
import { ActionDialog } from "./ActionDialog";
import { DirectoryBadgeTip } from "./DirectoryBadgeTip";
import { ReadOnlyArchiveBrowser } from "./ReadOnlyArchiveBrowser";
import { SkippedItemsList, type SkippedFilter } from "./SkippedItemsList";

export type ActiveTaskKind = "backup" | "download" | "upload";
export type ActiveTaskStatus = "running" | "succeeded" | "warnings" | "cancelled" | "failed";

export interface QueueItemState {
  item_id: string;
  label: string;
  status: string;
  completed_files: number;
  total_files: number;
  completed_bytes: number;
  total_bytes: number;
  skipped_unchanged_files: number;
  skipped_unchanged_bytes: number;
  error_skips: number;
  current_file: string | null;
}

export interface ProgressSample {
  atMs: number;
  bytes: number;
  files: number;
}

export interface LiveTelemetry {
  latestStage: Extract<CoreEvent, { kind: "stage_changed" }> | null;
  latestScan: Extract<CoreEvent, { kind: "scan_progress" }> | null;
  latestProgress: Extract<CoreEvent, { kind: "transfer_progress" }> | null;
  resolvedDestination: string | null;
  queue: QueueItemState[];
  logs: Extract<CoreEvent, { kind: "stage_changed" | "log" }>[];
  restrictedSkipped: Extract<CoreEvent, { kind: "item_skipped" }>[];
  expectedSkipped: Extract<CoreEvent, { kind: "item_skipped" }>[];
  seenSkippedPaths: Record<string, "restricted" | "expected">;
  expectedSkippedCount: number;
  unexpectedSkippedCount: number;
  lastByteAdvanceAtMs: number;
  completedQueueTicks: number;
  speedSamples: ProgressSample[];
}

const SPEED_WINDOW_MS = 20_000;
const SPEED_SAMPLE_MIN_GAP_MS = 400;
const SMALL_FILE_REGIME_MAX_AVG_BYTES = 2 * 1024 * 1024;

export function createEmptyTelemetry(): LiveTelemetry {
  return {
    latestStage: null,
    latestScan: null,
    latestProgress: null,
    resolvedDestination: null,
    queue: [],
    logs: [],
    restrictedSkipped: [],
    expectedSkipped: [],
    seenSkippedPaths: {},
    expectedSkippedCount: 0,
    unexpectedSkippedCount: 0,
    lastByteAdvanceAtMs: Date.now(),
    completedQueueTicks: 0,
    speedSamples: [],
  };
}

function appendSpeedSample(
  prevSamples: ProgressSample[],
  nowMs: number,
  bytes: number,
  files: number,
): ProgressSample[] {
  const sample: ProgressSample = { atMs: nowMs, bytes, files };
  const last = prevSamples[prevSamples.length - 1];
  let next: ProgressSample[];
  if (!last) {
    next = [sample];
  } else if (nowMs - last.atMs < SPEED_SAMPLE_MIN_GAP_MS) {
    next = [...prevSamples.slice(0, -1), sample];
  } else {
    next = [...prevSamples, sample];
  }
  const cutoff = nowMs - SPEED_WINDOW_MS - 5_000;
  let keepFrom = 0;
  while (keepFrom + 1 < next.length) {
    const candidate = next[keepFrom + 1];
    if (!candidate || candidate.atMs >= cutoff) break;
    keepFrom += 1;
  }
  return keepFrom > 0 ? next.slice(keepFrom) : next;
}

export function reduceTelemetry(prev: LiveTelemetry, ev: CoreEvent): LiveTelemetry {
  const now = Date.now();
  switch (ev.kind) {
    case "stage_changed":
      return {
        ...prev,
        latestStage: ev,
        logs: [...prev.logs.slice(-199), ev],
        lastByteAdvanceAtMs: now,
      };
    case "destination_resolved":
      return {
        ...prev,
        resolvedDestination: ev.destination,
      };
    case "scan_progress":
      return {
        ...prev,
        latestScan: ev,
        lastByteAdvanceAtMs: now,
      };
    case "transfer_progress": {
      const advanced =
        !prev.latestProgress ||
        ev.completed_bytes > prev.latestProgress.completed_bytes ||
        ev.completed_files > prev.latestProgress.completed_files ||
        ev.current_item !== prev.latestProgress.current_item;
      return {
        ...prev,
        latestProgress: ev,
        lastByteAdvanceAtMs: advanced ? now : prev.lastByteAdvanceAtMs,
        speedSamples: appendSpeedSample(
          prev.speedSamples,
          now,
          ev.completed_bytes,
          ev.completed_files,
        ),
      };
    }
    case "queue_item_updated": {
      const nextItem: QueueItemState = {
        item_id: ev.item_id,
        label: ev.label,
        status: ev.status,
        completed_files: ev.completed_files,
        total_files: ev.total_files,
        completed_bytes: ev.completed_bytes,
        total_bytes: ev.total_bytes,
        skipped_unchanged_files: ev.skipped_unchanged_files ?? 0,
        skipped_unchanged_bytes: ev.skipped_unchanged_bytes ?? 0,
        error_skips: ev.error_skips ?? 0,
        current_file: ev.current_file ?? null,
      };
      const idx = prev.queue.findIndex((q) => q.item_id === ev.item_id);
      const prevStatus = idx >= 0 ? prev.queue[idx]?.status : undefined;
      const nextQueue =
        idx >= 0
          ? prev.queue.map((q, i) => (i === idx ? nextItem : q))
          : [...prev.queue, nextItem];
      const justFinished =
        prevStatus !== ev.status &&
        (ev.status === "completed" ||
          ev.status === "completed_with_skips" ||
          ev.status === "skipped_unchanged");
      return {
        ...prev,
        queue: nextQueue,
        lastByteAdvanceAtMs: now,
        completedQueueTicks: justFinished
          ? prev.completedQueueTicks + 1
          : prev.completedQueueTicks,
      };
    }
    case "item_skipped": {
      if (prev.seenSkippedPaths[ev.path]) {
        return prev;
      }
      const expected = isExpectedSystemSkip(ev.path, ev.reason);
      const nextSeen: Record<string, "restricted" | "expected"> = {
        ...prev.seenSkippedPaths,
        [ev.path]: expected ? "expected" : "restricted",
      };
      if (expected) {
        const nextExpected = [...prev.expectedSkipped, ev];
        return {
          ...prev,
          expectedSkipped: nextExpected,
          seenSkippedPaths: nextSeen,
          expectedSkippedCount: nextExpected.length,
        };
      }
      const nextRestricted = [...prev.restrictedSkipped, ev];
      return {
        ...prev,
        restrictedSkipped: nextRestricted,
        seenSkippedPaths: nextSeen,
        unexpectedSkippedCount: nextRestricted.length,
      };
    }
    case "log":
      return {
        ...prev,
        logs: [...prev.logs.slice(-199), ev],
      };
  }
}

export interface ActivitySession {
  kind: ActiveTaskKind;
  title: string;
  targetPath: string;
  status: ActiveTaskStatus;
  startedAtMs: number;
  finishedAtMs: number | null;
  summaryText: string | null;
  errorText: string | null;
  runId: string | null;
}

interface TransferActivityBarProps {
  session: ActivitySession;
  telemetry: LiveTelemetry;
  devicePackages?: ReadonlyMap<string, DevicePackageHint>;
  locale: Locale;
  /** Changing this value (e.g., switching top-level nav tabs) exits fullscreen and minimizes the bar. */
  collapseSignal?: string;
  onCancel: () => void;
  onDismiss: () => void;
  onOpenReport: (runId: string) => void;
  t: TranslationKeys;
}

interface BrowseTarget {
  rootLocalPath: string;
  initialLocalPath: string;
  logicalRootPrefix: string;
  knownEmpty: boolean;
}

interface StepDef {
  id: string;
  label: string;
}

function formatClock(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

interface LiveRateMetrics {
  speedBps: number;
  filesPerSec: number;
  inSmallFileRegime: boolean;
  remainingSecs: number | null;
}

function computeLiveRateAndEta(params: {
  samples: ProgressSample[];
  nowMs: number;
  elapsedSecs: number;
  completedBytes: number;
  totalBytes: number;
  completedFiles: number;
  totalFiles: number;
  isRunning: boolean;
  scanningActive: boolean;
  isVerifying: boolean;
}): LiveRateMetrics {
  const {
    samples,
    nowMs,
    elapsedSecs,
    completedBytes,
    totalBytes,
    completedFiles,
    totalFiles,
    isRunning,
    scanningActive,
    isVerifying,
  } = params;

  const cumulativeBps = completedBytes > 0 ? completedBytes / elapsedSecs : 0;
  if (!isRunning || isVerifying) {
    return {
      speedBps: cumulativeBps,
      filesPerSec: 0,
      inSmallFileRegime: false,
      remainingSecs: null,
    };
  }

  // Anchor the rolling 20-second window at the latest sample on or before `nowMs - 20s`,
  // falling back to the earliest sample during startup.
  const windowTargetMs = nowMs - SPEED_WINDOW_MS;
  let anchor: ProgressSample | null = null;
  for (const s of samples) {
    if (s.atMs <= windowTargetMs) {
      anchor = s;
    } else {
      if (!anchor) anchor = s;
      break;
    }
  }

  const windowSecs = anchor ? (nowMs - anchor.atMs) / 1000 : 0;
  const useRolling = Boolean(anchor && windowSecs >= 2.0);
  const deltaBytes = useRolling && anchor ? Math.max(0, completedBytes - anchor.bytes) : completedBytes;
  const deltaFiles = useRolling && anchor ? Math.max(0, completedFiles - anchor.files) : completedFiles;
  const denomSecs = useRolling ? windowSecs : elapsedSecs;

  const speedBps = denomSecs > 0.2 ? deltaBytes / denomSecs : 0;
  const filesPerSec = denomSecs > 0.2 ? deltaFiles / denomSecs : 0;

  // Only apply per-file bottleneck ETA when the recent window is genuinely dominated by small
  // files; during multi-GB video streams, low files/sec simply reflects large file size.
  const recentAvgFileBytes = deltaFiles > 0 ? deltaBytes / deltaFiles : Number.POSITIVE_INFINITY;
  const inSmallFileRegime = deltaFiles >= 5 && recentAvgFileBytes < SMALL_FILE_REGIME_MAX_AVG_BYTES;

  let remainingSecs: number | null = null;
  if (!scanningActive && (windowSecs >= 3.0 || elapsedSecs >= 3.0)) {
    const remainingBytes = Math.max(0, totalBytes - completedBytes);
    const remainingFiles = Math.max(0, totalFiles - completedFiles);
    if (remainingBytes > 0 || remainingFiles > 0) {
      const byteEta = remainingBytes > 0 && speedBps > 512 ? remainingBytes / speedBps : 0;
      const fileEta =
        inSmallFileRegime && remainingFiles > 0 && filesPerSec > 0.2
          ? remainingFiles / filesPerSec
          : 0;
      const combinedEta = Math.max(byteEta, fileEta);
      if (combinedEta > 0 && Number.isFinite(combinedEta)) {
        remainingSecs = combinedEta;
      }
    }
  }

  return {
    speedBps,
    filesPerSec,
    inSmallFileRegime,
    remainingSecs,
  };
}

const DRAWER_HEIGHT_STORAGE_KEY = "keepdroid.activityDrawerHeight";
const DEFAULT_DRAWER_HEIGHT = 240;
const MIN_DRAWER_HEIGHT = 140;

function readSavedDrawerHeight(): number {
  try {
    const raw = window.localStorage.getItem(DRAWER_HEIGHT_STORAGE_KEY);
    if (!raw) return DEFAULT_DRAWER_HEIGHT;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= MIN_DRAWER_HEIGHT && parsed <= 900) {
      return parsed;
    }
  } catch {
    // Ignore storage failures in restricted webview contexts.
  }
  return DEFAULT_DRAWER_HEIGHT;
}

export function TransferActivityBar({
  session,
  telemetry,
  devicePackages,
  locale,
  collapseSignal,
  onCancel,
  onDismiss,
  onOpenReport,
  t,
}: TransferActivityBarProps) {
  const [expanded, setExpanded] = useState(true);
  const [maximized, setMaximized] = useState(false);
  const [drawerHeight, setDrawerHeight] = useState<number>(readSavedDrawerHeight);
  const [resizing, setResizing] = useState(false);
  const [detailTab, setDetailTab] = useState<"queue" | "logs" | "skipped">("queue");
  const [skippedFilter, setSkippedFilter] = useState<SkippedFilter>("all");
  const [browseTarget, setBrowseTarget] = useState<BrowseTarget | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const activeRowRef = useRef<HTMLLIElement | null>(null);
  const prevCollapseSignalRef = useRef(collapseSignal);
  const dragStateRef = useRef<{ startY: number; startHeight: number; latestHeight: number } | null>(
    null,
  );

  useEffect(() => {
    setCancelling(false);
    setConfirmCancelOpen(false);
    setExpanded(true);
    setMaximized(false);
    setDetailTab("queue");
    setSkippedFilter("all");
    setBrowseTarget(null);
  }, [session.startedAtMs]);

  useEffect(() => {
    if (session.status !== "running") {
      setConfirmCancelOpen(false);
    }
  }, [session.status]);

  useEffect(() => {
    if (collapseSignal === prevCollapseSignalRef.current) return;
    prevCollapseSignalRef.current = collapseSignal;
    setMaximized(false);
    if (collapseSignal !== "workspace") {
      setExpanded(false);
    }
  }, [collapseSignal]);

  useEffect(() => {
    if (!maximized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMaximized(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [maximized]);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (maximized || e.button !== 0) return;
      e.preventDefault();
      if (!expanded) {
        setExpanded(true);
      }
      dragStateRef.current = {
        startY: e.clientY,
        startHeight: drawerHeight,
        latestHeight: drawerHeight,
      };
      setResizing(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [drawerHeight, expanded, maximized],
  );

  const handleResizePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    const maxAllowed = Math.max(280, Math.floor(window.innerHeight * 0.68));
    const nextHeight = Math.round(
      Math.max(MIN_DRAWER_HEIGHT, Math.min(maxAllowed, drag.startHeight + (drag.startY - e.clientY))),
    );
    drag.latestHeight = nextHeight;
    setDrawerHeight(nextHeight);
  }, []);

  const finishResizeDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    dragStateRef.current = null;
    setResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    try {
      window.localStorage.setItem(DRAWER_HEIGHT_STORAGE_KEY, String(drag.latestHeight));
    } catch {
      // Ignore storage failures.
    }
  }, []);

  useEffect(() => {
    if (session.status !== "running") return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => {
      window.clearInterval(id);
    };
  }, [session.status]);

  const {
    latestStage,
    latestScan,
    latestProgress,
    resolvedDestination,
    queue,
    logs,
    restrictedSkipped,
    expectedSkipped,
    expectedSkippedCount,
    unexpectedSkippedCount,
  } = telemetry;

  const effectiveArchiveRoot =
    session.kind === "backup" ? (resolvedDestination ?? session.targetPath) : session.targetPath;

  const canBrowseItem = useCallback(
    (item: QueueItemState): boolean => {
      if (session.kind === "upload") return false;
      if (session.kind === "backup" && session.status === "running" && !resolvedDestination) {
        return false;
      }
      return (
        item.status === "completed" ||
        item.status === "completed_with_skips" ||
        item.status === "skipped_unchanged" ||
        item.status === "transferring"
      );
    },
    [resolvedDestination, session.kind, session.status],
  );

  const openItemReadOnly = useCallback(
    (item: QueueItemState) => {
      if (!canBrowseItem(item)) return;
      const rootClean = effectiveArchiveRoot.replace(/\/+$/, "");
      const isEmpty =
        item.total_files === 0 &&
        item.skipped_unchanged_files === 0 &&
        item.status !== "transferring";

      if (session.kind === "backup") {
        const stripped = item.item_id.endsWith("#files")
          ? item.item_id.slice(0, -6).replace(/^\/+/, "")
          : item.item_id.replace(/^\/+/, "");
        const initialLocalPath = stripped ? `${rootClean}/${stripped}` : rootClean;
        setBrowseTarget({
          rootLocalPath: rootClean,
          initialLocalPath,
          logicalRootPrefix: "",
          knownEmpty: isEmpty,
        });
        return;
      }

      // Direct "Copy to Mac" download into `effectiveArchiveRoot/<label>`.
      const parentRemote = item.item_id.includes("/")
        ? item.item_id.slice(0, item.item_id.lastIndexOf("/")) || "/"
        : "";
      setBrowseTarget({
        rootLocalPath: rootClean,
        initialLocalPath: `${rootClean}/${item.label}`,
        logicalRootPrefix: parentRemote,
        knownEmpty: isEmpty,
      });
    },
    [canBrowseItem, effectiveArchiveRoot, session.kind],
  );
  const skippedTotalCount = expectedSkippedCount + unexpectedSkippedCount;
  const openSkippedView = useCallback((filter: SkippedFilter) => {
    setSkippedFilter(filter);
    setDetailTab("skipped");
    setBrowseTarget(null);
    setExpanded(true);
  }, []);

  const activeQueueId = useMemo(
    () =>
      session.status === "running"
        ? (queue.find((q) => q.status === "transferring")?.item_id ??
          queue.find((q) => q.status === "scanning")?.item_id ??
          null)
        : null,
    [queue, session.status],
  );

  useEffect(() => {
    if (expanded && detailTab === "queue" && activeRowRef.current) {
      activeRowRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [activeQueueId, expanded, detailTab]);

  const scanningActive =
    session.status === "running" &&
    (latestProgress?.scanning_active === true ||
      (latestStage?.stage === "scanning" && !latestProgress));

  const steps: StepDef[] = useMemo(() => {
    if (session.kind === "backup") {
      return [
        { id: "scanning", label: t.actStepScan },
        { id: "transferring", label: t.actStepCopy },
        { id: "verifying", label: t.actStepVerify },
      ];
    }
    if (session.kind === "download") {
      return [{ id: "copying", label: t.actStepCopy }];
    }
    return [{ id: "uploading", label: t.actStepUpload }];
  }, [session.kind, t]);

  const isVerifying = session.status === "running" && latestStage?.stage === "verifying";

  const elapsedSecs = Math.max(
    0.2,
    ((session.finishedAtMs ?? nowMs) - session.startedAtMs) / 1000,
  );

  const completedBytes = latestProgress?.completed_bytes ?? 0;
  const totalBytes = latestProgress?.total_bytes ?? 0;
  const completedFiles = latestProgress?.completed_files ?? 0;
  const totalFiles = latestProgress?.total_files ?? 0;
  const unchangedBytes = latestProgress?.skipped_unchanged_bytes ?? 0;
  const unchangedFiles = latestProgress?.skipped_unchanged_files ?? 0;

  // Merge live 220ms `ScanProgress` counts while scanning so the "discovered" totals tick up
  // smoothly even inside a single large directory (e.g. Android/data or /system).
  const displayTotalBytes = scanningActive
    ? Math.max(totalBytes, Math.max(0, (latestScan?.bytes_discovered ?? 0) - unchangedBytes))
    : totalBytes;
  const displayTotalFiles = scanningActive
    ? Math.max(totalFiles, Math.max(0, (latestScan?.files_discovered ?? 0) - unchangedFiles))
    : totalFiles;

  const scannedQueueCount = queue.filter(
    (q) => q.status !== "pending" && q.status !== "scanning",
  ).length;

  // During concurrent scan-while-transfer, track the real transferred-vs-discovered byte ratio
  // for visual bar movement while keeping the numeric `%` hidden until total size is finalized.
  const streamingPercent =
    displayTotalBytes > 0
      ? Math.min(96, Math.round((completedBytes / displayTotalBytes) * 100))
      : displayTotalFiles > 0
        ? Math.min(96, Math.round((completedFiles / displayTotalFiles) * 100))
        : 0;

  // Never display a backwards-jumping global percentage while background scanning is still adding
  // newly discovered folders; once `scanningActive` is false, lock onto exact byte ratio.
  let globalPercent: number | null = null;
  if (session.status === "succeeded" || session.status === "warnings") {
    globalPercent = 100;
  } else if (!scanningActive) {
    if (totalBytes > 0) {
      globalPercent = Math.min(99, Math.round((completedBytes / totalBytes) * 100));
    } else if (totalFiles > 0) {
      globalPercent = Math.min(99, Math.round((completedFiles / totalFiles) * 100));
    }
  }

  const { speedBps, filesPerSec, inSmallFileRegime, remainingSecs } = computeLiveRateAndEta({
    samples: telemetry.speedSamples,
    nowMs,
    elapsedSecs,
    completedBytes,
    totalBytes,
    completedFiles,
    totalFiles,
    isRunning: session.status === "running",
    scanningActive,
    isVerifying,
  });

  const liveSpeedLabel = (() => {
    const hasBytes = speedBps > 512;
    const showFileRate =
      session.status === "running" &&
      inSmallFileRegime &&
      filesPerSec >= 3 &&
      speedBps < 30 * 1024 * 1024;
    if (hasBytes && showFileRate) {
      return `${formatBytes(Math.round(speedBps))}/s · ${Math.round(filesPerSec)} ${t.actFilesPerSecUnit}`;
    }
    if (hasBytes) {
      return `${formatBytes(Math.round(speedBps))}/s`;
    }
    if (showFileRate) {
      return `${Math.round(filesPerSec)} ${t.actFilesPerSecUnit}`;
    }
    return null;
  })();

  const idleSecs = Math.floor(Math.max(0, nowMs - telemetry.lastByteAdvanceAtMs) / 1000);
  const stallTier: "none" | "busy" | "warning" =
    session.status !== "running" || isVerifying
      ? "none"
      : idleSecs >= 60
        ? "warning"
        : idleSecs >= 15
          ? "busy"
          : "none";

  const doneQueueCount = queue.filter(
    (q) =>
      q.status === "completed" ||
      q.status === "completed_with_skips" ||
      q.status === "skipped_unchanged",
  ).length;

  const stageMessage = latestStage?.message ?? session.title;
  const activeHeadline =
    session.status === "running"
      ? isVerifying
        ? stageMessage
        : scanningActive
          ? `${stageMessage} · ${t.actStillScanning}`
          : stageMessage
      : session.status === "failed"
        ? session.errorText ?? t.actStatusFailed
        : session.status === "cancelled"
          ? t.actStatusCancelled
          : session.summaryText ?? t.actStatusDone;

  const currentItemDisplay =
    session.status === "running"
      ? latestProgress?.current_item && latestProgress.current_item.length > 0
        ? latestProgress.current_item
        : latestScan
          ? `${latestScan.current_path} (${latestScan.files_discovered} ${t.actFilesUnit})`
          : session.targetPath
      : session.targetPath;

  const statusColorClass =
    session.status === "failed"
      ? "text-red-500"
      : session.status === "warnings" || session.status === "cancelled"
        ? "text-amber-500"
        : session.status === "succeeded"
          ? "text-emerald-500"
          : "text-[var(--accent-text)]";

  return (
    <div
      className={
        maximized
          ? "absolute inset-0 z-20 flex flex-col overflow-hidden"
          : "relative shrink-0 border-t"
      }
      style={{
        backgroundColor: "var(--bg-window)",
        borderColor: "var(--border-strong)",
      }}
    >
      {/* Top Drag-Resize Handle (Docked Mode) */}
      {!maximized && (
        <div
          role="separator"
          aria-orientation="horizontal"
          title={t.actResizeHint}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={finishResizeDrag}
          onPointerCancel={finishResizeDrag}
          onDoubleClick={() => {
            setExpanded(true);
            setMaximized(true);
          }}
          className="group flex h-2.5 w-full cursor-row-resize touch-none select-none items-center justify-center"
        >
          <div
            className={`h-1 w-10 rounded-full transition-colors ${
              resizing
                ? "bg-[var(--accent)]"
                : "bg-[var(--border-strong)] group-hover:bg-[var(--accent)]"
            }`}
          />
        </div>
      )}

      {/* Main Live Status Row */}
      <div
        className={`shrink-0 space-y-2.5 px-4 ${maximized ? "pb-3 pt-3.5" : "pb-2.5 pt-0.5"}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Left: Status Icon + Title + Step Pipeline */}
          <div className="flex min-w-0 items-center gap-2.5">
            {session.status === "running" && (
              <Loader2 className={`h-4 w-4 shrink-0 animate-spin ${statusColorClass}`} />
            )}
            {session.status === "succeeded" && (
              <CheckCircle2 className={`h-4 w-4 shrink-0 ${statusColorClass}`} />
            )}
            {(session.status === "warnings" || session.status === "cancelled") && (
              <AlertTriangle className={`h-4 w-4 shrink-0 ${statusColorClass}`} />
            )}
            {session.status === "failed" && (
              <XCircle className={`h-4 w-4 shrink-0 ${statusColorClass}`} />
            )}

            <span className="truncate text-[13px] font-semibold">{session.title}</span>

            {/* Concurrent Pipeline Step Pills */}
            <div className="hidden items-center gap-1 text-xs md:flex">
              {steps.map((step, idx) => {
                const isBackupFinished =
                  session.status === "succeeded" || session.status === "warnings";
                const done =
                  isBackupFinished ||
                  (step.id === "scanning" && !scanningActive && session.status === "running") ||
                  (step.id === "transferring" && isVerifying);
                const active =
                  session.status === "running" &&
                  !done &&
                  ((step.id === "scanning" && scanningActive) ||
                    ((step.id === "transferring" ||
                      step.id === "copying" ||
                      step.id === "uploading") &&
                      !isVerifying) ||
                    (step.id === "verifying" && isVerifying));
                return (
                  <span key={step.id} className="flex items-center gap-1">
                    {idx > 0 && <span style={{ color: "var(--text-muted)" }}>›</span>}
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                        active
                          ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]"
                          : done
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-[var(--text-muted)]"
                      }`}
                    >
                      {done && <Check className="h-3 w-3" />}
                      {step.label}
                    </span>
                  </span>
                );
              })}
            </div>
          </div>

          {/* Right: Byte-First Live Metrics (Docked) + Controls */}
          <div className="flex shrink-0 flex-wrap items-center gap-3 text-xs tabular-nums">
            {globalPercent !== null ? (
              <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                {globalPercent}%
              </span>
            ) : (
              scanningActive && (
                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-medium text-[var(--accent-text)]">
                  {queue.length > 0
                    ? `${t.actScanningDirsPrefix} ${scannedQueueCount}/${queue.length}`
                    : t.actStillScanning}
                </span>
              )
            )}

            {!maximized && (completedBytes > 0 || displayTotalBytes > 0) && (
              <span style={{ color: "var(--text-secondary)" }}>
                {formatBytes(completedBytes)} /{" "}
                {scanningActive
                  ? `${t.actDiscoveredPrefix} ${formatBytes(displayTotalBytes)}+`
                  : formatBytes(displayTotalBytes)}
              </span>
            )}

            {!maximized && displayTotalFiles > 0 && (
              <span style={{ color: "var(--text-secondary)" }}>
                {completedFiles}/{displayTotalFiles}
                {scanningActive ? "+" : ""} {t.actFilesUnit}
              </span>
            )}

            {!maximized && unchangedFiles > 0 && (
              <span style={{ color: "var(--text-muted)" }}>
                {t.actUnchangedSkippedPrefix} {formatBytes(unchangedBytes)} ({unchangedFiles})
              </span>
            )}

            {!maximized && liveSpeedLabel && session.status === "running" && stallTier === "none" && (
              <span className="font-medium text-[var(--accent-text)]">{liveSpeedLabel}</span>
            )}

            {!maximized && (
              <span style={{ color: "var(--text-muted)" }}>
                {formatClock(elapsedSecs)}
                {remainingSecs !== null ? ` · ${t.actEtaPrefix} ${formatClock(remainingSecs)}` : ""}
              </span>
            )}

            {unexpectedSkippedCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  openSkippedView("restricted");
                }}
                className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-600 hover:bg-amber-500/25 dark:text-amber-400"
              >
                {t.actUnexpectedSkipPrefix} {unexpectedSkippedCount}
              </button>
            )}

            {expectedSkippedCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  openSkippedView("expected");
                }}
                className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-medium text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400"
                title={t.actSkipTagExpected}
              >
                {t.actExpectedSkipPrefix} {expectedSkippedCount}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (maximized) {
                  setMaximized(false);
                } else {
                  setExpanded(true);
                  setMaximized(true);
                }
              }}
              className="flex items-center gap-1 rounded px-2 py-1 hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
              title={maximized ? t.actRestore : t.actMaximize}
            >
              {maximized ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
              <span>{maximized ? t.actRestore : t.actMaximize}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (maximized) {
                  setMaximized(false);
                  setExpanded(false);
                } else {
                  setExpanded((v) => !v);
                }
              }}
              className="flex items-center gap-1 rounded px-2 py-1 hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
              title={expanded ? t.actMinimizeHint : t.actExpandQueue}
            >
              <span>{expanded ? t.actMinimize : t.actExpandQueue}</span>
              {expanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
            </button>

            {session.status === "running" ? (
              <button
                type="button"
                disabled={cancelling}
                onClick={() => {
                  setConfirmCancelOpen(true);
                }}
                className="flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                <Square className="h-3 w-3" />
                <span>{cancelling ? t.actCancelling : t.dockCancel}</span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                {session.runId && (
                  <button
                    type="button"
                    onClick={() => {
                      if (session.runId) onOpenReport(session.runId);
                    }}
                    className="flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--accent-text)",
                    }}
                  >
                    <span>{t.dockViewReport}</span>
                    <ExternalLink className="h-3 w-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onDismiss}
                  className="rounded p-1 hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-muted)" }}
                  title={t.actClose}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Global Progress Bar */}
        <div
          className={`${maximized ? "h-2" : "h-1.5"} w-full overflow-hidden rounded-full`}
          style={{ backgroundColor: "var(--bg-subtle)" }}
        >
          {globalPercent !== null ? (
            <div
              className={`h-full transition-all duration-300 ${
                session.status === "failed"
                  ? "bg-red-500"
                  : session.status === "warnings" || session.status === "cancelled"
                    ? "bg-amber-500"
                    : session.status === "succeeded"
                      ? "bg-emerald-500"
                      : ""
              }`}
              style={{
                width: `${
                  session.status === "succeeded" || session.status === "warnings"
                    ? 100
                    : Math.max(globalPercent, session.status === "running" ? 2 : 0)
                }%`,
                backgroundColor: session.status === "running" ? "var(--accent)" : undefined,
              }}
            />
          ) : session.status === "running" ? (
            <div
              className="progress-bar-streaming h-full rounded-full transition-all duration-500"
              style={{ width: `${Math.max(streamingPercent, 3)}%` }}
            />
          ) : (
            <div
              className={`h-full w-full opacity-40 ${
                session.status === "failed" ? "bg-red-500" : "bg-amber-500"
              }`}
            />
          )}
        </div>

        {/* Live Current File Line or Tiered Busy / Stall Status */}
        {stallTier === "warning" ? (
          <div className="flex items-center justify-between gap-3 rounded bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-600 dark:text-amber-400">
            <span className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {t.actStallNotice} {idleSecs}
              {t.actStallHint}
            </span>
            <span className="min-w-0 truncate font-mono opacity-80">{currentItemDisplay}</span>
          </div>
        ) : stallTier === "busy" ? (
          <div
            className="flex items-center justify-between gap-3 rounded px-2.5 py-1.5 text-xs"
            style={{
              backgroundColor: "var(--bg-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <span className="flex items-center gap-1.5 font-medium">
              <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
              {t.actBusyNotice} {idleSecs}
              {t.actBusySuffix}
            </span>
            <span
              className="min-w-0 truncate font-mono"
              style={{ color: "var(--text-muted)" }}
            >
              {currentItemDisplay}
            </span>
          </div>
        ) : !maximized ? (
          <div
            className="flex items-center justify-between gap-4 text-[13px]"
            style={{ color: "var(--text-secondary)" }}
          >
            <span className="shrink-0 font-medium">{activeHeadline}</span>
            <span
              className="min-w-0 truncate font-mono text-xs"
              style={{ color: "var(--text-muted)" }}
              title={currentItemDisplay}
            >
              {currentItemDisplay}
            </span>
          </div>
        ) : null}

        {/* Expanded Live Summary Strip (Maximized Mode Only) */}
        {maximized && (
          <div
            className="grid grid-cols-1 gap-3 rounded-lg border px-3.5 py-3 md:grid-cols-3"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="min-w-0 space-y-1">
              <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                {t.actMetricProgress}
              </div>
              <div className="text-[15px] font-semibold tabular-nums">
                {formatBytes(completedBytes)} /{" "}
                {scanningActive
                  ? `${t.actDiscoveredPrefix} ${formatBytes(displayTotalBytes)}+`
                  : formatBytes(displayTotalBytes)}
              </div>
              <div className="text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                {completedFiles}/{displayTotalFiles}
                {scanningActive ? "+" : ""} {t.actFilesUnit}
                {unchangedFiles > 0
                  ? ` · ${t.actUnchangedSkippedPrefix} ${formatBytes(unchangedBytes)} (${unchangedFiles})`
                  : ""}
              </div>
            </div>

            <div className="min-w-0 space-y-1">
              <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                {t.actMetricSpeed}
              </div>
              <div className="text-[15px] font-semibold tabular-nums">
                {session.status === "running"
                  ? liveSpeedLabel && stallTier === "none"
                    ? liveSpeedLabel
                    : t.actSpeedIdle
                  : liveSpeedLabel
                    ? `${formatClock(elapsedSecs)} · ${liveSpeedLabel}`
                    : formatClock(elapsedSecs)}
              </div>
              <div className="truncate text-xs tabular-nums" style={{ color: "var(--text-secondary)" }} title={activeHeadline}>
                {session.status === "running"
                  ? `${formatClock(elapsedSecs)}${remainingSecs !== null ? ` · ${t.actEtaPrefix} ${formatClock(remainingSecs)}` : ""} · ${activeHeadline}`
                  : activeHeadline}
              </div>
            </div>

            <div className="min-w-0 space-y-1">
              <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                {t.actMetricCurrent}
              </div>
              <div
                className="line-clamp-2 break-all font-mono text-xs leading-relaxed"
                style={{ color: "var(--text-primary)" }}
                title={currentItemDisplay}
              >
                {currentItemDisplay}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Expandable Live Directory Queue / Logs / Skipped Drawer */}
      {expanded && (
        <div
          className={`flex flex-col border-t px-4 py-2.5 ${maximized ? "min-h-0 flex-1" : ""}`}
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="mb-2 flex shrink-0 items-center justify-between gap-2 text-[13px]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDetailTab("queue");
                  setBrowseTarget(null);
                }}
                className={`rounded px-2.5 py-1 font-medium ${
                  detailTab === "queue"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t.actTabQueue} ({doneQueueCount}/{queue.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setDetailTab("logs");
                  setBrowseTarget(null);
                }}
                className={`rounded px-2.5 py-1 font-medium ${
                  detailTab === "logs"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t.actTabLogs} ({logs.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  if (detailTab !== "skipped") {
                    setSkippedFilter(unexpectedSkippedCount > 0 ? "restricted" : "all");
                  }
                  setDetailTab("skipped");
                  setBrowseTarget(null);
                }}
                className={`rounded px-2.5 py-1 font-medium ${
                  detailTab === "skipped"
                    ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {t.actTabSkipped} ({skippedTotalCount})
              </button>
            </div>
          </div>

          <div
            className={`flex flex-col text-[13px] ${
              detailTab === "queue" && browseTarget ? "overflow-hidden" : "overflow-y-auto"
            } ${maximized ? "min-h-0 flex-1" : ""}`}
            style={maximized ? undefined : { height: `${drawerHeight}px` }}
          >
            {detailTab === "queue" && browseTarget ? (
              <ReadOnlyArchiveBrowser
                rootLocalPath={browseTarget.rootLocalPath}
                initialLocalPath={browseTarget.initialLocalPath}
                logicalRootPrefix={browseTarget.logicalRootPrefix}
                knownEmpty={browseTarget.knownEmpty}
                onBackToQueue={() => {
                  setBrowseTarget(null);
                }}
                devicePackages={devicePackages}
                locale={locale}
                t={t}
              />
            ) : (
              detailTab === "queue" &&
              (queue.length === 0 ? (
                <div className="py-1" style={{ color: "var(--text-muted)" }}>
                  {t.actNoQueueYet}
                </div>
              ) : (
                <ul className="divide-y divide-[var(--border-hairline)]">
                  {queue.map((item) => {
                    const isFinishedRow =
                      item.status === "completed" ||
                      item.status === "completed_with_skips" ||
                      item.status === "skipped_unchanged";
                    const effectiveStatus = isFinishedRow
                      ? item.status
                      : session.status === "cancelled"
                        ? item.status === "transferring" || item.status === "scanning"
                          ? "cancelled"
                          : "not_started"
                        : session.status === "failed"
                          ? item.status === "transferring" || item.status === "scanning"
                            ? "interrupted"
                            : "not_started"
                          : item.status;

                    const isActive = item.item_id === activeQueueId;
                    const browsable = canBrowseItem(item);
                    const entryName = item.label.split("/").pop() ?? item.label;
                    const showingLiveFile = Boolean(
                      item.current_file && effectiveStatus === "transferring",
                    );
                    const itemPct = isFinishedRow
                      ? 100
                      : item.total_bytes > 0
                        ? Math.min(99, Math.round((item.completed_bytes / item.total_bytes) * 100))
                        : item.total_files > 0
                          ? Math.min(
                              99,
                              Math.round((item.completed_files / item.total_files) * 100),
                            )
                          : null;

                    const statusBadge =
                      effectiveStatus === "transferring"
                        ? t.actQueueTransferring
                        : effectiveStatus === "scanning"
                          ? t.actQueueScanning
                          : effectiveStatus === "queued"
                            ? t.actQueueReady
                            : effectiveStatus === "completed"
                              ? t.actQueueDone
                              : effectiveStatus === "completed_with_skips"
                                ? `${t.actQueueWithSkips} (${item.error_skips})`
                                : effectiveStatus === "skipped_unchanged"
                                  ? t.actQueueSkippedUnchanged
                                  : effectiveStatus === "cancelled"
                                    ? t.actQueueCancelled
                                    : effectiveStatus === "interrupted"
                                      ? t.actQueueInterrupted
                                      : effectiveStatus === "not_started"
                                        ? t.actQueueNotStarted
                                        : t.actQueuePending;
                    const rowCompletedCalm =
                      effectiveStatus === "completed" ||
                      effectiveStatus === "skipped_unchanged" ||
                      (effectiveStatus === "completed_with_skips" &&
                        session.status === "succeeded");

                    const isKnownEmpty =
                      (effectiveStatus === "completed" ||
                        effectiveStatus === "queued" ||
                        effectiveStatus === "completed_with_skips") &&
                      item.total_files === 0 &&
                      item.skipped_unchanged_files === 0;
                    const isUnchangedOnly =
                      item.total_files === 0 && item.skipped_unchanged_files > 0;

                    return (
                      <li
                        key={item.item_id}
                        ref={isActive ? activeRowRef : null}
                        onClick={() => {
                          if (browsable) openItemReadOnly(item);
                        }}
                        className={`group flex items-center justify-between gap-3 rounded px-2 py-2 ${
                          isActive ? "bg-[var(--accent-soft)]/50" : ""
                        } ${browsable ? "cursor-pointer hover:bg-[var(--bg-hover)]" : ""}`}
                        title={browsable ? t.actBrowseReadOnly : undefined}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          {effectiveStatus === "transferring" || effectiveStatus === "scanning" ? (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent-text)]" />
                          ) : rowCompletedCalm ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                          ) : effectiveStatus === "completed_with_skips" ||
                            effectiveStatus === "cancelled" ? (
                            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                          ) : effectiveStatus === "interrupted" ? (
                            <XCircle className="h-4 w-4 shrink-0 text-red-500" />
                          ) : (
                            <Clock
                              className="h-4 w-4 shrink-0"
                              style={{ color: "var(--text-muted)" }}
                            />
                          )}
                          <Folder
                            className="h-4 w-4 shrink-0"
                            style={{ color: "var(--folder-icon)" }}
                          />
                          <span className="shrink-0 font-medium group-hover:underline">
                            {item.label}
                          </span>
                          {session.kind === "backup" && (
                            <DirectoryBadgeTip
                              remotePath={item.item_id}
                              entryName={entryName}
                              locale={locale}
                              showShort={!showingLiveFile}
                              allowGenericFallback
                              devicePackages={devicePackages}
                            />
                          )}
                          {showingLiveFile && item.current_file && (
                            <span
                              className="min-w-0 flex-1 truncate font-mono text-xs"
                              style={{ color: "var(--text-muted)" }}
                              title={item.current_file}
                            >
                              ·{" "}
                              {maximized
                                ? item.current_file.split("/").slice(-2).join("/")
                                : item.current_file.split("/").pop()}
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-3 tabular-nums">
                          {item.total_files > 0 ? (
                            <>
                              <span style={{ color: "var(--text-secondary)" }}>
                                {effectiveStatus === "queued" ||
                                effectiveStatus === "scanning" ||
                                effectiveStatus === "not_started"
                                  ? formatBytes(item.total_bytes)
                                  : `${formatBytes(item.completed_bytes)} / ${formatBytes(item.total_bytes)}`}
                              </span>
                              <span style={{ color: "var(--text-muted)" }}>
                                {effectiveStatus === "queued" ||
                                effectiveStatus === "scanning" ||
                                effectiveStatus === "not_started"
                                  ? `${item.total_files} ${t.actFilesUnit}`
                                  : `${item.completed_files}/${item.total_files}`}
                              </span>
                            </>
                          ) : isUnchangedOnly ? (
                            <>
                              <span style={{ color: "var(--text-secondary)" }}>
                                {formatBytes(item.skipped_unchanged_bytes)}
                              </span>
                              <span style={{ color: "var(--text-muted)" }}>
                                {item.skipped_unchanged_files} {t.actFilesUnit}
                              </span>
                            </>
                          ) : isKnownEmpty ? (
                            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                              {t.actEmptyDir}
                            </span>
                          ) : null}
                          {effectiveStatus === "transferring" && itemPct !== null && (
                            <div className="flex items-center gap-2">
                              <div
                                className={`h-1.5 overflow-hidden rounded-full ${
                                  maximized ? "w-32" : "w-20"
                                }`}
                                style={{ backgroundColor: "var(--bg-subtle)" }}
                              >
                                <div
                                  className="h-full transition-all"
                                  style={{
                                    width: `${Math.max(itemPct, 4)}%`,
                                    backgroundColor: "var(--accent)",
                                  }}
                                />
                              </div>
                              <span className="w-9 text-right font-medium text-[var(--accent-text)]">
                                {itemPct}%
                              </span>
                            </div>
                          )}
                          {effectiveStatus === "completed_with_skips" && item.error_skips > 0 ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openSkippedView("restricted");
                              }}
                              className="shrink-0 whitespace-nowrap text-right text-amber-600 hover:underline dark:text-amber-400"
                            >
                              {statusBadge}
                            </button>
                          ) : (
                            <span
                              className={`w-24 text-right ${
                                effectiveStatus === "completed" ||
                                effectiveStatus === "skipped_unchanged"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : effectiveStatus === "completed_with_skips" ||
                                      effectiveStatus === "cancelled"
                                    ? "text-amber-600 dark:text-amber-400"
                                    : effectiveStatus === "interrupted"
                                      ? "text-red-500"
                                      : effectiveStatus === "transferring" ||
                                          effectiveStatus === "scanning"
                                        ? "font-medium text-[var(--accent-text)]"
                                        : "text-[var(--text-muted)]"
                              }`}
                            >
                              {statusBadge}
                            </span>
                          )}
                          <ChevronRight
                            className={`h-3.5 w-3.5 shrink-0 transition-opacity ${
                              browsable ? "opacity-30 group-hover:opacity-100" : "opacity-0"
                            }`}
                            style={{ color: "var(--text-muted)" }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ))
            )}

            {detailTab === "logs" &&
              (logs.length === 0 ? (
                <div className="py-1 font-mono" style={{ color: "var(--text-muted)" }}>
                  {t.actNoLogsYet}
                </div>
              ) : (
                <ul className="space-y-1.5 font-mono text-xs">
                  {logs.slice(-200).map((entry, idx) => (
                    <li
                      key={`${entry.timestamp}-${idx}`}
                      className="flex items-start gap-2 leading-snug"
                    >
                      <span className="shrink-0" style={{ color: "var(--text-muted)" }}>
                        {entry.timestamp.slice(11, 19)}
                      </span>
                      <span
                        className={
                          entry.kind === "log" && entry.level === "error"
                            ? "text-red-500"
                            : entry.kind === "log" && entry.level === "warn"
                              ? "text-amber-500"
                              : ""
                        }
                      >
                        {entry.message}
                      </span>
                    </li>
                  ))}
                </ul>
              ))}

            {detailTab === "skipped" && (
              <SkippedItemsList
                restrictedItems={restrictedSkipped}
                expectedItems={expectedSkipped}
                filter={skippedFilter}
                onFilterChange={setSkippedFilter}
                t={t}
              />
            )}
          </div>
        </div>
      )}

      <ActionDialog
        dialog={
          confirmCancelOpen && session.status === "running"
            ? {
                kind: "confirm",
                title: t.actCancelConfirmTitle,
                message: t.actCancelConfirmBody,
                detailPath: `${session.title} → ${effectiveArchiveRoot}`,
                confirmLabel: t.actCancelConfirmYes,
                cancelLabel: t.actCancelConfirmKeep,
                danger: true,
                onConfirm: async () => {
                  setCancelling(true);
                  onCancel();
                  return Promise.resolve();
                },
              }
            : null
        }
        onClose={() => {
          setConfirmCancelOpen(false);
        }}
      />
    </div>
  );
}
