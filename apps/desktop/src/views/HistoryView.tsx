import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";

import { ReadOnlyArchiveBrowser } from "../components/ReadOnlyArchiveBrowser";
import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatDuration, formatIsoDate } from "../lib/format";
import { effectiveRunTone, isExpectedSystemSkip } from "../lib/skipClassification";
import type {
  DeviceInfo,
  DevicePackageHint,
  LiveChangeKind,
  LiveDeviceChange,
  Locale,
  RunRecord,
} from "../types/droidark";

interface HistoryViewProps {
  runs: RunRecord[];
  selectedRunId: string | null;
  onSelectRun: (runId: string | null) => void;
  onRefresh: () => Promise<void>;
  selectedDevice: DeviceInfo | null;
  devicePackages?: ReadonlyMap<string, DevicePackageHint>;
  operationBusy?: boolean;
  locale: Locale;
  t: TranslationKeys;
}

type DetailTab = "summary" | "diffs" | "files" | "skipped" | "excluded" | "markdown";

function formatExactBytes(bytes: number): string {
  return bytes >= 1024 ? `${formatBytes(bytes)} (${bytes} B)` : `${bytes} B`;
}

function liveChangeBadgeLabel(kind: LiveChangeKind, t: TranslationKeys): string {
  switch (kind) {
    case "modified_after_copy":
      return t.historyLiveTagModified;
    case "created_after_copy":
      return t.historyLiveTagCreated;
    case "removed_after_copy":
      return t.historyLiveTagRemoved;
  }
}

function formatLiveChangeSizes(item: LiveDeviceChange, t: TranslationKeys): string {
  if (item.kind === "modified_after_copy") {
    return `${t.historySizeAtCopyLabel} ${formatExactBytes(item.copy_time_size ?? 0)} → ${t.historySizeAtVerifyLabel} ${formatExactBytes(item.verify_time_size ?? 0)}`;
  }
  if (item.kind === "created_after_copy") {
    return `${t.historySizeAtVerifyLabel} ${formatExactBytes(item.verify_time_size ?? 0)}`;
  }
  return `${t.historySizeAtCopyLabel} ${formatExactBytes(item.copy_time_size ?? 0)}`;
}

export function HistoryView({
  runs,
  selectedRunId,
  onSelectRun,
  onRefresh,
  selectedDevice,
  devicePackages,
  operationBusy = false,
  locale,
  t,
}: HistoryViewProps) {
  const [tab, setTab] = useState<DetailTab>("summary");
  const [markdown, setMarkdown] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const activeRun =
    runs.find((r) => r.run_id === selectedRunId) ?? (runs.length > 0 ? runs[0] ?? null : null);

  useEffect(() => {
    if (!activeRun) {
      setMarkdown("");
      return;
    }
    let cancelled = false;
    api
      .getHistoryReport(activeRun.run_id, locale)
      .then((md) => {
        if (!cancelled) setMarkdown(md);
      })
      .catch((err: unknown) => {
        if (!cancelled) setMarkdown(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [activeRun, locale]);

  const handleDelete = async (runId: string): Promise<void> => {
    setErrorText(null);
    try {
      await api.deleteHistoryRun(runId);
      onSelectRun(null);
      await onRefresh();
    } catch (err) {
      setErrorText(errorMessage(err));
    }
  };

  const handleReverify = async (record: RunRecord): Promise<void> => {
    if (!selectedDevice || selectedDevice.state !== "online") return;
    setVerifying(true);
    setErrorText(null);
    try {
      const next = await api.runVerify({
        serial: selectedDevice.serial,
        local_dir: record.destination,
        scope: null,
        level: { kind: "fast_strict" },
        known_skipped: [],
        locale,
      });
      await onRefresh();
      setTab("summary");
      onSelectRun(next.run_id);
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setVerifying(false);
    }
  };

  const statusIcon = (record: RunRecord) => {
    switch (effectiveRunTone(record)) {
      case "ok":
        return <CheckCircle2 className="h-4 w-4 text-emerald-500" />;
      case "warning":
        return <AlertTriangle className="h-4 w-4 text-amber-500" />;
      case "error":
        return <XCircle className="h-4 w-4 text-red-500" />;
      case "cancelled":
        return <AlertTriangle className="h-4 w-4 text-zinc-400" />;
      case "running":
        return <RefreshCw className="h-4 w-4 animate-spin text-[var(--accent-text)]" />;
    }
  };

  const skippedItems =
    activeRun?.verification?.skipped_on_device ?? activeRun?.backup?.skipped ?? [];
  const unexpectedSkippedItems = skippedItems.filter(
    (sk) => !isExpectedSystemSkip(sk.path, sk.reason),
  );
  const expectedSkippedItems = skippedItems.filter((sk) =>
    isExpectedSystemSkip(sk.path, sk.reason),
  );
  const sortedSkippedItems = [...unexpectedSkippedItems, ...expectedSkippedItems];
  const excludedItems =
    activeRun?.verification?.excluded ?? activeRun?.backup?.excluded ?? [];

  const missingItems = activeRun?.verification?.missing_on_local ?? [];
  const sizeMismatches = activeRun?.verification?.size_mismatches ?? [];
  const checksumMismatches = activeRun?.verification?.checksum_mismatches ?? [];
  const extraItems = activeRun?.verification?.extra_on_local ?? [];
  const liveChanges = activeRun?.verification?.changed_during_backup ?? [];
  const failureCount =
    missingItems.length +
    sizeMismatches.length +
    checksumMismatches.length +
    (activeRun?.error_message ? 1 : 0);
  const diffTabCount = failureCount + liveChanges.length + extraItems.length;
  const activeTone = activeRun ? effectiveRunTone(activeRun) : "ok";

  const failureBreakdownParts: string[] = [];
  if (missingItems.length > 0) {
    failureBreakdownParts.push(`${t.historyMissing} ${missingItems.length}`);
  }
  if (sizeMismatches.length > 0) {
    failureBreakdownParts.push(`${t.historySizeMismatch} ${sizeMismatches.length}`);
  }
  if (checksumMismatches.length > 0) {
    failureBreakdownParts.push(`${t.historyChecksumMismatch} ${checksumMismatches.length}`);
  }

  const tabs: { id: DetailTab; label: string; emphasis?: "error" | "info" }[] = [
    { id: "summary", label: t.historyTabSummary },
    ...(diffTabCount > 0
      ? [
          {
            id: "diffs" as const,
            label: `${t.historyTabDiffs} (${diffTabCount})`,
            emphasis: failureCount > 0 ? ("error" as const) : ("info" as const),
          },
        ]
      : []),
    { id: "files", label: t.historyTabFiles },
    { id: "skipped", label: `${t.historyTabSkipped} (${skippedItems.length})` },
    { id: "excluded", label: `${t.historyTabExcluded} (${excludedItems.length})` },
    { id: "markdown", label: t.historyTabMarkdown },
  ];

  return (
    <div
      className="flex h-full flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-surface)" }}
    >
      <div
        className="flex h-11 shrink-0 items-center justify-between border-b px-4"
        style={{
          backgroundColor: "var(--bg-window)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <span className="text-sm font-semibold">{t.historyTitle}</span>
        <button
          type="button"
          onClick={onRefresh}
          className="flex items-center gap-1.5 rounded px-2.5 py-1 text-[13px] hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t.historyRefresh}
        </button>
      </div>

      {errorText && (
        <div className="border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-[13px] text-red-600 dark:text-red-300">
          {errorText}
        </div>
      )}

      {runs.length === 0 ? (
        <div
          className="flex flex-1 items-center justify-center text-sm"
          style={{ color: "var(--text-muted)" }}
        >
          {t.historyEmpty}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Master List */}
          <aside
            className="w-80 shrink-0 overflow-y-auto border-r"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {runs.map((run) => {
              const selected = activeRun?.run_id === run.run_id;
              return (
                <button
                  key={run.run_id}
                  type="button"
                  onClick={() => {
                    setTab("summary");
                    onSelectRun(run.run_id);
                  }}
                  className={`w-full border-b px-4 py-3 text-left ${
                    selected ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--bg-hover)]"
                  }`}
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {statusIcon(run)}
                      <span className="font-mono text-[13px] font-medium">{run.run_id}</span>
                    </div>
                    <span
                      className="inline-flex items-center gap-1 text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {run.source === "cli" ? (
                        <Terminal className="h-3 w-3" />
                      ) : (
                        <Monitor className="h-3 w-3" />
                      )}
                      {run.source === "cli" ? t.historySourceCli : t.historySourceDesktop}
                    </span>
                  </div>
                  <div
                    className="mt-1 flex items-center justify-between text-[13px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span className="truncate">
                      {run.kind === "backup" ? t.historyKindBackup : t.historyKindVerify} ·{" "}
                      {run.device_model ?? run.device_serial}
                    </span>
                  </div>
                  <div
                    className="mt-0.5 text-xs tabular-nums"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {formatIsoDate(run.started_at)}
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Detail Split */}
          {activeRun && (
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {statusIcon(activeRun)}
                    <span className="font-mono text-sm font-semibold">{activeRun.run_id}</span>
                    <span className="text-[13px]" style={{ color: "var(--text-muted)" }}>
                      {activeRun.device_model ?? activeRun.device_serial}
                    </span>
                  </div>
                  <div
                    className="mt-1 truncate font-mono text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {activeRun.destination}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      verifying ||
                      operationBusy ||
                      !selectedDevice ||
                      selectedDevice.state !== "online"
                    }
                    onClick={() => handleReverify(activeRun)}
                    className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[13px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    style={{ borderColor: "var(--border-strong)" }}
                  >
                    <ShieldCheck className="h-4 w-4 text-[var(--accent-text)]" />
                    {t.historyReverify}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(activeRun.run_id)}
                    className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[13px] text-red-500 hover:bg-red-500/10"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    <Trash2 className="h-4 w-4" />
                    {t.historyDelete}
                  </button>
                </div>
              </div>

              <div
                className="flex gap-5 border-b px-5"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                {tabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTab(item.id);
                    }}
                    className={`border-b-2 py-2.5 text-[13px] font-medium ${
                      tab === item.id
                        ? item.emphasis === "error"
                          ? "border-red-500 text-red-500"
                          : "border-[var(--accent)] text-[var(--accent-text)]"
                        : item.emphasis === "error"
                          ? "border-transparent text-red-500 hover:text-red-400"
                          : item.emphasis === "info"
                            ? "border-transparent text-sky-600 hover:text-sky-500 dark:text-sky-400 dark:hover:text-sky-300"
                            : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div
                className={
                  tab === "files"
                    ? "flex min-h-0 flex-1 flex-col overflow-hidden p-5"
                    : "flex-1 overflow-y-auto p-5"
                }
              >
                {tab === "files" && (
                  <ReadOnlyArchiveBrowser
                    rootLocalPath={activeRun.destination}
                    initialLocalPath={activeRun.destination}
                    logicalRootPrefix=""
                    devicePackages={devicePackages}
                    locale={locale}
                    t={t}
                  />
                )}
                {tab === "summary" && (
                  <div className="max-w-3xl space-y-5">
                    {/* Prominent Reason Callout Banner */}
                    {(activeTone === "error" || failureCount > 0) && (
                      <div className="rounded-lg border border-red-500/35 bg-red-500/10 p-3.5 text-[13px]">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2 font-semibold text-red-600 dark:text-red-400">
                            <XCircle className="h-4 w-4 shrink-0" />
                            <span>
                              {activeRun.error_message && failureBreakdownParts.length === 0
                                ? t.historyBannerErrorTitle
                                : t.historyBannerFailedTitle}
                              {failureBreakdownParts.length > 0
                                ? ` · ${failureBreakdownParts.join(" · ")}`
                                : ""}
                            </span>
                          </div>
                          {diffTabCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setTab("diffs");
                              }}
                              className="shrink-0 text-xs font-medium text-red-600 hover:underline dark:text-red-400"
                            >
                              {t.historyViewAllDiffs} →
                            </button>
                          )}
                        </div>
                        {activeRun.error_message && (
                          <div className="mt-2 break-all font-mono text-xs text-red-700 dark:text-red-300">
                            {activeRun.error_message}
                          </div>
                        )}
                        {(sizeMismatches.length > 0 ||
                          missingItems.length > 0 ||
                          checksumMismatches.length > 0) && (
                          <div className="mt-2.5 space-y-1.5 border-t border-red-500/20 pt-2.5 font-mono text-xs">
                            {sizeMismatches.slice(0, 5).map((m) => (
                              <div
                                key={`sz:${m.relative_path}`}
                                className="flex flex-wrap items-baseline justify-between gap-2"
                              >
                                <span className="break-all text-red-700 dark:text-red-300">
                                  {m.relative_path}
                                </span>
                                <span className="shrink-0 tabular-nums text-red-600/90 dark:text-red-300/90">
                                  {t.historySizePhoneLabel} {formatExactBytes(m.remote_size)} ≠{" "}
                                  {t.historySizeMacLabel} {formatExactBytes(m.local_size)}
                                </span>
                              </div>
                            ))}
                            {missingItems.slice(0, 5).map((rel) => (
                              <div
                                key={`ms:${rel}`}
                                className="flex flex-wrap items-baseline justify-between gap-2"
                              >
                                <span className="break-all text-red-700 dark:text-red-300">
                                  {rel}
                                </span>
                                <span className="shrink-0 font-sans text-red-600/90 dark:text-red-300/90">
                                  {t.historyMissing}
                                </span>
                              </div>
                            ))}
                            {checksumMismatches.slice(0, 5).map((c) => (
                              <div
                                key={`ck:${c.relative_path}`}
                                className="flex flex-wrap items-baseline justify-between gap-2"
                              >
                                <span className="break-all text-red-700 dark:text-red-300">
                                  {c.relative_path}
                                </span>
                                <span className="shrink-0 font-sans text-red-600/90 dark:text-red-300/90">
                                  {t.historyChecksumMismatch} ({c.algorithm.toUpperCase()})
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {activeTone === "warning" && failureCount === 0 && (
                      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3.5 text-[13px]">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2 font-semibold text-amber-700 dark:text-amber-300">
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                            <span>
                              {t.historyBannerWarningTitle}
                              {unexpectedSkippedItems.length > 0
                                ? ` · ${unexpectedSkippedItems.length} ${t.historySkipsUnexpectedCount}`
                                : ""}
                              {(activeRun.backup?.case_collisions.length ?? 0) > 0
                                ? ` · ${activeRun.backup?.case_collisions.length ?? 0} ${t.historyCaseCollisions}`
                                : ""}
                            </span>
                          </div>
                          {unexpectedSkippedItems.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setTab("skipped");
                              }}
                              className="shrink-0 text-xs font-medium text-amber-700 hover:underline dark:text-amber-300"
                            >
                              {t.historyTabSkipped} →
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {failureCount === 0 && liveChanges.length > 0 && (
                      <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3.5 text-[13px]">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2 font-semibold text-sky-700 dark:text-sky-300">
                            <Info className="h-4 w-4 shrink-0" />
                            <span>
                              {t.historyBannerLiveChangeTitle} ({liveChanges.length})
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setTab("diffs");
                            }}
                            className="shrink-0 text-xs font-medium text-sky-700 hover:underline dark:text-sky-300"
                          >
                            {t.historyViewAllDiffs} →
                          </button>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-sky-800/90 dark:text-sky-200/85">
                          {t.historyBannerLiveChangeBody}
                        </p>
                        <div className="mt-2 space-y-1 border-t border-sky-500/20 pt-2 font-mono text-xs">
                          {liveChanges.slice(0, 3).map((item) => (
                            <div
                              key={`lc:${item.kind}:${item.relative_path}`}
                              className="flex flex-wrap items-baseline justify-between gap-2"
                            >
                              <span className="break-all text-sky-900 dark:text-sky-100">
                                {item.relative_path}
                              </span>
                              <span className="shrink-0 font-sans text-sky-700 dark:text-sky-300">
                                {liveChangeBadgeLabel(item.kind, t)} ·{" "}
                                {formatLiveChangeSizes(item, t)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeRun.verification && (
                      <div
                        className="divide-y divide-[var(--border-hairline)] border-y text-sm"
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        {(
                          [
                            {
                              label: t.historyMatched,
                              val: `${activeRun.verification.matched_files} (${formatBytes(activeRun.verification.matched_bytes)})`,
                            },
                            {
                              label: t.historyMissing,
                              val: String(missingItems.length),
                              tone: missingItems.length > 0 ? ("error" as const) : undefined,
                              onClick:
                                missingItems.length > 0
                                  ? () => {
                                      setTab("diffs");
                                    }
                                  : undefined,
                            },
                            {
                              label: t.historySizeMismatch,
                              val: String(sizeMismatches.length),
                              tone: sizeMismatches.length > 0 ? ("error" as const) : undefined,
                              onClick:
                                sizeMismatches.length > 0
                                  ? () => {
                                      setTab("diffs");
                                    }
                                  : undefined,
                            },
                            {
                              label: t.historyChecksumMismatch,
                              val: String(checksumMismatches.length),
                              tone: checksumMismatches.length > 0 ? ("error" as const) : undefined,
                              onClick:
                                checksumMismatches.length > 0
                                  ? () => {
                                      setTab("diffs");
                                    }
                                  : undefined,
                            },
                            ...(liveChanges.length > 0
                              ? [
                                  {
                                    label: t.historyChangedDuringBackup,
                                    val: String(liveChanges.length),
                                    tone: "info" as const,
                                    onClick: () => {
                                      setTab("diffs");
                                    },
                                  },
                                ]
                              : []),
                            {
                              label: t.historyExtraHost,
                              val: String(extraItems.length),
                              onClick:
                                extraItems.length > 0
                                  ? () => {
                                      setTab("diffs");
                                    }
                                  : undefined,
                            },
                            {
                              label: t.historyDeviceSkips,
                              val:
                                skippedItems.length === 0
                                  ? "0"
                                  : unexpectedSkippedItems.length === 0
                                    ? `${skippedItems.length}（${t.historySkipsAllExpected}）`
                                    : `${unexpectedSkippedItems.length} ${t.historySkipsUnexpectedCount} · ${expectedSkippedItems.length} ${t.historySkipsExpectedCount}`,
                              tone:
                                unexpectedSkippedItems.length > 0
                                  ? ("warning" as const)
                                  : undefined,
                              onClick:
                                skippedItems.length > 0
                                  ? () => {
                                      setTab("skipped");
                                    }
                                  : undefined,
                            },
                          ]
                        ).map((row) => (
                          <div
                            key={row.label}
                            onClick={row.onClick}
                            className={`flex items-center justify-between py-2.5 ${
                              row.onClick ? "cursor-pointer hover:bg-[var(--bg-hover)]" : ""
                            }`}
                            style={{ borderColor: "var(--border-hairline)" }}
                          >
                            <span
                              className={
                                row.tone === "error"
                                  ? "font-medium text-red-500"
                                  : row.tone === "info"
                                    ? "font-medium text-sky-600 dark:text-sky-400"
                                    : row.tone === "warning"
                                      ? "font-medium text-amber-600 dark:text-amber-400"
                                      : ""
                              }
                              style={row.tone ? undefined : { color: "var(--text-secondary)" }}
                            >
                              {row.label}
                            </span>
                            <span
                              className={`font-medium tabular-nums ${
                                row.tone === "error"
                                  ? "font-semibold text-red-500"
                                  : row.tone === "info"
                                    ? "text-sky-600 dark:text-sky-400"
                                    : row.tone === "warning"
                                      ? "text-amber-600 dark:text-amber-400"
                                      : ""
                              }`}
                            >
                              {row.val}
                              {row.onClick ? " ›" : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {activeRun.backup && (
                      <div
                        className="divide-y divide-[var(--border-hairline)] border-y text-sm"
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        {[
                          [
                            t.historyCopied,
                            `${activeRun.backup.files_copied} (${formatBytes(activeRun.backup.bytes_copied)})`,
                          ],
                          [
                            t.historySkippedUnchanged,
                            `${activeRun.backup.files_skipped_unchanged} (${formatBytes(activeRun.backup.bytes_skipped_unchanged)})`,
                          ],
                          [t.historyFastStreams, String(activeRun.backup.fast_dir_streams)],
                          [t.historyIsolatedDirs, String(activeRun.backup.isolated_error_dirs)],
                          [t.historyCaseCollisions, String(activeRun.backup.case_collisions.length)],
                          [
                            t.historyMirrorActions,
                            `${activeRun.backup.mirror_actions.length} · ${formatDuration(activeRun.backup.duration_ms)}`,
                          ],
                        ].map(([label, val]) => (
                          <div
                            key={label}
                            className="flex items-center justify-between py-2.5"
                            style={{ borderColor: "var(--border-hairline)" }}
                          >
                            <span style={{ color: "var(--text-secondary)" }}>{label}</span>
                            <span className="font-medium tabular-nums">{val}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {activeRun.backup && activeRun.backup.mirror_actions.length > 0 && (
                      <div className="space-y-1.5 text-[13px]">
                        <div className="font-medium" style={{ color: "var(--text-secondary)" }}>
                          {t.historyMirrorActions}
                        </div>
                        <div className="space-y-1 font-mono text-xs" style={{ color: "var(--text-muted)" }}>
                          {activeRun.backup.mirror_actions.map((m) => (
                            <div key={m.relative_path} className="break-all">
                              {m.relative_path} ({formatBytes(m.size_bytes)}) →{" "}
                              {m.moved_to ?? "deleted"}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {tab === "diffs" && (
                  <div className="max-w-4xl space-y-6 text-[13px]">
                    {diffTabCount === 0 && (
                      <div style={{ color: "var(--text-muted)" }}>{t.historyDiffNone}</div>
                    )}

                    {activeRun.error_message && (
                      <section className="space-y-2">
                        <h3 className="font-semibold text-red-500">{t.historyDiffSectionError}</h3>
                        <pre className="whitespace-pre-wrap break-all rounded-lg border border-red-500/30 bg-red-500/10 p-3 font-mono text-xs text-red-700 dark:text-red-300">
                          {activeRun.error_message}
                        </pre>
                      </section>
                    )}

                    {missingItems.length > 0 && (
                      <section className="space-y-1.5">
                        <h3 className="font-semibold text-red-500">
                          {t.historyDiffSectionMissing} ({missingItems.length})
                        </h3>
                        <div
                          className="divide-y border-y font-mono text-xs"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          {missingItems.map((rel) => (
                            <div
                              key={rel}
                              className="flex items-center justify-between gap-3 py-2"
                              style={{ borderColor: "var(--border-hairline)" }}
                            >
                              <span className="break-all text-red-600 dark:text-red-400">{rel}</span>
                              <span className="shrink-0 rounded bg-red-500/12 px-1.5 py-0.5 font-sans text-xs text-red-600 dark:text-red-400">
                                {t.historyMissing}
                              </span>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {sizeMismatches.length > 0 && (
                      <section className="space-y-1.5">
                        <h3 className="font-semibold text-red-500">
                          {t.historyDiffSectionSize} ({sizeMismatches.length})
                        </h3>
                        <div
                          className="divide-y border-y font-mono text-xs"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          {sizeMismatches.map((m) => (
                            <div
                              key={m.relative_path}
                              className="flex flex-wrap items-center justify-between gap-3 py-2"
                              style={{ borderColor: "var(--border-hairline)" }}
                            >
                              <span className="break-all text-red-600 dark:text-red-400">
                                {m.relative_path}
                              </span>
                              <span className="shrink-0 rounded bg-red-500/12 px-2 py-0.5 font-sans text-xs tabular-nums text-red-600 dark:text-red-400">
                                {t.historySizePhoneLabel} {formatExactBytes(m.remote_size)} ≠{" "}
                                {t.historySizeMacLabel} {formatExactBytes(m.local_size)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {checksumMismatches.length > 0 && (
                      <section className="space-y-1.5">
                        <h3 className="font-semibold text-red-500">
                          {t.historyDiffSectionChecksum} ({checksumMismatches.length})
                        </h3>
                        <div
                          className="divide-y border-y font-mono text-xs"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          {checksumMismatches.map((c) => (
                            <div
                              key={c.relative_path}
                              className="space-y-1 py-2"
                              style={{ borderColor: "var(--border-hairline)" }}
                            >
                              <div className="break-all text-red-600 dark:text-red-400">
                                {c.relative_path}
                              </div>
                              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                                {c.algorithm.toUpperCase()} · {t.historySizePhoneLabel}:{" "}
                                {c.remote_digest.slice(0, 16)}… · {t.historySizeMacLabel}:{" "}
                                {c.local_digest.slice(0, 16)}…
                              </div>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {liveChanges.length > 0 && (
                      <section className="space-y-1.5">
                        <h3 className="font-semibold text-sky-600 dark:text-sky-400">
                          {t.historyDiffSectionLiveChanges} ({liveChanges.length})
                        </h3>
                        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {t.historyBannerLiveChangeBody}
                        </p>
                        <div
                          className="divide-y border-y font-mono text-xs"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          {liveChanges.map((item) => (
                            <div
                              key={`${item.kind}:${item.relative_path}`}
                              className="flex flex-wrap items-center justify-between gap-3 py-2"
                              style={{ borderColor: "var(--border-hairline)" }}
                            >
                              <span className="break-all">{item.relative_path}</span>
                              <span className="flex shrink-0 items-center gap-2 font-sans text-xs tabular-nums">
                                <span style={{ color: "var(--text-secondary)" }}>
                                  {formatLiveChangeSizes(item, t)}
                                </span>
                                <span className="rounded bg-sky-500/12 px-1.5 py-0.5 font-medium text-sky-700 dark:text-sky-300">
                                  {liveChangeBadgeLabel(item.kind, t)}
                                </span>
                              </span>
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {extraItems.length > 0 && (
                      <section className="space-y-1.5">
                        <h3 className="font-semibold" style={{ color: "var(--text-secondary)" }}>
                          {t.historyDiffSectionExtra} ({extraItems.length})
                        </h3>
                        <div
                          className="divide-y border-y font-mono text-xs"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          {extraItems.map((rel) => (
                            <div
                              key={rel}
                              className="py-2 break-all"
                              style={{
                                borderColor: "var(--border-hairline)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {rel}
                            </div>
                          ))}
                        </div>
                      </section>
                    )}
                  </div>
                )}

                {tab === "skipped" && (
                  <div className="space-y-1 font-mono text-[13px]">
                    {sortedSkippedItems.length === 0 ? (
                      <span style={{ color: "var(--text-muted)" }}>0</span>
                    ) : (
                      sortedSkippedItems.map((sk) => {
                        const expected = isExpectedSystemSkip(sk.path, sk.reason);
                        return (
                          <div
                            key={sk.path}
                            className="flex items-center justify-between gap-2 border-b py-2"
                            style={{ borderColor: "var(--border-hairline)" }}
                          >
                            <span
                              className={`break-all ${
                                expected
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-amber-600 dark:text-amber-400"
                              }`}
                            >
                              {sk.path}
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
                                : `${t.actSkipTagUnexpected} · ${sk.reason.kind}`}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {tab === "excluded" && (
                  <div className="space-y-1 font-mono text-[13px]">
                    {excludedItems.length === 0 ? (
                      <span style={{ color: "var(--text-muted)" }}>0</span>
                    ) : (
                      excludedItems.map((ex) => (
                        <div
                          key={ex.path}
                          className="flex items-center justify-between gap-2 border-b py-2"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          <span className="break-all">{ex.path}</span>
                          <span className="shrink-0 text-xs" style={{ color: "var(--text-muted)" }}>
                            {ex.reason.kind === "virtual_kernel_fs" && ex.reason.fstype}
                            {ex.reason.kind === "duplicate_mount" && `→ ${ex.reason.canonical}`}
                            {ex.reason.kind === "symlink_alias" && `→ ${ex.reason.target ?? "?"}`}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {tab === "markdown" && (
                  <pre className="whitespace-pre-wrap font-mono text-[13px] leading-relaxed">
                    {markdown}
                  </pre>
                )}
              </div>
            </main>
          )}
        </div>
      )}
    </div>
  );
}
