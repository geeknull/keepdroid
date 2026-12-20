import { useState } from "react";
import {
  FolderOpen,
  HardDrive,
  Info,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";
import { formatBytes } from "../lib/format";
import type {
  BackupMode,
  BackupRequest,
  CoreEvent,
  DeviceInfo,
  IncrementalCompareMode,
  Locale,
  MirrorExtraPolicy,
  RunRecord,
  ScanReport,
  ScanScope,
  VerifyLevel,
} from "../types/droidark";

interface BackupViewProps {
  selectedDevice: DeviceInfo | null;
  locale: Locale;
  defaultBackupDir: string | null;
  defaultIncremental: IncrementalCompareMode;
  defaultVerify: VerifyLevel;
  events: CoreEvent[];
  onClearEvents: () => void;
  onBackupFinished: (record: RunRecord) => void;
  onOpenHistoryRun: (runId: string) => void;
  t: TranslationKeys;
}

type ScopeChoice = "storage" | "root";
type ModeChoice = "snapshot" | "append" | "mirror";
type DiffChoice = "fast" | "size_only" | "checksum";

export function BackupView({
  selectedDevice,
  locale,
  defaultBackupDir,
  defaultIncremental,
  defaultVerify,
  events,
  onClearEvents,
  onBackupFinished,
  onOpenHistoryRun,
  t,
}: BackupViewProps) {
  const [scopeChoice, setScopeChoice] = useState<ScopeChoice>("storage");
  const [scanReport, setScanReport] = useState<ScanReport | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);

  const [modeChoice, setModeChoice] = useState<ModeChoice>("snapshot");
  const [mirrorPolicy, setMirrorPolicy] = useState<MirrorExtraPolicy>("quarantine");
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);

  const [diffChoice, setDiffChoice] = useState<DiffChoice>(() => {
    if (defaultIncremental.kind === "size_only") return "size_only";
    if (defaultIncremental.kind === "checksum") return "checksum";
    return "fast";
  });
  const [verifyAfter, setVerifyAfter] = useState(true);
  const [verifyChecksum, setVerifyChecksum] = useState(defaultVerify.kind === "checksum");
  const [exportApps, setExportApps] = useState(false);
  const [exportApks, setExportApks] = useState(false);
  const [destination, setDestination] = useState(defaultBackupDir ?? "");

  const [running, setRunning] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [lastRecord, setLastRecord] = useState<RunRecord | null>(null);

  const onlineSerial =
    selectedDevice && selectedDevice.state === "online" ? selectedDevice.serial : null;

  const handleScan = async (): Promise<void> => {
    if (!onlineSerial) return;
    setScanning(true);
    setErrorText(null);
    onClearEvents();
    try {
      const scope: ScanScope =
        scopeChoice === "root" ? { kind: "full_root" } : { kind: "all_user_storage" };
      const report = await api.scanDevice(onlineSerial, scope, locale);
      setScanReport(report);
      if (scopeChoice === "root") {
        // Pre-check `/storage` by default in `/` Desktop view to protect users from accidentally
        // copying 10 GiB ROM partitions, while keeping all readable top-level folders one click away.
        const defaultUserDirs = report.folders
          .filter((f) => f.readable && f.is_user_storage)
          .map((f) => f.path);
        setSelectedPaths(defaultUserDirs);
      } else {
        setSelectedPaths(report.folders.filter((f) => f.readable).map((f) => f.path));
      }
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setScanning(false);
    }
  };

  const toggleFolder = (path: string): void => {
    setSelectedPaths((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path],
    );
  };

  const handleBrowseDestination = async (): Promise<void> => {
    const picked = await api.pickDirectory(t.destLabel);
    if (picked) {
      setDestination(picked);
    }
  };

  const handleStartBackup = async (): Promise<void> => {
    if (!onlineSerial || destination.trim().length === 0) return;
    setRunning(true);
    setErrorText(null);
    setLastRecord(null);
    onClearEvents();

    const readableFolders = scanReport?.folders.filter((f) => f.readable) ?? [];
    const allSelected =
      readableFolders.length > 0 && selectedPaths.length === readableFolders.length;

    let scope: ScanScope;
    if (scanReport && selectedPaths.length > 0 && !allSelected) {
      scope = { kind: "custom_paths", paths: selectedPaths };
    } else if (scopeChoice === "root") {
      scope = { kind: "full_root" };
    } else {
      scope = { kind: "all_user_storage" };
    }

    let mode: BackupMode;
    switch (modeChoice) {
      case "snapshot":
        mode = { kind: "new_snapshot", dest_root: destination.trim(), folder_name: null };
        break;
      case "append":
        mode = { kind: "incremental_append", target_dir: destination.trim() };
        break;
      case "mirror":
        mode = {
          kind: "exact_mirror",
          target_dir: destination.trim(),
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

    const request: BackupRequest = {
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
      const record = await api.startBackup(request);
      setLastRecord(record);
      onBackupFinished(record);
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  const handleCancel = async (): Promise<void> => {
    await api.cancelActiveOperation();
  };

  const latestProgress = [...events]
    .reverse()
    .find((e): e is Extract<CoreEvent, { kind: "transfer_progress" }> => e.kind === "transfer_progress");
  const latestStage = [...events]
    .reverse()
    .find((e): e is Extract<CoreEvent, { kind: "stage_changed" }> => e.kind === "stage_changed");

  const progressPct =
    latestProgress && latestProgress.total_bytes > 0
      ? Math.min(100, Math.round((latestProgress.completed_bytes / latestProgress.total_bytes) * 100))
      : null;

  const canStartBackup =
    Boolean(onlineSerial) &&
    !running &&
    !scanning &&
    destination.trim().length > 0 &&
    !(modeChoice === "mirror" && mirrorPolicy === "permanent_delete" && !deleteConfirmed);

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{t.backupTitle}</h1>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              {t.backupSubtitle}
            </p>
          </div>
          <button
            type="button"
            disabled={!onlineSerial || scanning || running}
            onClick={handleScan}
            className="flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? t.scanningBtn : t.scanBtn}
          </button>
        </div>

        {/* Scope Selector */}
        <section
          className="rounded-xl border p-4"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="mb-3 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
            {t.scopeLabel}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {(
              [
                {
                  id: "storage" as const,
                  title: t.scopeStorage,
                  desc: t.scopeStorageDesc,
                },
                {
                  id: "root" as const,
                  title: t.scopeRoot,
                  desc: t.scopeRootDesc,
                },
              ]
            ).map((opt) => {
              const active = scopeChoice === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setScopeChoice(opt.id);
                    setScanReport(null);
                    setSelectedPaths([]);
                  }}
                  className="rounded-lg border p-3.5 text-left transition"
                  style={{
                    borderColor: active ? "var(--accent)" : "var(--border-hairline)",
                    backgroundColor: active ? "var(--accent-soft)" : "var(--bg-canvas)",
                  }}
                >
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <HardDrive className="h-4 w-4" style={{ color: "var(--accent-text)" }} />
                    <span>{opt.title}</span>
                  </div>
                  <p className="mt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                    {opt.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Scan Results & Hints */}
        {!scanReport ? (
          <div
            className="rounded-xl border border-dashed px-5 py-6 text-center text-xs"
            style={{
              borderColor: "var(--border-strong)",
              color: "var(--text-muted)",
            }}
          >
            {t.scanEmptyPrompt}
          </div>
        ) : (
          <section
            className="space-y-4 rounded-xl border p-4"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { label: t.scanSummaryFiles, value: scanReport.total_files.toLocaleString() },
                { label: t.scanSummarySize, value: formatBytes(scanReport.total_bytes) },
                { label: t.scanSummarySkipped, value: scanReport.skipped.length.toLocaleString() },
                { label: t.scanSummaryExcluded, value: scanReport.excluded.length.toLocaleString() },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-lg border px-3.5 py-2.5"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {stat.label}
                  </div>
                  <div className="mt-0.5 text-base font-semibold tabular-nums">{stat.value}</div>
                </div>
              ))}
            </div>

            {scanReport.hints.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                  {t.scanHintsTitle}
                </div>
                <div className="space-y-1.5">
                  {scanReport.hints.map((hint) => (
                    <div
                      key={hint.code + (hint.path ?? "")}
                      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                        hint.kind === "non_root_private_data_boundary"
                          ? "border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                          : "border-teal-500/30 bg-teal-500/10 text-teal-900 dark:text-teal-200"
                      }`}
                    >
                      {hint.kind === "non_root_private_data_boundary" ? (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{hint.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                  {t.scanFoldersTitle} ({selectedPaths.length} {t.scanSelectedCount})
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPaths(
                        scanReport.folders.filter((f) => f.readable).map((f) => f.path),
                      );
                    }}
                    className="rounded-md border px-2.5 py-1 text-[11px] font-medium transition hover:opacity-80"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    {t.scanSelectAllReadable}
                  </button>
                  {scopeChoice === "root" && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPaths(
                          scanReport.folders
                            .filter((f) => f.readable && f.is_user_storage)
                            .map((f) => f.path),
                        );
                      }}
                      className="rounded-md border px-2.5 py-1 text-[11px] font-medium transition hover:opacity-80"
                      style={{ borderColor: "var(--border-hairline)" }}
                    >
                      {t.scanSelectStorageOnly}
                    </button>
                  )}
                </div>
              </div>

              <div
                className="max-h-56 overflow-y-auto rounded-lg border"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <table className="w-full text-left text-xs">
                  <tbody>
                    {scanReport.folders.map((folder) => {
                      const checked = selectedPaths.includes(folder.path);
                      return (
                        <tr
                          key={folder.path}
                          className="border-b last:border-b-0"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          <td className="w-8 px-3 py-2">
                            <input
                              type="checkbox"
                              disabled={!folder.readable}
                              checked={checked}
                              onChange={() => {
                                toggleFolder(folder.path);
                              }}
                              className="h-3.5 w-3.5 accent-teal-600"
                            />
                          </td>
                          <td className="px-2 py-2 font-mono text-[12px]">
                            <span>{folder.path}</span>
                            {!folder.readable && (
                              <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                                Permission denied
                              </span>
                            )}
                          </td>
                          <td
                            className="px-3 py-2 text-right tabular-nums"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {folder.file_count.toLocaleString()}
                          </td>
                          <td
                            className="w-28 px-3 py-2 text-right tabular-nums"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {formatBytes(folder.total_bytes)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <button
                type="button"
                onClick={() => {
                  setAuditOpen((o) => !o);
                }}
                className="flex items-center gap-1.5 text-xs font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                {auditOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                {t.scanAuditDrawerTitle} ({scanReport.excluded.length + scanReport.skipped.length})
              </button>
              {auditOpen && (
                <div
                  className="mt-2 max-h-44 space-y-1 overflow-y-auto rounded-lg border p-3 font-mono text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  {scanReport.excluded.length === 0 && scanReport.skipped.length === 0 && (
                    <div style={{ color: "var(--text-muted)" }}>{t.scanNoExclusions}</div>
                  )}
                  {scanReport.excluded.map((ex) => (
                    <div key={`ex:${ex.path}`} style={{ color: "var(--text-secondary)" }}>
                      [excluded] {ex.path} ({ex.reason.kind})
                    </div>
                  ))}
                  {scanReport.skipped.map((sk) => (
                    <div key={`sk:${sk.path}`} className="text-amber-700 dark:text-amber-300">
                      [skipped] {sk.path} ({sk.reason.kind})
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Mode, Diff Policy, and Destination */}
        <section
          className="space-y-4 rounded-xl border p-4"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
            {t.modeLabel}
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            {(
              [
                { id: "snapshot" as const, title: t.modeSnapshot, desc: t.modeSnapshotDesc },
                { id: "append" as const, title: t.modeAppend, desc: t.modeAppendDesc },
                { id: "mirror" as const, title: t.modeMirror, desc: t.modeMirrorDesc },
              ]
            ).map((m) => {
              const active = modeChoice === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setModeChoice(m.id);
                  }}
                  className="rounded-lg border p-3 text-left transition"
                  style={{
                    borderColor: active ? "var(--accent)" : "var(--border-hairline)",
                    backgroundColor: active ? "var(--accent-soft)" : "var(--bg-canvas)",
                  }}
                >
                  <div className="text-xs font-semibold">{m.title}</div>
                  <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {m.desc}
                  </p>
                </button>
              );
            })}
          </div>

          {modeChoice === "mirror" && (
            <div
              className="space-y-2 rounded-lg border p-3 text-xs"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="mirrorPolicy"
                  checked={mirrorPolicy === "quarantine"}
                  onChange={() => {
                    setMirrorPolicy("quarantine");
                    setDeleteConfirmed(false);
                  }}
                  className="accent-teal-600"
                />
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                <span>{t.mirrorQuarantine}</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="mirrorPolicy"
                  checked={mirrorPolicy === "permanent_delete"}
                  onChange={() => {
                    setMirrorPolicy("permanent_delete");
                  }}
                  className="accent-red-600"
                />
                <ShieldAlert className="h-3.5 w-3.5 text-red-500" />
                <span>{t.mirrorDelete}</span>
              </label>
              {mirrorPolicy === "permanent_delete" && (
                <label className="mt-1 flex items-center gap-2 rounded border border-red-500/30 bg-red-500/10 p-2 text-red-700 dark:text-red-300">
                  <input
                    type="checkbox"
                    checked={deleteConfirmed}
                    onChange={(e) => {
                      setDeleteConfirmed(e.target.checked);
                    }}
                    className="accent-red-600"
                  />
                  <span>{t.mirrorDeleteWarn}</span>
                </label>
              )}
            </div>
          )}

          <div className="grid gap-4 pt-1 md:grid-cols-2">
            <div>
              <div className="mb-2 text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                {t.diffLabel}
              </div>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: "fast" as const, label: t.diffFast },
                    { id: "size_only" as const, label: t.diffSizeOnly },
                    { id: "checksum" as const, label: t.diffChecksum },
                  ]
                ).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      setDiffChoice(d.id);
                    }}
                    className="rounded-md border px-3 py-1.5 text-xs transition"
                    style={{
                      borderColor: diffChoice === d.id ? "var(--accent)" : "var(--border-hairline)",
                      backgroundColor: diffChoice === d.id ? "var(--accent-soft)" : "var(--bg-canvas)",
                    }}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                {t.optionsTitle}
              </div>
              <div className="space-y-1.5 text-xs">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={verifyAfter}
                    onChange={(e) => {
                      setVerifyAfter(e.target.checked);
                    }}
                    className="accent-teal-600"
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
                      className="accent-teal-600"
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
                    className="accent-teal-600"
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
                    className="accent-teal-600"
                  />
                  <span>{t.optExportApks}</span>
                </label>
              </div>
            </div>
          </div>

          <div className="pt-1">
            <label
              className="mb-1.5 block text-xs font-semibold"
              style={{ color: "var(--text-secondary)" }}
            >
              {t.destLabel}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={destination}
                onChange={(e) => {
                  setDestination(e.target.value);
                }}
                placeholder={t.destPlaceholder}
                className="flex-1 rounded-lg border px-3 py-2 font-mono text-xs outline-none focus:ring-2 focus:ring-teal-500/30"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              />
              <button
                type="button"
                onClick={handleBrowseDestination}
                className="flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition hover:opacity-80"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t.destBrowse}
              </button>
              {running ? (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-red-700"
                >
                  <Square className="h-3.5 w-3.5" />
                  {t.cancelBtn}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canStartBackup}
                  onClick={handleStartBackup}
                  className="flex items-center gap-1.5 rounded-lg px-5 py-2 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  <Play className="h-3.5 w-3.5" />
                  {t.startBackupBtn}
                </button>
              )}
            </div>
          </div>

          {errorText && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
              {errorText}
            </div>
          )}

          {(running || events.length > 0) && (
            <div
              className="space-y-2 rounded-lg border p-3"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">
                  {latestStage?.message ?? (running ? t.backupRunning : t.liveLogTitle)}
                </span>
                {latestProgress && (
                  <span className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
                    {latestProgress.completed_files}/{latestProgress.total_files} (
                    {formatBytes(latestProgress.completed_bytes)} /{" "}
                    {formatBytes(latestProgress.total_bytes)})
                  </span>
                )}
              </div>
              {progressPct !== null && (
                <div
                  className="h-2 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: "var(--bg-subtle)" }}
                >
                  <div
                    className="h-full transition-all duration-200"
                    style={{ width: `${progressPct}%`, backgroundColor: "var(--accent)" }}
                  />
                </div>
              )}
              <div
                className="max-h-32 overflow-y-auto font-mono text-[11px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {events.slice(-40).map((ev, idx) => (
                  <div key={idx} className="truncate">
                    {ev.kind === "stage_changed" && `[stage] ${ev.message}`}
                    {ev.kind === "item_skipped" && `[skip] ${ev.path} (${ev.reason.kind})`}
                    {ev.kind === "log" && `[${ev.level}] ${ev.message}`}
                    {ev.kind === "transfer_progress" && `[pull] ${ev.current_item}`}
                    {ev.kind === "scan_progress" && `[scan] ${ev.current_path}`}
                  </div>
                ))}
              </div>
            </div>
          )}

          {lastRecord && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <div>
                  <span className="font-semibold">{lastRecord.run_id}</span>
                  {" · "}
                  <span>{lastRecord.destination}</span>
                  {lastRecord.verification && (
                    <span>
                      {" · "}
                      {lastRecord.verification.matched_files}/{lastRecord.verification.remote_files}{" "}
                      {t.historyMatched}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onOpenHistoryRun(lastRecord.run_id);
                }}
                className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
              >
                {t.viewInHistoryBtn}
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
