import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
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
import type { DeviceInfo, DevicePackageHint, Locale, RunRecord } from "../types/droidark";

interface HistoryViewProps {
  runs: RunRecord[];
  selectedRunId: string | null;
  onSelectRun: (runId: string | null) => void;
  onRefresh: () => Promise<void>;
  selectedDevice: DeviceInfo | null;
  devicePackages?: ReadonlyMap<string, DevicePackageHint>;
  locale: Locale;
  t: TranslationKeys;
}

type DetailTab = "summary" | "files" | "skipped" | "excluded" | "markdown";

export function HistoryView({
  runs,
  selectedRunId,
  onSelectRun,
  onRefresh,
  selectedDevice,
  devicePackages,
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
                    disabled={verifying || !selectedDevice || selectedDevice.state !== "online"}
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
                {(
                  [
                    { id: "summary" as const, label: t.historyTabSummary },
                    { id: "files" as const, label: t.historyTabFiles },
                    { id: "skipped" as const, label: `${t.historyTabSkipped} (${skippedItems.length})` },
                    { id: "excluded" as const, label: `${t.historyTabExcluded} (${excludedItems.length})` },
                    { id: "markdown" as const, label: t.historyTabMarkdown },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTab(item.id);
                    }}
                    className={`border-b-2 py-2.5 text-[13px] font-medium ${
                      tab === item.id
                        ? "border-[var(--accent)] text-[var(--accent-text)]"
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
                    {activeRun.verification && (
                      <div
                        className="divide-y divide-[var(--border-hairline)] border-y text-sm"
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        {[
                          [
                            t.historyMatched,
                            `${activeRun.verification.matched_files} (${formatBytes(activeRun.verification.matched_bytes)})`,
                          ],
                          [t.historyMissing, String(activeRun.verification.missing_on_local.length)],
                          [t.historySizeMismatch, String(activeRun.verification.size_mismatches.length)],
                          [
                            t.historyChecksumMismatch,
                            String(activeRun.verification.checksum_mismatches.length),
                          ],
                          [t.historyExtraHost, String(activeRun.verification.extra_on_local.length)],
                          [
                            t.historyDeviceSkips,
                            skippedItems.length === 0
                              ? "0"
                              : unexpectedSkippedItems.length === 0
                                ? `${skippedItems.length}（${t.historySkipsAllExpected}）`
                                : `${unexpectedSkippedItems.length} ${t.historySkipsUnexpectedCount} · ${expectedSkippedItems.length} ${t.historySkipsExpectedCount}`,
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
