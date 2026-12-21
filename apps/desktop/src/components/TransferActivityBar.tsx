import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Square,
  X,
  XCircle,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { formatBytes } from "../lib/format";
import type { CoreEvent } from "../types/droidark";

export type ActiveTaskKind = "backup" | "download" | "upload";
export type ActiveTaskStatus = "running" | "succeeded" | "warnings" | "cancelled" | "failed";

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
  events: CoreEvent[];
  onCancel: () => void;
  onDismiss: () => void;
  onOpenReport: (runId: string) => void;
  t: TranslationKeys;
}

interface StepDef {
  id: string;
  label: string;
}

function formatClock(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function stageOrderIndex(kind: ActiveTaskKind, stage: string | undefined): number {
  if (kind === "backup") {
    switch (stage) {
      case "scanning":
        return 0;
      case "planning":
        return 1;
      case "transferring":
      case "mirroring":
      case "exporting_apps":
        return 2;
      case "verifying":
        return 3;
      default:
        return 0;
    }
  }
  if (kind === "download") {
    return stage === "scanning" ? 0 : 1;
  }
  return 0;
}

export function TransferActivityBar({
  session,
  events,
  onCancel,
  onDismiss,
  onOpenReport,
  t,
}: TransferActivityBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [detailTab, setDetailTab] = useState<"logs" | "skipped">("logs");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    setCancelling(false);
  }, [session.startedAtMs]);

  useEffect(() => {
    if (session.status !== "running") return;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => {
      window.clearInterval(id);
    };
  }, [session.status]);

  const latestStage = useMemo((): Extract<CoreEvent, { kind: "stage_changed" }> | null => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev?.kind === "stage_changed") return ev;
    }
    return null;
  }, [events]);

  const latestScan = useMemo((): Extract<CoreEvent, { kind: "scan_progress" }> | null => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev?.kind === "scan_progress") return ev;
    }
    return null;
  }, [events]);

  const latestProgress = useMemo((): Extract<CoreEvent, { kind: "transfer_progress" }> | null => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev?.kind === "transfer_progress") return ev;
    }
    return null;
  }, [events]);

  const skippedEvents = useMemo(
    () =>
      events.filter(
        (e): e is Extract<CoreEvent, { kind: "item_skipped" }> => e.kind === "item_skipped",
      ),
    [events],
  );

  const logEntries = useMemo(
    () =>
      events.filter(
        (
          e,
        ): e is Extract<CoreEvent, { kind: "stage_changed" | "log" }> =>
          e.kind === "stage_changed" || e.kind === "log",
      ),
    [events],
  );

  const steps: StepDef[] = useMemo(() => {
    if (session.kind === "backup") {
      return [
        { id: "scanning", label: t.actStepScan },
        { id: "planning", label: t.actStepPlan },
        { id: "transferring", label: t.actStepCopy },
        { id: "verifying", label: t.actStepVerify },
      ];
    }
    if (session.kind === "download") {
      return [
        { id: "scanning", label: t.actStepPrepare },
        { id: "copying", label: t.actStepCopy },
      ];
    }
    return [{ id: "uploading", label: t.actStepUpload }];
  }, [session.kind, t]);

  const currentStepIdx =
    session.status === "succeeded" || session.status === "warnings"
      ? steps.length
      : stageOrderIndex(session.kind, latestStage?.stage);

  const elapsedSecs = Math.max(
    0.2,
    ((session.finishedAtMs ?? nowMs) - session.startedAtMs) / 1000,
  );

  const completedBytes = latestProgress?.completed_bytes ?? 0;
  const totalBytes = latestProgress?.total_bytes ?? 0;
  const completedFiles = latestProgress?.completed_files ?? 0;
  const totalFiles = latestProgress?.total_files ?? 0;

  let percent: number | null = null;
  if (session.status === "succeeded" || session.status === "warnings") {
    percent = 100;
  } else if (totalBytes > 0) {
    percent = Math.min(99, Math.round((completedBytes / totalBytes) * 100));
  } else if (totalFiles > 0) {
    percent = Math.min(99, Math.round((completedFiles / totalFiles) * 100));
  }

  const speedBps = completedBytes > 0 ? completedBytes / elapsedSecs : 0;
  const remainingSecs =
    session.status === "running" && speedBps > 1024 && totalBytes > completedBytes && (percent ?? 0) >= 2
      ? (totalBytes - completedBytes) / speedBps
      : null;

  const activeHeadline =
    session.status === "running"
      ? latestStage?.message ?? session.title
      : session.status === "failed"
        ? session.errorText ?? t.actStatusFailed
        : session.status === "cancelled"
          ? t.actStatusCancelled
          : session.summaryText ?? t.actStatusDone;

  const currentItemDisplay =
    session.status === "running"
      ? latestStage?.stage === "scanning" && latestScan
        ? `${latestScan.current_path} (${latestScan.files_discovered} ${t.actFilesUnit} · ${formatBytes(latestScan.bytes_discovered)})`
        : latestProgress?.current_item ?? session.targetPath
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
      className="shrink-0 border-t"
      style={{
        backgroundColor: "var(--bg-window)",
        borderColor: "var(--border-strong)",
      }}
    >
      {/* Main Live Status Row */}
      <div className="space-y-2 px-4 py-2.5">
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

            {/* Pipeline Steps */}
            <div className="hidden items-center gap-1 text-xs md:flex">
              {steps.map((step, idx) => {
                const done = idx < currentStepIdx;
                const active = idx === currentStepIdx && session.status === "running";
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

          {/* Right: Live Metrics + Controls */}
          <div className="flex shrink-0 items-center gap-3 text-xs tabular-nums">
            {percent !== null && (
              <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                {percent}%
              </span>
            )}
            {totalFiles > 0 && (
              <span style={{ color: "var(--text-secondary)" }}>
                {completedFiles}/{totalFiles} {t.actFilesUnit}
              </span>
            )}
            {(completedBytes > 0 || totalBytes > 0) && (
              <span style={{ color: "var(--text-secondary)" }}>
                {formatBytes(completedBytes)}
                {totalBytes > 0 ? ` / ${formatBytes(totalBytes)}` : ""}
              </span>
            )}
            {speedBps > 512 && session.status === "running" && (
              <span className="font-medium text-[var(--accent-text)]">
                {formatBytes(Math.round(speedBps))}/s
              </span>
            )}
            <span style={{ color: "var(--text-muted)" }}>
              {formatClock(elapsedSecs)}
              {remainingSecs !== null ? ` · ${t.actEtaPrefix} ${formatClock(remainingSecs)}` : ""}
            </span>

            {skippedEvents.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setDetailTab("skipped");
                  setExpanded(true);
                }}
                className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-600 hover:bg-amber-500/25 dark:text-amber-400"
              >
                {t.actSkippedCountPrefix} {skippedEvents.length}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setExpanded((v) => !v);
              }}
              className="flex items-center gap-1 rounded px-2 py-1 hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <span>{expanded ? t.scanHideDetails : t.actDetails}</span>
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
                  setCancelling(true);
                  onCancel();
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

        {/* Progress Bar */}
        <div
          className="h-1.5 w-full overflow-hidden rounded-full"
          style={{ backgroundColor: "var(--bg-subtle)" }}
        >
          {percent !== null ? (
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
                width: `${Math.max(percent, session.status === "running" ? 2 : 100)}%`,
                backgroundColor: session.status === "running" ? "var(--accent)" : undefined,
              }}
            />
          ) : (
            <div
              className="h-full w-1/3 animate-pulse rounded-full"
              style={{ backgroundColor: "var(--accent)" }}
            />
          )}
        </div>

        {/* Live Current Item + Headline */}
        <div
          className="flex items-center justify-between gap-4 text-xs"
          style={{ color: "var(--text-secondary)" }}
        >
          <span className="shrink-0 font-medium">{activeHeadline}</span>
          <span
            className="min-w-0 truncate font-mono"
            style={{ color: "var(--text-muted)" }}
            title={currentItemDisplay}
          >
            {currentItemDisplay}
          </span>
        </div>
      </div>

      {/* Expandable Live Observability Drawer */}
      {expanded && (
        <div
          className="border-t px-4 py-2.5"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="mb-2 flex items-center gap-3 text-xs">
            <button
              type="button"
              onClick={() => {
                setDetailTab("logs");
              }}
              className={`rounded px-2 py-0.5 font-medium ${
                detailTab === "logs"
                  ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t.actTabLogs} ({logEntries.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setDetailTab("skipped");
              }}
              className={`rounded px-2 py-0.5 font-medium ${
                detailTab === "skipped"
                  ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {t.actTabSkipped} ({skippedEvents.length})
            </button>
          </div>

          <div className="max-h-36 overflow-y-auto font-mono text-xs">
            {detailTab === "logs" ? (
              logEntries.length === 0 ? (
                <div style={{ color: "var(--text-muted)" }}>{t.actNoLogsYet}</div>
              ) : (
                <ul className="space-y-1">
                  {logEntries.slice(-40).map((entry, idx) => (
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
              )
            ) : skippedEvents.length === 0 ? (
              <div style={{ color: "var(--text-muted)" }}>{t.actNoSkippedYet}</div>
            ) : (
              <ul className="space-y-1">
                {skippedEvents.slice(-50).map((s, idx) => (
                  <li key={`${s.path}-${idx}`} className="flex items-center justify-between gap-3">
                    <span className="truncate text-amber-600 dark:text-amber-400">{s.path}</span>
                    <span className="shrink-0" style={{ color: "var(--text-muted)" }}>
                      {s.reason.kind}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
