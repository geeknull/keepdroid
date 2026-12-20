import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Download,
  FolderInput,
  Save,
  AlertCircle,
  Globe,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";
import type {
  AdbStatus,
  DownloadChannel,
  DownloadSourceInfo,
  DroidArkConfig,
  Locale,
  ThemePreference,
} from "../types/droidark";

interface SettingsViewProps {
  config: DroidArkConfig;
  adbStatus: AdbStatus | null;
  onConfigSaved: (next: DroidArkConfig) => void;
  onAdbUpdated: () => Promise<void>;
  t: TranslationKeys;
}

type ChannelKind = DownloadChannel["kind"];

export function SettingsView({
  config,
  adbStatus,
  onConfigSaved,
  onAdbUpdated,
  t,
}: SettingsViewProps) {
  const [locale, setLocale] = useState<Locale>(config.locale);
  const [theme, setTheme] = useState<ThemePreference>(config.theme);
  const [adbPath, setAdbPath] = useState(config.adb_path ?? "");
  const [channelKind, setChannelKind] = useState<ChannelKind>(config.download_channel.kind);
  const [customUrl, setCustomUrl] = useState(
    config.download_channel.kind === "custom_url" ? config.download_channel.url : "",
  );
  const [proxyUrl, setProxyUrl] = useState(config.proxy_url ?? "");
  const [candidateUrls, setCandidateUrls] = useState<DownloadSourceInfo[]>([]);

  const [installing, setInstalling] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const buildChannel = (): DownloadChannel => {
    switch (channelKind) {
      case "auto":
        return { kind: "auto" };
      case "global_official":
        return { kind: "global_official" };
      case "china_fast":
        return { kind: "china_fast" };
      case "custom_url":
        return { kind: "custom_url", url: customUrl.trim() };
    }
  };

  useEffect(() => {
    const channel: DownloadChannel =
      channelKind === "custom_url"
        ? { kind: "custom_url", url: customUrl.trim() }
        : { kind: channelKind };
    api
      .getAdbDownloadUrls(channel, locale)
      .then((urls) => {
        setCandidateUrls(urls);
      })
      .catch(() => {
        setCandidateUrls([]);
      });
  }, [channelKind, customUrl, locale]);

  const handleSave = async (): Promise<void> => {
    setFeedback(null);
    const updated: DroidArkConfig = {
      ...config,
      locale,
      theme,
      adb_path: adbPath.trim().length > 0 ? adbPath.trim() : null,
      download_channel: buildChannel(),
      proxy_url: proxyUrl.trim().length > 0 ? proxyUrl.trim() : null,
    };
    try {
      const saved = await api.saveConfig(updated);
      onConfigSaved(saved);
      await onAdbUpdated();
      setFeedback({ ok: true, text: t.settingsSaved });
    } catch (err) {
      setFeedback({ ok: false, text: errorMessage(err) });
    }
  };

  const handleInstall = async (): Promise<void> => {
    setInstalling(true);
    setFeedback(null);
    try {
      const outcome = await api.installAdb(
        buildChannel(),
        proxyUrl.trim().length > 0 ? proxyUrl.trim() : null,
        locale,
      );
      await onAdbUpdated();
      setFeedback({
        ok: true,
        text: `${outcome.version} -> ${outcome.adb_path}`,
      });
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
      setFeedback({
        ok: true,
        text: `${outcome.version} -> ${outcome.adb_path}`,
      });
    } catch (err) {
      setFeedback({ ok: false, text: errorMessage(err) });
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-4xl space-y-5">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t.settingsTitle}</h1>
          <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            {t.settingsSubtitle}
          </p>
        </div>

        {/* Appearance & Language */}
        <section
          className="space-y-4 rounded-xl border p-5"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
            <Globe className="h-3.5 w-3.5" />
            {t.settingsGeneral}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                {t.settingsLanguage}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: "zh-CN" as const, label: "简体中文" },
                    { id: "en-US" as const, label: "English" },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setLocale(item.id);
                    }}
                    className="rounded-lg border px-3 py-2 text-xs font-medium transition"
                    style={{
                      borderColor: locale === item.id ? "var(--accent)" : "var(--border-hairline)",
                      backgroundColor: locale === item.id ? "var(--accent-soft)" : "var(--bg-canvas)",
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                {t.settingsTheme}
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: "system" as const, label: t.themeSystem },
                    { id: "light" as const, label: t.themeLight },
                    { id: "dark" as const, label: t.themeDark },
                  ]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTheme(item.id);
                    }}
                    className="rounded-lg border px-2.5 py-2 text-xs font-medium transition"
                    style={{
                      borderColor: theme === item.id ? "var(--accent)" : "var(--border-hairline)",
                      backgroundColor: theme === item.id ? "var(--accent-soft)" : "var(--bg-canvas)",
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ADB Discovery & Guided China/Global Installer */}
        <section
          className="space-y-4 rounded-xl border p-5"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
            {t.settingsAdbSection}
          </div>

          <div
            className="grid gap-3 rounded-lg border p-3.5 text-xs md:grid-cols-3"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                {t.settingsAdbStatus}
              </div>
              <div className="mt-1 break-all font-mono text-[11px]">
                {adbStatus?.path ?? t.topAdbMissing}
              </div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                {t.settingsAdbSource}
              </div>
              <div className="mt-1 font-medium">{adbStatus?.source ?? "-"}</div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                {t.settingsAdbVersion}
              </div>
              <div className="mt-1">{adbStatus?.version ?? "-"}</div>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              {t.settingsAdbCustomPath}
            </label>
            <input
              type="text"
              value={adbPath}
              onChange={(e) => {
                setAdbPath(e.target.value);
              }}
              placeholder="/opt/homebrew/bin/adb"
              className="w-full rounded-lg border px-3 py-2 font-mono text-xs outline-none focus:ring-2 focus:ring-teal-500/30"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            />
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              {t.settingsChannel}
            </label>
            <div className="grid gap-2 md:grid-cols-2">
              {(
                [
                  { id: "auto" as const, label: t.channelAuto },
                  { id: "china_fast" as const, label: t.channelChina },
                  { id: "global_official" as const, label: t.channelGlobal },
                  { id: "custom_url" as const, label: t.channelCustom },
                ]
              ).map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => {
                    setChannelKind(ch.id);
                  }}
                  className="rounded-lg border px-3 py-2 text-left text-xs transition"
                  style={{
                    borderColor: channelKind === ch.id ? "var(--accent)" : "var(--border-hairline)",
                    backgroundColor:
                      channelKind === ch.id ? "var(--accent-soft)" : "var(--bg-canvas)",
                  }}
                >
                  {ch.label}
                </button>
              ))}
            </div>

            {channelKind === "custom_url" && (
              <input
                type="text"
                value={customUrl}
                onChange={(e) => {
                  setCustomUrl(e.target.value);
                }}
                placeholder={t.settingsCustomUrlPlaceholder}
                className="mt-2 w-full rounded-lg border px-3 py-2 font-mono text-xs outline-none focus:ring-2 focus:ring-teal-500/30"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              />
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              {t.settingsProxy}
            </label>
            <input
              type="text"
              value={proxyUrl}
              onChange={(e) => {
                setProxyUrl(e.target.value);
              }}
              placeholder={t.settingsProxyPlaceholder}
              className="w-full rounded-lg border px-3 py-2 font-mono text-xs outline-none focus:ring-2 focus:ring-teal-500/30"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            />
          </div>

          {candidateUrls.length > 0 && (
            <div
              className="rounded-lg border p-3 text-[11px]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <div className="mb-1 font-medium" style={{ color: "var(--text-secondary)" }}>
                {t.settingsCandidateUrls}:
              </div>
              <ul className="space-y-1 font-mono" style={{ color: "var(--text-muted)" }}>
                {candidateUrls.map((u) => (
                  <li key={u.url} className="break-all">
                    • {u.label}: {u.url}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={installing}
              onClick={handleInstall}
              className="flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Download className="h-3.5 w-3.5" />
              {installing ? t.settingsInstallingBtn : t.settingsInstallBtn}
            </button>

            <button
              type="button"
              onClick={handleImport}
              className="flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition hover:opacity-80"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <FolderInput className="h-3.5 w-3.5" />
              {t.settingsImportBtn}
            </button>
          </div>
        </section>

        {feedback && (
          <div
            className={`flex items-center gap-2 rounded-lg border p-3 text-xs ${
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

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-lg px-5 py-2 text-xs font-medium text-white transition hover:opacity-90"
            style={{ backgroundColor: "var(--accent)" }}
          >
            <Save className="h-3.5 w-3.5" />
            {t.settingsSaveBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
