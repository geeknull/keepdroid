import { useEffect, useState } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Trash2,
  ShieldCheck,
  Terminal,
  Monitor,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatDuration, formatIsoDate } from "../lib/format";
import type { DeviceInfo, Locale, RunRecord } from "../types/droidark";

interface HistoryViewProps {
  runs: RunRecord[];
  selectedRunId: string | null;
  onSelectRun: (runId: string | null) => void;
  onRefresh: () => Promise<void>;
  selectedDevice: DeviceInfo | null;
  locale: Locale;
  t: TranslationKeys;
}

type DetailTab = "summary" | "skipped" | "excluded" | "markdown";

export function HistoryView({
  runs,
  selectedRunId,
  onSelectRun,
  onRefresh,
  selectedDevice,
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
      onSelectRun(next.run_id);
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setVerifying(false);
    }
  };

  const renderStatusIcon = (status: RunRecord["status"]) => {
    switch (status) {
      case "completed":
        return <CheckCircle2 className="h-4 w-4 text-emerald-500" />;
      case "completed_with_warnings":
        return <AlertTriangle className="h-4 w-4 text-amber-500" />;
      case "failed":
        return <XCircle className="h-4 w-4 text-red-500" />;
      case "cancelled":
        return <AlertTriangle className="h-4 w-4 text-slate-400" />;
      case "running":
        return <RefreshCw className="h-4 w-4 animate-spin text-teal-500" />;
    }
  };

  const skippedItems =
    activeRun?.verification?.skipped_on_device ?? activeRun?.backup?.skipped ?? [];
  const excludedItems =
    activeRun?.verification?.excluded ?? activeRun?.backup?.excluded ?? [];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div
        className="flex items-center justify-between border-b px-6 py-4"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t.historyTitle}</h1>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            {t.historySubtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-80"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t.historyRefresh}
        </button>
      </div>

      {errorText && (
        <div className="mx-6 mt-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
          {errorText}
        </div>
      )}

      {runs.length === 0 ? (
        <div
          className="flex flex-1 items-center justify-center p-8 text-xs"
          style={{ color: "var(--text-muted)" }}
        >
          {t.historyEmpty}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Run List */}
          <aside
            className="w-80 shrink-0 overflow-y-auto border-r p-3"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="space-y-1.5">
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
                    className={`w-full rounded-lg border p-3 text-left ${
                      selected
                        ? "border-[var(--accent)] bg-[var(--bg-surface)]"
                        : "border-[var(--border-hairline)] bg-transparent hover:bg-black/5 dark:hover:bg-white/5"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {renderStatusIcon(run.status)}
                        <span className="font-mono text-xs font-semibold">{run.run_id}</span>
                      </div>
                      <span
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium"
                        style={{
                          backgroundColor: "var(--bg-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {run.source === "cli" ? (
                          <Terminal className="h-2.5 w-2.5" />
                        ) : (
                          <Monitor className="h-2.5 w-2.5" />
                        )}
                        {run.source === "cli" ? t.historySourceCli : t.historySourceDesktop}
                      </span>
                    </div>
                    <div
                      className="mt-1.5 flex items-center justify-between text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span>
                        {run.kind === "backup" ? t.historyKindBackup : t.historyKindVerify} ·{" "}
                        {run.device_model ?? run.device_serial}
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                      {run.destination}
                    </div>
                    <div className="mt-1 text-[10px] tabular-nums" style={{ color: "var(--text-muted)" }}>
                      {formatIsoDate(run.started_at)}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Detail Pane */}
          {activeRun && (
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <div
                className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div>
                  <div className="flex items-center gap-2">
                    {renderStatusIcon(activeRun.status)}
                    <span className="font-mono text-sm font-semibold">{activeRun.run_id}</span>
                    <span
                      className="rounded px-2 py-0.5 text-[11px] font-medium"
                      style={{ backgroundColor: "var(--bg-subtle)" }}
                    >
                      {activeRun.device_model ?? activeRun.device_serial}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {activeRun.destination}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={verifying || !selectedDevice || selectedDevice.state !== "online"}
                    onClick={() => handleReverify(activeRun)}
                    className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-80 disabled:opacity-40"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" style={{ color: "var(--accent-text)" }} />
                    {t.historyRunStandaloneVerify}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(activeRun.run_id)}
                    className="flex items-center gap-1 rounded-lg border border-red-500/30 px-2.5 py-1.5 text-xs text-red-600 transition hover:bg-red-500/10 dark:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t.historyDelete}
                  </button>
                </div>
              </div>

              <div
                className="flex gap-1 border-b px-5 pt-2"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                {(
                  [
                    { id: "summary" as const, label: t.historyTabSummary },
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
                    className={`border-b-2 px-3 py-2 text-xs font-medium ${
                      tab === item.id
                        ? "border-[var(--accent)] text-[var(--accent-text)]"
                        : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex-1 overflow-y-auto p-5">
                {tab === "summary" && (
                  <div className="space-y-5">
                    {activeRun.verification && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                          {[
                            {
                              label: t.historyMatched,
                              val: `${activeRun.verification.matched_files} (${formatBytes(activeRun.verification.matched_bytes)})`,
                            },
                            {
                              label: t.historyMissing,
                              val: String(activeRun.verification.missing_on_local.length),
                            },
                            {
                              label: t.historySizeMismatch,
                              val: String(activeRun.verification.size_mismatches.length),
                            },
                            {
                              label: t.historyChecksumMismatch,
                              val: String(activeRun.verification.checksum_mismatches.length),
                            },
                            {
                              label: t.historyExtraHost,
                              val: String(activeRun.verification.extra_on_local.length),
                            },
                            {
                              label: t.historyDeviceSkips,
                              val: String(activeRun.verification.skipped_on_device.length),
                            },
                          ].map((kpi) => (
                            <div
                              key={kpi.label}
                              className="rounded-lg border p-3"
                              style={{
                                backgroundColor: "var(--bg-surface)",
                                borderColor: "var(--border-hairline)",
                              }}
                            >
                              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                                {kpi.label}
                              </div>
                              <div className="mt-1 text-sm font-semibold tabular-nums">
                                {kpi.val}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeRun.backup && (
                      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
                        {[
                          {
                            label: t.historyCopied,
                            val: `${activeRun.backup.files_copied} (${formatBytes(activeRun.backup.bytes_copied)})`,
                          },
                          {
                            label: t.historySkippedUnchanged,
                            val: `${activeRun.backup.files_skipped_unchanged} (${formatBytes(activeRun.backup.bytes_skipped_unchanged)})`,
                          },
                          {
                            label: t.historyFastStreams,
                            val: String(activeRun.backup.fast_dir_streams),
                          },
                          {
                            label: t.historyIsolatedDirs,
                            val: String(activeRun.backup.isolated_error_dirs),
                          },
                          {
                            label: t.historyCaseCollisions,
                            val: String(activeRun.backup.case_collisions.length),
                          },
                          {
                            label: t.historyMirrorActions,
                            val: `${activeRun.backup.mirror_actions.length} (${formatDuration(activeRun.backup.duration_ms)})`,
                          },
                        ].map((stat) => (
                          <div
                            key={stat.label}
                            className="rounded-lg border p-3"
                            style={{
                              backgroundColor: "var(--bg-surface)",
                              borderColor: "var(--border-hairline)",
                            }}
                          >
                            <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                              {stat.label}
                            </div>
                            <div className="mt-1 text-sm font-semibold tabular-nums">
                              {stat.val}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {activeRun.backup && activeRun.backup.mirror_actions.length > 0 && (
                      <div
                        className="rounded-lg border p-3.5 text-xs"
                        style={{
                          backgroundColor: "var(--bg-surface)",
                          borderColor: "var(--border-hairline)",
                        }}
                      >
                        <div className="mb-2 font-semibold">{t.historyMirrorActions}</div>
                        <div className="space-y-1 font-mono text-[11px]">
                          {activeRun.backup.mirror_actions.map((m) => (
                            <div key={m.relative_path}>
                              {m.relative_path} ({formatBytes(m.size_bytes)}) -&gt;{" "}
                              {m.moved_to ?? "deleted"}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {tab === "skipped" && (
                  <div
                    className="rounded-lg border p-3 font-mono text-xs"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    {skippedItems.length === 0 ? (
                      <span style={{ color: "var(--text-muted)" }}>0</span>
                    ) : (
                      <div className="space-y-1.5">
                        {skippedItems.map((sk) => (
                          <div
                            key={sk.path}
                            className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5 last:border-b-0"
                            style={{ borderColor: "var(--border-hairline)" }}
                          >
                            <span>{sk.path}</span>
                            <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                              {sk.reason.kind}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {tab === "excluded" && (
                  <div
                    className="rounded-lg border p-3 font-mono text-xs"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    {excludedItems.length === 0 ? (
                      <span style={{ color: "var(--text-muted)" }}>0</span>
                    ) : (
                      <div className="space-y-1.5">
                        {excludedItems.map((ex) => (
                          <div
                            key={ex.path}
                            className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5 last:border-b-0"
                            style={{ borderColor: "var(--border-hairline)" }}
                          >
                            <span>{ex.path}</span>
                            <span
                              className="rounded px-2 py-0.5 text-[10px]"
                              style={{ backgroundColor: "var(--bg-subtle)" }}
                            >
                              {ex.reason.kind === "virtual_kernel_fs" &&
                                `virtual fs (${ex.reason.fstype})`}
                              {ex.reason.kind === "duplicate_mount" &&
                                `duplicate of ${ex.reason.canonical}`}
                              {ex.reason.kind === "symlink_alias" &&
                                `symlink -> ${ex.reason.target ?? "?"}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {tab === "markdown" && (
                  <pre
                    className="overflow-x-auto whitespace-pre-wrap rounded-lg border p-4 font-mono text-xs leading-relaxed"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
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
