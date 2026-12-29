import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Clock,
  Languages,
  Monitor,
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
type ToolbarMenu = "device" | "locale" | "skin" | "theme";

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
  const [openMenu, setOpenMenu] = useState<ToolbarMenu | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);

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
    if (config.theme !== "system" || typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (): void => {
      applyThemeClass("system");
    };
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
    };
  }, [config.theme]);

  useEffect(() => {
    applySkinAttribute(config.skin);
  }, [config.skin]);

  useEffect(() => {
    if (!openMenu) return;
    const onMouseDown = (e: MouseEvent): void => {
      if (
        headerRef.current &&
        (!(e.target instanceof Node) || !headerRef.current.contains(e.target))
      ) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (
        target?.closest("input, textarea, pre, code, [contenteditable='true'], .select-text, .select-all")
      ) {
        return;
      }
      if ((window.getSelection()?.toString() ?? "").length > 0) {
        return;
      }
      e.preventDefault();
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => {
      document.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);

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

  const persistConfigPatch = async (patch: Partial<KeepDroidConfig>): Promise<void> => {
    const next: KeepDroidConfig = { ...config, ...patch };
    setConfig(next);
    setOpenMenu(null);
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

  const currentThemeLabel =
    config.theme === "light"
      ? t.themeLight
      : config.theme === "dark"
        ? t.themeDark
        : t.themeSystem;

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
        ref={headerRef}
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
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setOpenMenu((prev) => (prev === "device" ? null : "device"));
                }}
                aria-haspopup="menu"
                aria-expanded={openMenu === "device"}
                aria-label={selectedDevice?.model ?? t.topNoDevice}
                className="flex items-center gap-2 rounded-md border px-2.5 py-1 text-[13px] outline-none transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: openMenu === "device" ? "var(--accent)" : "var(--border-strong)",
                  color: selectedDevice ? "var(--text-primary)" : "var(--text-muted)",
                }}
              >
                <Smartphone className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                {selectedDevice && (
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      selectedDevice.state === "online" ? "bg-emerald-500" : "bg-amber-500"
                    }`}
                  />
                )}
                <span className="max-w-[230px] truncate font-medium">
                  {selectedDevice
                    ? selectedDevice.model
                      ? `${selectedDevice.model} (${selectedDevice.serial})`
                      : selectedDevice.serial
                    : t.topNoDevice}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform ${
                    openMenu === "device" ? "rotate-180" : ""
                  }`}
                />
              </button>

              {openMenu === "device" && (
                <div
                  role="menu"
                  aria-label={t.topNoDevice}
                  className="absolute left-0 top-full z-50 mt-1.5 min-w-[260px] rounded-lg border py-1 shadow-lg"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  {devices.length === 0 ? (
                    <div
                      className="px-3 py-2 text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {t.topNoDevice}
                    </div>
                  ) : (
                    devices.map((d) => {
                      const active = d.serial === selectedSerial;
                      const connLabel =
                        d.connection === "wireless_tcp"
                          ? t.connWireless
                          : d.connection === "emulator"
                            ? t.connEmulator
                            : t.connUsb;
                      return (
                        <button
                          key={d.serial}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setSelectedSerial(d.serial);
                            setOpenMenu(null);
                          }}
                          className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-[var(--bg-hover)]"
                          style={{ color: active ? "var(--accent-text)" : "var(--text-primary)" }}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                d.state === "online" ? "bg-emerald-500" : "bg-amber-500"
                              }`}
                            />
                            <span className="min-w-0">
                              <span className={`block truncate ${active ? "font-medium" : ""}`}>
                                {d.model ? `${d.model} (${d.serial})` : d.serial}
                              </span>
                              <span
                                className="block truncate text-[11px]"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {connLabel}
                                {d.android_version ? ` · Android ${d.android_version}` : ""}
                              </span>
                            </span>
                          </span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>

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

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setOpenMenu(null);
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

          {/* Language Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setOpenMenu((prev) => (prev === "locale" ? null : "locale"));
              }}
              aria-haspopup="menu"
              aria-expanded={openMenu === "locale"}
              title={t.settingsLanguage}
              className={`flex items-center gap-1 rounded-md px-2 py-1.5 text-[13px] hover:bg-[var(--bg-hover)] ${
                openMenu === "locale" ? "bg-[var(--bg-hover)]" : ""
              }`}
              style={{ color: "var(--text-secondary)" }}
            >
              <Languages className="h-4 w-4" />
              <span>{config.locale === "zh-CN" ? "中文" : "EN"}</span>
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>

            {openMenu === "locale" && (
              <div
                role="menu"
                aria-label={t.settingsLanguage}
                className="absolute right-0 top-full z-50 mt-1.5 min-w-[140px] rounded-lg border py-1 shadow-lg"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
              >
                {(
                  [
                    { id: "zh-CN" as Locale, label: "简体中文" },
                    { id: "en-US" as Locale, label: "English" },
                  ]
                ).map((item) => {
                  const active = config.locale === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        if (config.locale === item.id) {
                          setOpenMenu(null);
                        } else {
                          void persistConfigPatch({ locale: item.id });
                        }
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-[var(--bg-hover)]"
                      style={{ color: active ? "var(--accent-text)" : "var(--text-primary)" }}
                    >
                      <span className={active ? "font-medium" : ""}>{item.label}</span>
                      {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Color Skin Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setOpenMenu((prev) => (prev === "skin" ? null : "skin"));
              }}
              aria-haspopup="menu"
              aria-expanded={openMenu === "skin"}
              title={`${t.settingsSkin}: ${currentSkinLabel}`}
              aria-label={t.settingsSkin}
              className={`flex items-center gap-0.5 rounded-md px-1.5 py-1.5 hover:bg-[var(--bg-hover)] ${
                openMenu === "skin" ? "bg-[var(--bg-hover)]" : ""
              }`}
              style={{ color: "var(--text-secondary)" }}
            >
              <Palette className="h-4 w-4" />
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>

            {openMenu === "skin" && (
              <div
                role="menu"
                aria-label={t.settingsSkin}
                className="absolute right-0 top-full z-50 mt-1.5 min-w-[152px] rounded-lg border py-1 shadow-lg"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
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
                ).map((item) => {
                  const active = config.skin === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        if (config.skin === item.id) {
                          setOpenMenu(null);
                        } else {
                          void persistConfigPatch({ skin: item.id });
                        }
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-[var(--bg-hover)]"
                      style={{ color: active ? "var(--accent-text)" : "var(--text-primary)" }}
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                          style={{ background: item.swatch }}
                        />
                        <span className={active ? "font-medium" : ""}>{item.label}</span>
                      </span>
                      {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Appearance (Light / Dark / System) Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setOpenMenu((prev) => (prev === "theme" ? null : "theme"));
              }}
              aria-haspopup="menu"
              aria-expanded={openMenu === "theme"}
              title={`${t.settingsTheme}: ${currentThemeLabel}`}
              aria-label={t.settingsTheme}
              className={`flex items-center gap-0.5 rounded-md px-1.5 py-1.5 hover:bg-[var(--bg-hover)] ${
                openMenu === "theme" ? "bg-[var(--bg-hover)]" : ""
              }`}
              style={{ color: "var(--text-secondary)" }}
            >
              {config.theme === "dark" ? (
                <Moon className="h-4 w-4" />
              ) : config.theme === "light" ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Monitor className="h-4 w-4" />
              )}
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>

            {openMenu === "theme" && (
              <div
                role="menu"
                aria-label={t.settingsTheme}
                className="absolute right-0 top-full z-50 mt-1.5 min-w-[144px] rounded-lg border py-1 shadow-lg"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
              >
                {(
                  [
                    { id: "system" as ThemePreference, label: t.themeSystem, icon: Monitor },
                    { id: "light" as ThemePreference, label: t.themeLight, icon: Sun },
                    { id: "dark" as ThemePreference, label: t.themeDark, icon: Moon },
                  ]
                ).map((item) => {
                  const active = config.theme === item.id;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => {
                        if (config.theme === item.id) {
                          setOpenMenu(null);
                        } else {
                          void persistConfigPatch({ theme: item.id });
                        }
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-[var(--bg-hover)]"
                      style={{ color: active ? "var(--accent-text)" : "var(--text-primary)" }}
                    >
                      <span className="flex items-center gap-2">
                        <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                        <span className={active ? "font-medium" : ""}>{item.label}</span>
                      </span>
                      {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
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
