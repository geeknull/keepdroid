import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Download, FolderInput } from "lucide-react";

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

  return (
    <div
      className="h-full overflow-y-auto"
      style={{ backgroundColor: "var(--bg-surface)" }}
    >
      <div
        className="flex h-10 items-center justify-between border-b px-5"
        style={{
          backgroundColor: "var(--bg-window)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <span className="text-xs font-semibold">{t.settingsTitle}</span>
        <button
          type="button"
          onClick={handleSave}
          className="rounded-md px-3 py-1 text-xs font-medium text-white hover:opacity-90"
          style={{ backgroundColor: "var(--accent)" }}
        >
          {t.settingsSaveBtn}
        </button>
      </div>

      <div className="mx-auto max-w-2xl space-y-6 px-6 py-6">
        {/* General */}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
            {t.settingsAppearance}
          </h2>
          <div
            className="divide-y rounded-lg border"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex items-center justify-between px-4 py-2.5 text-xs">
              <span>{t.settingsLanguage}</span>
              <div
                className="flex rounded-md p-0.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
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
                    className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                      locale === item.id
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="flex items-center justify-between px-4 py-2.5 text-xs"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <span>{t.settingsTheme}</span>
              <div
                className="flex rounded-md p-0.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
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
                    className={`rounded px-2.5 py-1 text-[11px] font-medium ${
                      theme === item.id
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ADB */}
        <section className="space-y-2">
          <h2 className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
            {t.settingsAdb}
          </h2>
          <div
            className="divide-y rounded-lg border text-xs"
            style={{
              backgroundColor: "var(--bg-window)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex items-center justify-between gap-4 px-4 py-2.5">
              <span className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                {t.settingsAdbBinary}
              </span>
              <span className="truncate font-mono text-[11px]">
                {adbStatus?.path ?? t.topAdbMissing}
                {adbStatus?.source ? ` (${adbStatus.source})` : ""}
              </span>
            </div>

            <div
              className="flex items-center justify-between gap-4 px-4 py-2.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <span className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                {t.settingsAdbVersion}
              </span>
              <span className="truncate text-[11px]">{adbStatus?.version ?? "—"}</span>
            </div>

            <div
              className="flex items-center justify-between gap-4 px-4 py-2.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <label className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                {t.settingsAdbCustomPath}
              </label>
              <input
                type="text"
                value={adbPath}
                onChange={(e) => {
                  setAdbPath(e.target.value);
                }}
                placeholder="/opt/homebrew/bin/adb"
                className="w-72 rounded border px-2.5 py-1 font-mono text-[11px] outline-none focus:border-[var(--accent)]"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-hairline)",
                }}
              />
            </div>

            <div
              className="space-y-2 px-4 py-3"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="flex items-center justify-between gap-4">
                <label className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                  {t.settingsChannel}
                </label>
                <select
                  value={channelKind}
                  onChange={(e) => {
                    setChannelKind(e.target.value as ChannelKind);
                  }}
                  className="w-72 rounded border px-2 py-1 text-xs outline-none"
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

              {channelKind === "custom_url" && (
                <input
                  type="text"
                  value={customUrl}
                  onChange={(e) => {
                    setCustomUrl(e.target.value);
                  }}
                  placeholder="https://.../platform-tools-latest-darwin.zip"
                  className="w-full rounded border px-2.5 py-1 font-mono text-[11px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-hairline)",
                  }}
                />
              )}

              {candidateUrls.length > 0 && (
                <ul className="space-y-0.5 pt-1 font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                  {candidateUrls.map((u) => (
                    <li key={u.url} className="truncate">
                      {u.label}: {u.url}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div
              className="flex items-center justify-between gap-4 px-4 py-2.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <label className="shrink-0" style={{ color: "var(--text-secondary)" }}>
                {t.settingsProxy}
              </label>
              <input
                type="text"
                value={proxyUrl}
                onChange={(e) => {
                  setProxyUrl(e.target.value);
                }}
                placeholder={t.settingsProxyPlaceholder}
                className="w-72 rounded border px-2.5 py-1 font-mono text-[11px] outline-none focus:border-[var(--accent)]"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-hairline)",
                }}
              />
            </div>

            <div
              className="flex items-center gap-2 px-4 py-3"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <button
                type="button"
                disabled={installing}
                onClick={handleInstall}
                className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                <Download className="h-3.5 w-3.5" />
                {installing ? t.settingsInstallingBtn : t.settingsInstallBtn}
              </button>
              <button
                type="button"
                onClick={handleImport}
                className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
              >
                <FolderInput className="h-3.5 w-3.5" />
                {t.settingsImportBtn}
              </button>
            </div>
          </div>
        </section>

        {feedback && (
          <div
            className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
              feedback.ok
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            )}
            <span className="break-all">{feedback.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}
