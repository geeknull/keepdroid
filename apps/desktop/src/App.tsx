import { useCallback, useEffect, useState } from "react";
import {
  FolderOpen,
  HardDriveDownload,
  History,
  Languages,
  Moon,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
  Usb,
  Wifi,
} from "lucide-react";

import { AdbSetupBanner } from "./components/AdbSetupBanner";
import { WirelessModal } from "./components/WirelessModal";
import { getTranslations } from "./i18n/translations";
import { api } from "./lib/api";
import type {
  AdbStatus,
  CoreEvent,
  DeviceInfo,
  DroidArkConfig,
  Locale,
  RunRecord,
  ThemePreference,
} from "./types/droidark";
import { BackupView } from "./views/BackupView";
import { FilesView } from "./views/FilesView";
import { HistoryView } from "./views/HistoryView";
import { SettingsView } from "./views/SettingsView";

type NavTab = "backup" | "history" | "files" | "settings";

const DEFAULT_CONFIG: DroidArkConfig = {
  locale: "zh-CN",
  adb_path: null,
  download_channel: { kind: "auto" },
  proxy_url: null,
  default_incremental_mode: { kind: "fast", mtime_tolerance_secs: 2 },
  default_verify_level: { kind: "fast_strict" },
  theme: "system",
  default_backup_dir: null,
};

function applyThemeClass(theme: ThemePreference): void {
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = theme === "dark" || (theme === "system" && prefersDark);
  document.documentElement.classList.toggle("dark", isDark);
}

export default function App() {
  const [nav, setNav] = useState<NavTab>("backup");
  const [config, setConfig] = useState<DroidArkConfig>(DEFAULT_CONFIG);
  const [adbStatus, setAdbStatus] = useState<AdbStatus | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedSerial, setSelectedSerial] = useState<string>("");
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [events, setEvents] = useState<CoreEvent[]>([]);
  const [wirelessOpen, setWirelessOpen] = useState(false);
  const [refreshingDevices, setRefreshingDevices] = useState(false);

  const t = getTranslations(config.locale);

  const refreshDevices = useCallback(async (): Promise<void> => {
    setRefreshingDevices(true);
    try {
      const list = await api.listDevices();
      setDevices(list);
      setSelectedSerial((prev) => {
        if (prev && list.some((d) => d.serial === prev)) {
          return prev;
        }
        const firstOnline = list.find((d) => d.state === "online");
        return firstOnline?.serial ?? list[0]?.serial ?? "";
      });
    } catch {
      setDevices([]);
    } finally {
      setRefreshingDevices(false);
    }
  }, []);

  const refreshAdbAndDevices = useCallback(async (): Promise<void> => {
    try {
      const status = await api.getAdbStatus();
      setAdbStatus(status);
      if (status.available) {
        await refreshDevices();
      } else {
        setDevices([]);
      }
    } catch {
      setAdbStatus({
        available: false,
        path: null,
        source: null,
        version: null,
        diagnostic: null,
      });
    }
  }, [refreshDevices]);

  const refreshHistory = useCallback(async (): Promise<void> => {
    try {
      const list = await api.listHistory();
      setRuns(list);
    } catch {
      setRuns([]);
    }
  }, []);

  useEffect(() => {
    api
      .getConfig()
      .then((loaded) => {
        setConfig(loaded);
        applyThemeClass(loaded.theme);
      })
      .catch(() => {
        applyThemeClass(DEFAULT_CONFIG.theme);
      });
    void refreshAdbAndDevices();
    void refreshHistory();
  }, [refreshAdbAndDevices, refreshHistory]);

  useEffect(() => {
    applyThemeClass(config.theme);
  }, [config.theme]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    api
      .listenCoreEvents((ev) => {
        setEvents((prev) => [...prev.slice(-150), ev]);
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {
        // Non-Tauri browser preview fallback.
      });
    return () => {
      unlisten?.();
    };
  }, []);

  const toggleLocale = async (): Promise<void> => {
    const nextLocale: Locale = config.locale === "zh-CN" ? "en-US" : "zh-CN";
    const next = { ...config, locale: nextLocale };
    setConfig(next);
    try {
      await api.saveConfig(next);
    } catch {
      // Ignore outside Tauri runtime.
    }
  };

  const toggleTheme = async (): Promise<void> => {
    const isDarkNow = document.documentElement.classList.contains("dark");
    const nextTheme: ThemePreference = isDarkNow ? "light" : "dark";
    const next = { ...config, theme: nextTheme };
    setConfig(next);
    try {
      await api.saveConfig(next);
    } catch {
      // Ignore outside Tauri runtime.
    }
  };

  const selectedDevice = devices.find((d) => d.serial === selectedSerial) ?? null;

  const navItems: { id: NavTab; label: string; icon: typeof HardDriveDownload }[] = [
    { id: "backup", label: t.navBackup, icon: HardDriveDownload },
    { id: "history", label: t.navHistory, icon: History },
    { id: "files", label: t.navFiles, icon: FolderOpen },
    { id: "settings", label: t.navSettings, icon: Settings },
  ];

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden">
      {/* Top Status & Device Bar */}
      <header
        className="flex h-13 shrink-0 items-center justify-between border-b px-4"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div
              className="flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold text-white"
              style={{ backgroundColor: "var(--accent)" }}
            >
              DA
            </div>
            <div>
              <div className="text-sm font-semibold leading-tight">{t.appName}</div>
              <div className="text-[10px]" style={{ color: "var(--text-muted)" }}>
                {t.appSubtitle}
              </div>
            </div>
          </div>

          <div className="mx-1 h-5 w-px" style={{ backgroundColor: "var(--border-hairline)" }} />

          {/* Device Picker */}
          <div className="flex items-center gap-1.5">
            <Smartphone className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
            <select
              value={selectedSerial}
              onChange={(e) => {
                setSelectedSerial(e.target.value);
              }}
              className="rounded-md border px-2.5 py-1 text-xs outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              {devices.length === 0 ? (
                <option value="">{t.topNoDevice}</option>
              ) : (
                devices.map((d) => (
                  <option key={d.serial} value={d.serial}>
                    {d.model ? `${d.model} (${d.serial})` : d.serial}
                  </option>
                ))
              )}
            </select>

            {selectedDevice && (
              <span
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent-text)",
                }}
              >
                {selectedDevice.connection === "wireless_tcp" ? (
                  <Wifi className="h-3 w-3" />
                ) : (
                  <Usb className="h-3 w-3" />
                )}
                {selectedDevice.connection === "wireless_tcp"
                  ? t.connWireless
                  : selectedDevice.connection === "emulator"
                    ? t.connEmulator
                    : t.connUsb}
                {selectedDevice.android_version ? ` · Android ${selectedDevice.android_version}` : ""}
              </span>
            )}

            <button
              type="button"
              onClick={refreshDevices}
              className="rounded-md border p-1.5 transition hover:opacity-80"
              style={{ borderColor: "var(--border-hairline)" }}
              title={t.topRefreshDevices}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingDevices ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setWirelessOpen(true);
            }}
            className="flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <Wifi className="h-3.5 w-3.5" style={{ color: "var(--accent-text)" }} />
            {t.topWirelessAdb}
          </button>

          <button
            type="button"
            onClick={() => {
              setNav("settings");
            }}
            className={`rounded-md px-2 py-1 text-[11px] font-medium ${
              adbStatus?.available
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
            }`}
          >
            {adbStatus?.available ? t.topAdbReady : t.topAdbMissing}
          </button>

          <button
            type="button"
            onClick={toggleLocale}
            className="flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition hover:opacity-80"
            style={{ borderColor: "var(--border-hairline)" }}
            title="Switch Language"
          >
            <Languages className="h-3.5 w-3.5" />
            {config.locale === "zh-CN" ? "EN" : "中文"}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="rounded-md border p-1.5 transition hover:opacity-80"
            style={{ borderColor: "var(--border-hairline)" }}
            title="Toggle Theme"
          >
            {config.theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
        </div>
      </header>

      {adbStatus && !adbStatus.available && (
        <AdbSetupBanner
          onOpenSettings={() => {
            setNav("settings");
          }}
          t={t}
        />
      )}

      {/* Body: Left Rail + Active View */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <nav
          className="flex w-48 shrink-0 flex-col justify-between border-r p-3"
          style={{
            backgroundColor: "var(--bg-sidebar)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = nav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setNav(item.id);
                    if (item.id === "history") {
                      void refreshHistory();
                    }
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition"
                  style={
                    active
                      ? {
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent-text)",
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                  {item.id === "history" && runs.length > 0 && (
                    <span
                      className="ml-auto rounded-full px-1.5 py-0.5 text-[10px] tabular-nums"
                      style={{ backgroundColor: "var(--bg-surface)" }}
                    >
                      {runs.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="px-2 text-[10px]" style={{ color: "var(--text-muted)" }}>
            DroidArk v0.1.0
          </div>
        </nav>

        <div className="min-w-0 flex-1 overflow-hidden">
          {nav === "backup" && (
            <BackupView
              selectedDevice={selectedDevice}
              locale={config.locale}
              defaultBackupDir={config.default_backup_dir}
              defaultIncremental={config.default_incremental_mode}
              defaultVerify={config.default_verify_level}
              events={events}
              onClearEvents={() => {
                setEvents([]);
              }}
              onBackupFinished={(rec) => {
                setSelectedRunId(rec.run_id);
                void refreshHistory();
              }}
              onOpenHistoryRun={(runId) => {
                setSelectedRunId(runId);
                setNav("history");
                void refreshHistory();
              }}
              t={t}
            />
          )}

          {nav === "history" && (
            <HistoryView
              runs={runs}
              selectedRunId={selectedRunId}
              onSelectRun={setSelectedRunId}
              onRefresh={refreshHistory}
              selectedDevice={selectedDevice}
              locale={config.locale}
              t={t}
            />
          )}

          {nav === "files" && <FilesView selectedDevice={selectedDevice} t={t} />}

          {nav === "settings" && (
            <SettingsView
              config={config}
              adbStatus={adbStatus}
              onConfigSaved={(next) => {
                setConfig(next);
              }}
              onAdbUpdated={refreshAdbAndDevices}
              t={t}
            />
          )}
        </div>
      </div>

      <WirelessModal
        open={wirelessOpen}
        onClose={() => {
          setWirelessOpen(false);
        }}
        onConnected={refreshDevices}
        t={t}
      />
    </div>
  );
}
