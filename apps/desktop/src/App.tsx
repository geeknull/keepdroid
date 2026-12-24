import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeftRight,
  Clock,
  Languages,
  Moon,
  Palette,
  RefreshCw,
  Settings,
  Smartphone,
  Sun,
  Wifi,
} from "lucide-react";

import { AdbSetupBanner } from "./components/AdbSetupBanner";
import {
  TransferActivityBar,
  createEmptyTelemetry,
  reduceTelemetry,
  type ActivitySession,
  type LiveTelemetry,
} from "./components/TransferActivityBar";
import { WirelessModal } from "./components/WirelessModal";
import { getTranslations } from "./i18n/translations";
import { api } from "./lib/api";
import type {
  AdbStatus,
  ColorSkin,
  DeviceInfo,
  DevicePackageHint,
  KeepDroidConfig,
  Locale,
  RunRecord,
  ThemePreference,
} from "./types/keepdroid";
import { HistoryView } from "./views/HistoryView";
import { SettingsView } from "./views/SettingsView";
import { WorkbenchView } from "./views/WorkbenchView";

type NavTab = "workspace" | "history" | "settings";

const DEFAULT_CONFIG: KeepDroidConfig = {
  locale: "zh-CN",
  adb_path: null,
  download_channel: { kind: "auto" },
  proxy_url: null,
  default_incremental_mode: { kind: "fast", mtime_tolerance_secs: 2 },
  default_verify_level: { kind: "fast_strict" },
  theme: "system",
  skin: "android",
  default_backup_dir: null,
};

function applyThemeClass(theme: ThemePreference): void {
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  const isDark = theme === "dark" || (theme === "system" && prefersDark);
  document.documentElement.classList.toggle("dark", isDark);
}

function applySkinAttribute(skin: ColorSkin): void {
  document.documentElement.dataset.skin = skin;
}

export default function App() {
  const [nav, setNav] = useState<NavTab>("workspace");
  const [lastMainNav, setLastMainNav] = useState<"workspace" | "history">("workspace");
  const [config, setConfig] = useState<KeepDroidConfig>(DEFAULT_CONFIG);
  const [adbStatus, setAdbStatus] = useState<AdbStatus | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedSerial, setSelectedSerial] = useState<string>("");
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<LiveTelemetry>(() => createEmptyTelemetry());
  const [activity, setActivity] = useState<ActivitySession | null>(null);
  const [devicePackages, setDevicePackages] = useState<ReadonlyMap<string, DevicePackageHint>>(
    () => new Map(),
  );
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
        applySkinAttribute(loaded.skin);
      })
      .catch(() => {
        applyThemeClass(DEFAULT_CONFIG.theme);
        applySkinAttribute(DEFAULT_CONFIG.skin);
      });
    void refreshAdbAndDevices();
    void refreshHistory();
  }, [refreshAdbAndDevices, refreshHistory]);

  useEffect(() => {
    applyThemeClass(config.theme);
  }, [config.theme]);

  useEffect(() => {
    applySkinAttribute(config.skin);
  }, [config.skin]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    api
      .listenCoreEvents((ev) => {
        setTelemetry((prev) => reduceTelemetry(prev, ev));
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

  const cycleSkin = async (): Promise<void> => {
    const nextSkin: ColorSkin =
      config.skin === "android" ? "blue" : config.skin === "blue" ? "mono" : "android";
    const next: KeepDroidConfig = { ...config, skin: nextSkin };
    setConfig(next);
    try {
      await api.saveConfig(next);
    } catch {
      // Ignore outside Tauri runtime.
    }
  };

  const currentSkinLabel =
    config.skin === "blue"
      ? t.skinBlue
      : config.skin === "mono"
        ? t.skinMono
        : t.skinAndroid;

  const selectedDevice = devices.find((d) => d.serial === selectedSerial) ?? null;

  useEffect(() => {
    const serial = selectedDevice?.state === "online" ? selectedDevice.serial : null;
    if (!serial) {
      setDevicePackages(new Map());
      return;
    }
    let cancelled = false;
    api
      .listDevicePackages(serial)
      .then((list) => {
        if (cancelled) return;
        const map = new Map<string, DevicePackageHint>();
        for (const item of list) {
          map.set(item.package_name.toLowerCase(), item);
        }
        setDevicePackages(map);
      })
      .catch(() => {
        if (!cancelled) setDevicePackages(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDevice?.serial, selectedDevice?.state]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden">
      {/* Slim Native macOS Top Toolbar */}
      <header
        className="flex h-12 shrink-0 items-center justify-between border-b px-4"
        style={{
          backgroundColor: "var(--bg-window)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2 px-0.5">
            <svg
              viewBox="0 0 1024 1024"
              className="h-5 w-5 shrink-0 rounded-[5px] ring-1 ring-black/10 dark:ring-white/15"
              aria-hidden="true"
            >
              <rect x="0" y="0" width="1024" height="1024" rx="224" ry="224" fill="#F2F5F8" />
              <line x1="376" y1="208" x2="426" y2="294" stroke="#14B981" strokeWidth="28" strokeLinecap="round" />
              <line x1="648" y1="208" x2="598" y2="294" stroke="#14B981" strokeWidth="28" strokeLinecap="round" />
              <path d="M 301 452 A 211 196 0 0 1 723 452 Z" fill="#14B981" />
              <circle cx="416" cy="364" r="22" fill="#FFFFFF" />
              <circle cx="608" cy="364" r="22" fill="#FFFFFF" />
              <path d="M 233 514 H 791 V 776 A 42 42 0 0 1 749 818 H 275 A 42 42 0 0 1 233 776 Z" fill="#21293C" />
              <rect x="205" y="439" width="614" height="96" rx="22" ry="22" fill="#21293C" />
              <rect x="384" y="598" width="256" height="154" rx="22" ry="22" fill="#FFFFFF" />
              <path d="M 462 676 L 496 710 L 564 642" fill="none" stroke="#14B981" strokeWidth="30" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="text-sm font-semibold tracking-tight">{t.appName}</span>
          </div>
          <div className="h-4 w-px" style={{ backgroundColor: "var(--border-hairline)" }} />

          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
            <select
              value={selectedSerial}
              onChange={(e) => {
                setSelectedSerial(e.target.value);
              }}
              className="rounded-md border px-2.5 py-1 text-[13px] outline-none"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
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
              <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                {selectedDevice.connection === "wireless_tcp"
                  ? t.connWireless
                  : selectedDevice.connection === "emulator"
                    ? t.connEmulator
                    : t.connUsb}
                {selectedDevice.android_version
                  ? ` · Android ${selectedDevice.android_version}`
                  : ""}
              </span>
            )}

            <button
              type="button"
              onClick={refreshDevices}
              className="rounded-md p-1.5 hover:bg-[var(--bg-hover)]"
              title={t.topRefreshDevices}
            >
              <RefreshCw className={`h-4 w-4 ${refreshingDevices ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setWirelessOpen(true);
            }}
            className="flex items-center gap-1.5 rounded-md border px-3 py-1 text-[13px] font-medium hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <Wifi className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
            <span>{t.topWirelessAdb}</span>
          </button>

          <button
            type="button"
            onClick={toggleLocale}
            className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[13px] hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
            title="Switch Language"
          >
            <Languages className="h-4 w-4" />
            <span>{config.locale === "zh-CN" ? "EN" : "中文"}</span>
          </button>

          <button
            type="button"
            onClick={cycleSkin}
            className="rounded-md p-1.5 hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
            title={`${t.topSwitchSkin} (${currentSkinLabel})`}
            aria-label={`${t.topSwitchSkin} (${currentSkinLabel})`}
          >
            <Palette className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="rounded-md p-1.5 hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
            title="Toggle Theme"
          >
            {config.theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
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

      {/* Main Split: Native Sidebar + Active Content */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <nav
          className="flex w-44 shrink-0 flex-col justify-between border-r p-2.5"
          style={{
            backgroundColor: "var(--bg-sidebar)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                setLastMainNav("workspace");
                setNav("workspace");
              }}
              className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium ${
                nav === "workspace"
                  ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <ArrowLeftRight className="h-4 w-4 shrink-0" />
              <span>{t.navWorkspace}</span>
              {activity?.status === "running" && (
                <span
                  className="ml-auto h-2 w-2 shrink-0 animate-pulse rounded-full"
                  style={{ backgroundColor: "var(--accent)" }}
                  title={activity.title}
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setLastMainNav("history");
                setNav("history");
                void refreshHistory();
              }}
              className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium ${
                nav === "history"
                  ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <Clock className="h-4 w-4 shrink-0" />
              <span>{t.navHistory}</span>
              {runs.length > 0 && (
                <span
                  className="ml-auto text-xs tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  {runs.length}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setNav("settings");
            }}
            className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium ${
              nav === "settings"
                ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span>{t.navSettings}</span>
          </button>
        </nav>

        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className={nav === "workspace" ? "flex min-h-0 flex-1 flex-col overflow-hidden" : "hidden"}>
            <WorkbenchView
              selectedDevice={selectedDevice}
              devicePackages={devicePackages}
              locale={config.locale}
              defaultIncremental={config.default_incremental_mode}
              defaultVerify={config.default_verify_level}
              telemetry={telemetry}
              activity={activity}
              onSetActivity={setActivity}
              onClearTelemetry={() => {
                setTelemetry(createEmptyTelemetry());
              }}
              onBackupFinished={(rec) => {
                setSelectedRunId(rec.run_id);
                void refreshHistory();
              }}
              onOpenHistoryRun={(runId) => {
                setSelectedRunId(runId);
                setLastMainNav("history");
                setNav("history");
                void refreshHistory();
              }}
              t={t}
            />
          </div>

          {nav === "history" && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <HistoryView
                runs={runs}
                selectedRunId={selectedRunId}
                onSelectRun={setSelectedRunId}
                onRefresh={refreshHistory}
                selectedDevice={selectedDevice}
                devicePackages={devicePackages}
                operationBusy={activity?.status === "running"}
                locale={config.locale}
                t={t}
              />
            </div>
          )}

          {nav === "settings" && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <SettingsView
                config={config}
                adbStatus={adbStatus}
                onConfigSaved={(next) => {
                  setConfig(next);
                }}
                onAdbUpdated={refreshAdbAndDevices}
                onClose={() => {
                  setNav(lastMainNav);
                }}
                t={t}
              />
            </div>
          )}

          {activity && (
            <TransferActivityBar
              session={activity}
              telemetry={telemetry}
              devicePackages={devicePackages}
              locale={config.locale}
              collapseSignal={nav}
              onCancel={() => {
                void api.cancelActiveOperation();
              }}
              onDismiss={() => {
                if (activity.status !== "running") {
                  setActivity(null);
                }
              }}
              onOpenReport={(runId) => {
                setSelectedRunId(runId);
                setLastMainNav("history");
                setNav("history");
                void refreshHistory();
              }}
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
