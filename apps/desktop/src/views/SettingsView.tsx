import { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderInput,
  RefreshCw,
  X,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";
import type {
  AdbStatus,
  ColorSkin,
  DownloadChannel,
  DownloadSourceInfo,
  KeepDroidConfig,
  Locale,
  ThemePreference,
} from "../types/keepdroid";

interface SettingsViewProps {
  config: KeepDroidConfig;
  adbStatus: AdbStatus | null;
  onConfigSaved: (next: KeepDroidConfig) => void;
  onAdbUpdated: () => Promise<void>;
  onClose: () => void;
  t: TranslationKeys;
}

type ChannelKind = DownloadChannel["kind"];

export function SettingsView({
  config,
  adbStatus,
  onConfigSaved,
  onAdbUpdated,
  onClose,
  t,
}: SettingsViewProps) {
  const [adbPath, setAdbPath] = useState(config.adb_path ?? "");
  const [customUrl, setCustomUrl] = useState(
    config.download_channel.kind === "custom_url" ? config.download_channel.url : "",
  );
  const [proxyUrl, setProxyUrl] = useState(config.proxy_url ?? "");
  const [candidateUrls, setCandidateUrls] = useState<DownloadSourceInfo[]>([]);
  const [adbToolsOpen, setAdbToolsOpen] = useState(!adbStatus?.available);
  const [installing, setInstalling] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const copyToClipboard = async (text: string, key: string): Promise<void> => {
    try {
      await api.copyTextToClipboard(text);
    } catch {
      try {
        await navigator.clipboard.writeText(text);
      } catch (err) {
        setFeedback({ ok: false, text: errorMessage(err) });
        return;
      }
    }
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  useEffect(() => {
    setAdbPath(config.adb_path ?? "");
    setProxyUrl(config.proxy_url ?? "");
    if (config.download_channel.kind === "custom_url") {
      setCustomUrl(config.download_channel.url);
    }
  }, [config]);

  useEffect(() => {
    if (adbStatus && !adbStatus.available) {
      setAdbToolsOpen(true);
    }
  }, [adbStatus]);

  useEffect(() => {
    api
      .getAdbDownloadUrls(config.download_channel, config.locale)
      .then((urls) => {
        setCandidateUrls(urls);
      })
      .catch(() => {
        setCandidateUrls([]);
      });
  }, [config.download_channel, config.locale]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
        (e.target as HTMLElement).blur();
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const persistPatch = async (
    patch: Partial<KeepDroidConfig>,
    refreshAdb = false,
  ): Promise<void> => {
    const next: KeepDroidConfig = { ...config, ...patch };
    onConfigSaved(next);
    setFeedback(null);
    try {
      const saved = await api.saveConfig(next);
      onConfigSaved(saved);
      if (refreshAdb) {
        await onAdbUpdated();
      }
      setSavedFlash(true);
      window.setTimeout(() => {
        setSavedFlash(false);
      }, 1400);
    } catch (err) {
      setFeedback({ ok: false, text: errorMessage(err) });
    }
  };

  const handleChannelChange = (kind: ChannelKind): void => {
    const nextChannel: DownloadChannel =
      kind === "custom_url"
        ? { kind: "custom_url", url: customUrl.trim() }
        : { kind };
    void persistPatch({ download_channel: nextChannel });
  };

  const handleCommitAdbPath = (): void => {
    const trimmed = adbPath.trim();
    const nextVal = trimmed.length > 0 ? trimmed : null;
    if (nextVal !== config.adb_path) {
      void persistPatch({ adb_path: nextVal }, true);
    }
  };

  const handleCommitProxy = (): void => {
    const trimmed = proxyUrl.trim();
    const nextVal = trimmed.length > 0 ? trimmed : null;
    if (nextVal !== config.proxy_url) {
      void persistPatch({ proxy_url: nextVal });
    }
  };

  const handleCommitCustomUrl = (): void => {
    if (config.download_channel.kind !== "custom_url") return;
    const trimmed = customUrl.trim();
    if (trimmed !== config.download_channel.url) {
      void persistPatch({ download_channel: { kind: "custom_url", url: trimmed } });
    }
  };

  const handleRecheck = async (): Promise<void> => {
    setRechecking(true);
    try {
      await onAdbUpdated();
    } finally {
      setRechecking(false);
    }
  };

  const handleInstall = async (): Promise<void> => {
    setInstalling(true);
    setFeedback(null);
    try {
      const outcome = await api.installAdb(
        config.download_channel,
        proxyUrl.trim().length > 0 ? proxyUrl.trim() : null,
        config.locale,
      );
      await onAdbUpdated();
      setFeedback({ ok: true, text: `${outcome.version} → ${outcome.adb_path}` });
    } catch (err) {
      setFeedback({ ok: false, text: errorMessage(err) });
    } finally {
      setInstalling(false);
    }
  };

  const handleImport = async (): Promise<void> => {
    setFeedback(null);
    try {
      const picked = await api.pickFile(t.settingsImportBtn);
      if (!picked) return;
      const outcome = await api.importAdb(picked);
      await onAdbUpdated();
      setFeedback({ ok: true, text: `${outcome.version} → ${outcome.adb_path}` });
    } catch (err) {
      setFeedback({ ok: false, text: errorMessage(err) });
    }
  };

  const adbReady = Boolean(adbStatus?.available);

  return (
    <div className="h-full overflow-y-auto" style={{ backgroundColor: "var(--bg-surface)" }}>
      <div
        className="flex h-11 items-center justify-between border-b px-5"
        style={{
          backgroundColor: "var(--bg-window)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            title={t.settingsCloseHint}
            className="flex items-center gap-1 rounded-md border px-2.5 py-1 text-[13px] font-medium hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t.settingsBack}</span>
          </button>
          <span className="text-sm font-semibold">{t.settingsTitle}</span>
        </div>

        <div className="flex items-center gap-2.5">
          {savedFlash && (
            <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t.settingsAutoSaved}
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            title={t.settingsCloseHint}
            aria-label={t.settingsCloseHint}
            className="rounded-md p-1.5 hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mx-auto max-w-2xl space-y-6 px-6 py-6">
        {/* General: Instant-Apply Language & Appearance */}
        <section className="space-y-2">
          <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-secondary)" }}>
            {t.settingsAppearance}
          </h2>
          <div
            className="divide-y divide-[var(--border-hairline)] rounded-lg border text-sm"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex items-center justify-between px-4 py-3">
              <span>{t.settingsLanguage}</span>
              <div
                className="flex rounded-md p-0.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                {(
                  [
                    { id: "zh-CN" as Locale, label: "简体中文" },
                    { id: "en-US" as Locale, label: "English" },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (config.locale !== item.id) {
                        void persistPatch({ locale: item.id });
                      }
                    }}
                    className={`rounded px-3 py-1 text-[13px] font-medium ${
                      config.locale === item.id
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="flex items-center justify-between px-4 py-3"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <span>{t.settingsTheme}</span>
              <div
                className="flex rounded-md p-0.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                {(
                  [
                    { id: "system" as ThemePreference, label: t.themeSystem },
                    { id: "light" as ThemePreference, label: t.themeLight },
                    { id: "dark" as ThemePreference, label: t.themeDark },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (config.theme !== item.id) {
                        void persistPatch({ theme: item.id });
                      }
                    }}
                    className={`rounded px-3 py-1 text-[13px] font-medium ${
                      config.theme === item.id
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="flex items-center justify-between px-4 py-3"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <span>{t.settingsSkin}</span>
              <div
                className="flex rounded-md p-0.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                {(
                  [
                    {
                      id: "android" as ColorSkin,
                      label: t.skinAndroid,
                      swatch: "#14B981",
                    },
                    {
                      id: "blue" as ColorSkin,
                      label: t.skinBlue,
                      swatch: "#0A84FF",
                    },
                    {
                      id: "mono" as ColorSkin,
                      label: t.skinMono,
                      swatch: "linear-gradient(135deg, #18181b 50%, #e4e4e7 50%)",
                    },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (config.skin !== item.id) {
                        void persistPatch({ skin: item.id });
                      }
                    }}
                    className={`flex items-center gap-1.5 rounded px-3 py-1 text-[13px] font-medium ${
                      config.skin === item.id
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                      style={{ background: item.swatch }}
                    />
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ADB Status + Collapsible Mirrors/Proxy/Import */}
        <section className="space-y-2">
          <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-secondary)" }}>
            {t.settingsAdb}
          </h2>
          <div
            className="divide-y divide-[var(--border-hairline)] rounded-lg border text-sm"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {/* Clean Status Row */}
            <div className="flex items-center justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      adbReady ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                  <span className="font-medium">
                    {adbReady ? t.settingsAdbReady : t.settingsAdbNotReady}
                  </span>
                  {adbStatus?.version && (
                    <span className="truncate text-[13px]" style={{ color: "var(--text-muted)" }}>
                      · {adbStatus.version}
                    </span>
                  )}
                </div>
                {adbStatus?.path && (
                  <div className="mt-1 flex items-center gap-1.5 pl-4">
                    <span
                      className="min-w-0 select-all break-all font-mono text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {adbStatus.path}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (adbStatus.path) void copyToClipboard(adbStatus.path, "adb-path");
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs hover:bg-[var(--bg-hover)]"
                      style={{ color: "var(--text-muted)" }}
                      title={t.settingsCopyPath}
                    >
                      {copiedKey === "adb-path" ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleRecheck}
                className="flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-[13px] hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? "animate-spin" : ""}`} />
                {t.settingsAdbRecheck}
              </button>
            </div>

            {/* Collapsible Advanced ADB Installation / Mirror / Proxy Row */}
            <div style={{ borderColor: "var(--border-hairline)" }}>
              <button
                type="button"
                onClick={() => {
                  setAdbToolsOpen((v) => !v);
                }}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ color: "var(--text-secondary)" }}
              >
                <span>{t.settingsAdbAdvancedToggle}</span>
                {adbToolsOpen ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
              </button>

              {adbToolsOpen && (
                <div
                  className="space-y-4 border-t px-4 py-4 text-[13px]"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <div className="flex items-center justify-between gap-4">
                    <label className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                      {t.settingsChannel}
                    </label>
                    <select
                      value={config.download_channel.kind}
                      onChange={(e) => {
                        handleChannelChange(e.target.value as ChannelKind);
                      }}
                      className="w-80 rounded border px-2.5 py-1.5 text-[13px] outline-none"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-hairline)",
                      }}
                    >
                      <option value="auto">{t.channelAuto}</option>
                      <option value="china_fast">{t.channelChina}</option>
                      <option value="global_official">{t.channelGlobal}</option>
                      <option value="custom_url">{t.channelCustom}</option>
                    </select>
                  </div>

                  {config.download_channel.kind === "custom_url" && (
                    <input
                      type="text"
                      value={customUrl}
                      onChange={(e) => {
                        setCustomUrl(e.target.value);
                      }}
                      onBlur={handleCommitCustomUrl}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCommitCustomUrl();
                      }}
                      placeholder="https://.../platform-tools-latest-darwin.zip"
                      className="w-full rounded border px-3 py-1.5 font-mono text-[13px] outline-none focus:border-[var(--accent)]"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-hairline)",
                      }}
                    />
                  )}

                  {candidateUrls.length > 0 && (
                    <div
                      className="overflow-hidden rounded-md border"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-hairline)",
                      }}
                    >
                      <div
                        className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs"
                        style={{
                          backgroundColor: "var(--bg-window)",
                          borderColor: "var(--border-hairline)",
                        }}
                      >
                        <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                          {t.settingsMirrorListTitle}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const allUrls = candidateUrls.map((u) => u.url).join("\n");
                            void copyToClipboard(allUrls, "all-mirrors");
                          }}
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium hover:bg-[var(--bg-hover)]"
                          style={{
                            color:
                              copiedKey === "all-mirrors"
                                ? undefined
                                : "var(--text-secondary)",
                          }}
                        >
                          {copiedKey === "all-mirrors" ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                              <span className="text-emerald-600 dark:text-emerald-400">
                                {t.settingsCopied}
                              </span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>{t.settingsCopyAll}</span>
                            </>
                          )}
                        </button>
                      </div>

                      <ul className="divide-y divide-[var(--border-hairline)]">
                        {candidateUrls.map((u, idx) => {
                          const itemKey = `mirror-${u.url}`;
                          const copied = copiedKey === itemKey;
                          const isPrimary = idx === 0;
                          return (
                            <li key={u.url} className="space-y-1.5 px-3 py-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span
                                    className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                      isPrimary
                                        ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                                        : ""
                                    }`}
                                    style={
                                      isPrimary
                                        ? undefined
                                        : {
                                            backgroundColor: "var(--bg-subtle)",
                                            color: "var(--text-muted)",
                                          }
                                    }
                                  >
                                    {idx + 1} ·{" "}
                                    {isPrimary ? t.settingsMirrorPrimary : t.settingsMirrorFallback}
                                  </span>
                                  <span className="truncate text-[13px] font-medium">
                                    {u.label}
                                  </span>
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void copyToClipboard(u.url, itemKey);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-hover)]"
                                    style={{
                                      backgroundColor: "var(--bg-window)",
                                      borderColor: "var(--border-hairline)",
                                      color: copied ? undefined : "var(--text-secondary)",
                                    }}
                                  >
                                    {copied ? (
                                      <>
                                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                                        <span className="text-emerald-600 dark:text-emerald-400">
                                          {t.settingsCopied}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="h-3.5 w-3.5" />
                                        <span>{t.settingsCopyUrl}</span>
                                      </>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void api.openExternalUrl(u.url);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs hover:bg-[var(--bg-hover)]"
                                    style={{
                                      backgroundColor: "var(--bg-window)",
                                      borderColor: "var(--border-hairline)",
                                      color: "var(--text-secondary)",
                                    }}
                                    title={t.settingsOpenBrowser}
                                  >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    <span>{t.settingsOpenBrowser}</span>
                                  </button>
                                </div>
                              </div>

                              <div
                                className="select-all break-all rounded px-2.5 py-1.5 font-mono text-xs leading-relaxed"
                                style={{
                                  backgroundColor: "var(--bg-window)",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                {u.url}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-4">
                    <label className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                      {t.settingsProxy}
                    </label>
                    <input
                      type="text"
                      value={proxyUrl}
                      onChange={(e) => {
                        setProxyUrl(e.target.value);
                      }}
                      onBlur={handleCommitProxy}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCommitProxy();
                      }}
                      placeholder={t.settingsProxyPlaceholder}
                      className="w-80 rounded border px-3 py-1.5 font-mono text-[13px] outline-none focus:border-[var(--accent)]"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-hairline)",
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <label className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                      {t.settingsAdbCustomPath}
                    </label>
                    <input
                      type="text"
                      value={adbPath}
                      onChange={(e) => {
                        setAdbPath(e.target.value);
                      }}
                      onBlur={handleCommitAdbPath}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleCommitAdbPath();
                      }}
                      placeholder="/opt/homebrew/bin/adb"
                      className="w-80 rounded border px-3 py-1.5 font-mono text-[13px] outline-none focus:border-[var(--accent)]"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-hairline)",
                      }}
                    />
                  </div>

                  <div className="flex items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={installing}
                      onClick={handleInstall}
                      className="flex items-center gap-1.5 rounded-md px-3.5 py-2 text-[13px] font-medium hover:opacity-90 disabled:opacity-40"
                      style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
                    >
                      <Download className="h-4 w-4" />
                      {installing ? t.settingsInstallingBtn : t.settingsInstallBtn}
                    </button>
                    <button
                      type="button"
                      onClick={handleImport}
                      className="flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-[13px] font-medium hover:bg-[var(--bg-hover)]"
                      style={{
                        backgroundColor: "var(--bg-surface)",
                        borderColor: "var(--border-strong)",
                      }}
                    >
                      <FolderInput className="h-4 w-4" />
                      {t.settingsImportBtn}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {feedback && (
          <div
            className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-[13px] ${
              feedback.ok
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span className="break-all">{feedback.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}
