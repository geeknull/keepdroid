import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  Eye,
  File as FileIcon,
  Folder,
  FolderOpen,
  RefreshCw,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { getAndroidDirectoryTip } from "../lib/androidDirGuide";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatUnixSecs } from "../lib/format";
import { useResizableColumns } from "../lib/useResizableColumns";
import type { DevicePackageHint, LocalDirEntry, Locale } from "../types/keepdroid";
import { ColumnResizeHandle } from "./ColumnResizeHandle";
import { DirectoryBadgeTip } from "./DirectoryBadgeTip";

interface ReadOnlyArchiveBrowserProps {
  /** Root directory on host disk acting as the upper navigation boundary. */
  rootLocalPath: string;
  /** Initial directory on host disk to display (must equal or live under `rootLocalPath`). */
  initialLocalPath: string;
  /**
   * Optional Android path prefix prepended when mapping paths relative to `rootLocalPath` back
   * into logical Android POSIX paths for unified `DirectoryBadgeTip` lookup.
   * Empty string `""` maps `<root>/storage/emulated/0/DCIM` -> `/storage/emulated/0/DCIM`.
   */
  logicalRootPrefix?: string;
  /** Set `true` when opening a folder already known to have 0 files (may not exist on disk). */
  knownEmpty?: boolean;
  /** Optional label for the root breadcrumb segment. */
  rootLabel?: string;
  /** Optional back button callback (used inside `TransferActivityBar` to return to the queue). */
  onBackToQueue?: () => void;
  /** Optional on-device package map for resolving `Android/data/<pkg>` app names. */
  devicePackages?: ReadonlyMap<string, DevicePackageHint>;
  locale: Locale;
  t: TranslationKeys;
}

function normalizePosix(p: string): string {
  const cleaned = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return cleaned.length === 0 ? "/" : cleaned;
}

function computeLogicalAndroidPath(
  localPath: string,
  rootLocalPath: string,
  logicalRootPrefix: string,
): string {
  const normLocal = normalizePosix(localPath);
  const normRoot = normalizePosix(rootLocalPath);
  const prefix = logicalRootPrefix ? normalizePosix(logicalRootPrefix) : "";

  let rel = "";
  if (normLocal === normRoot) {
    rel = "";
  } else if (normLocal.startsWith(`${normRoot}/`)) {
    rel = normLocal.slice(normRoot.length + 1);
  } else {
    rel = normLocal.replace(/^\/+/, "");
  }

  if (!rel) {
    return prefix || "/";
  }
  if (!prefix || prefix === "/") {
    return `/${rel}`;
  }
  return `${prefix}/${rel}`;
}

/**
 * Strictly read-only directory browser sharing the exact table layout and `DirectoryBadgeTip`
 * styling of the phone file browser, used to inspect backed-up folders from transfer results
 * and history records without risking accidental modification.
 */
export function ReadOnlyArchiveBrowser({
  rootLocalPath,
  initialLocalPath,
  logicalRootPrefix = "",
  knownEmpty = false,
  rootLabel,
  onBackToQueue,
  devicePackages,
  locale,
  t,
}: ReadOnlyArchiveBrowserProps) {
  const {
    widths: colWidths,
    draggingCol,
    startResize,
    moveResize,
    endResize,
    resetCol,
  } = useResizableColumns("keepdroid.cols.readonly", { sizeWidth: 96, modifiedWidth: 162 });
  const normRoot = useMemo(() => normalizePosix(rootLocalPath), [rootLocalPath]);
  const normInitial = useMemo(() => normalizePosix(initialLocalPath), [initialLocalPath]);

  const [currentPath, setCurrentPath] = useState<string>(normInitial);
  const [entries, setEntries] = useState<LocalDirEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [emptyNotOnDisk, setEmptyNotOnDisk] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    setCurrentPath(normInitial);
  }, [normInitial, normRoot]);

  const loadDirectory = useCallback(
    async (target: string) => {
      setLoading(true);
      setErrorText(null);
      setEmptyNotOnDisk(false);
      try {
        const snap = await api.localListDir(target, true);
        setEntries(snap.entries);
      } catch (err) {
        const msg = errorMessage(err);
        if (knownEmpty && target === normInitial && msg.includes("does not exist")) {
          setEntries([]);
          setEmptyNotOnDisk(true);
        } else {
          setEntries([]);
          setErrorText(msg);
        }
      } finally {
        setLoading(false);
      }
    },
    [knownEmpty, normInitial],
  );

  useEffect(() => {
    void loadDirectory(currentPath);
  }, [currentPath, loadDirectory]);

  const relativeSegments = useMemo(() => {
    if (currentPath === normRoot) return [];
    if (currentPath.startsWith(`${normRoot}/`)) {
      return currentPath.slice(normRoot.length + 1).split("/").filter(Boolean);
    }
    return [];
  }, [currentPath, normRoot]);

  const atRoot = currentPath === normRoot;

  const navigateUp = () => {
    if (atRoot) return;
    if (relativeSegments.length <= 1) {
      setCurrentPath(normRoot);
      return;
    }
    setCurrentPath(`${normRoot}/${relativeSegments.slice(0, -1).join("/")}`);
  };

  const openInFinderPath = emptyNotOnDisk ? normRoot : currentPath;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Read-Only Navigation & Breadcrumb Strip */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b pb-2"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto text-xs">
          {onBackToQueue && (
            <button
              type="button"
              onClick={onBackToQueue}
              className="flex shrink-0 items-center gap-1 rounded border px-2 py-1 font-medium hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: "var(--bg-window)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t.actBackToQueue}</span>
            </button>
          )}

          <span
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-subtle)",
              color: "var(--text-secondary)",
            }}
            title={t.actReadOnlyHint}
          >
            <Eye className="h-3 w-3" />
            <span>{t.actReadOnlyBadge}</span>
          </span>

          <button
            type="button"
            disabled={atRoot}
            onClick={navigateUp}
            className="shrink-0 rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-30"
            title={t.actUp}
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              setCurrentPath(normRoot);
            }}
            className="shrink-0 rounded px-1.5 py-0.5 font-mono hover:bg-[var(--bg-hover)]"
            style={{
              color: atRoot ? "var(--text-primary)" : "var(--text-muted)",
              fontWeight: atRoot ? 600 : 400,
            }}
          >
            {rootLabel ?? normRoot.split("/").pop() ?? "/"}
          </button>

          {relativeSegments.map((seg, idx) => {
            const target = `${normRoot}/${relativeSegments.slice(0, idx + 1).join("/")}`;
            const isLast = idx === relativeSegments.length - 1;
            return (
              <span key={target} className="flex shrink-0 items-center gap-0.5 font-mono">
                <ChevronRight className="h-3 w-3" style={{ color: "var(--text-muted)" }} />
                <button
                  type="button"
                  onClick={() => {
                    setCurrentPath(target);
                  }}
                  className="rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)]"
                  style={{
                    color: isLast ? "var(--text-primary)" : "var(--text-muted)",
                    fontWeight: isLast ? 600 : 400,
                  }}
                >
                  {seg}
                </button>
              </span>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              void loadDirectory(currentPath);
            }}
            className="rounded p-1 hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
            title={t.actRefresh}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => {
              void api.localOpenInFileManager(openInFinderPath);
            }}
            className="rounded p-1 hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
            title={t.computerOpenFinder}
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* File Table matching Phone File Browser Layout & Unified Tip Styling */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && entries.length === 0 ? (
          <div className="py-6 text-center text-[13px]" style={{ color: "var(--text-muted)" }}>
            {t.actReadOnlyLoading}
          </div>
        ) : errorText ? (
          <div className="py-4 text-xs text-red-500">{errorText}</div>
        ) : emptyNotOnDisk || entries.length === 0 ? (
          <div className="py-6 text-center text-[13px]" style={{ color: "var(--text-muted)" }}>
            {t.actReadOnlyEmpty}
          </div>
        ) : (
          <table className="w-full table-fixed border-collapse text-left text-[13px]">
            <thead
              className="sticky top-0 z-10 border-b text-xs"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-muted)",
              }}
            >
              <tr>
                <th className="px-2 py-1.5 font-medium">{t.colName}</th>
                <th
                  className="relative whitespace-nowrap px-2 py-1.5 text-right font-medium"
                  style={{ width: `${colWidths.sizeWidth}px` }}
                >
                  <ColumnResizeHandle
                    active={draggingCol === "size"}
                    title={t.colResizeHint}
                    onPointerDown={(e) => {
                      startResize("size", e);
                    }}
                    onPointerMove={moveResize}
                    onPointerUp={endResize}
                    onDoubleClick={() => {
                      resetCol("size");
                    }}
                  />
                  {t.colSize}
                </th>
                <th
                  className="relative whitespace-nowrap px-2 py-1.5 font-medium"
                  style={{ width: `${colWidths.modifiedWidth}px` }}
                >
                  <ColumnResizeHandle
                    active={draggingCol === "modified"}
                    title={t.colResizeHint}
                    onPointerDown={(e) => {
                      startResize("modified", e);
                    }}
                    onPointerMove={moveResize}
                    onPointerUp={endResize}
                    onDoubleClick={() => {
                      resetCol("modified");
                    }}
                  />
                  {t.colModified}
                </th>
                <th className="w-8 py-1.5" />
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const logicalPath = computeLogicalAndroidPath(
                  entry.path,
                  normRoot,
                  logicalRootPrefix,
                );
                const dirTip = entry.is_dir
                  ? getAndroidDirectoryTip(logicalPath, entry.name, locale, devicePackages)
                  : null;
                return (
                  <tr
                    key={entry.path}
                    onDoubleClick={() => {
                      if (entry.is_dir) {
                        setCurrentPath(normalizePosix(entry.path));
                      }
                    }}
                    className={`group border-b hover:bg-[var(--bg-hover)] ${
                      entry.is_dir ? "cursor-pointer" : "cursor-default"
                    }`}
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    <td
                      className="max-w-0 truncate px-2 py-2"
                      title={dirTip?.detail ?? entry.path}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {entry.is_dir ? (
                          <Folder
                            className="h-4 w-4 shrink-0"
                            style={{ color: "var(--folder-icon)" }}
                          />
                        ) : (
                          <FileIcon
                            className="h-4 w-4 shrink-0"
                            style={{ color: "var(--text-muted)" }}
                          />
                        )}
                        {entry.is_dir ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCurrentPath(normalizePosix(entry.path));
                            }}
                            className="min-w-0 shrink truncate text-left font-medium hover:underline"
                          >
                            {entry.name}
                          </button>
                        ) : (
                          <span className="truncate font-medium">{entry.name}</span>
                        )}
                        {entry.is_dir && (
                          <DirectoryBadgeTip
                            remotePath={logicalPath}
                            entryName={entry.name}
                            locale={locale}
                            devicePackages={devicePackages}
                          />
                        )}
                      </div>
                    </td>
                    <td
                      className="whitespace-nowrap px-2 py-2 text-right tabular-nums"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {entry.is_dir ? "—" : formatBytes(entry.size_bytes)}
                    </td>
                    <td
                      className="whitespace-nowrap px-2 py-2 tabular-nums"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatUnixSecs(entry.mtime_secs)}
                    </td>
                    <td className="px-1 py-2 text-right">
                      {entry.is_dir && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCurrentPath(normalizePosix(entry.path));
                          }}
                          className="rounded p-0.5 opacity-40 hover:bg-[var(--bg-subtle)] group-hover:opacity-100"
                          style={{ color: "var(--text-muted)" }}
                          title={t.actBrowseReadOnly}
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Subtle Read-Only Footer Strip */}
      <div
        className="flex shrink-0 items-center justify-between gap-3 border-t pt-1.5 text-xs"
        style={{
          borderColor: "var(--border-hairline)",
          color: "var(--text-muted)",
        }}
      >
        <span className="shrink-0 tabular-nums">
          {entries.length} {t.dockItemsCount} · {t.actReadOnlyBadge}
        </span>
        <span className="min-w-0 truncate font-mono" title={currentPath}>
          {currentPath}
        </span>
      </div>
    </div>
  );
}
