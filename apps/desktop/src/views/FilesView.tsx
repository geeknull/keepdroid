import { useCallback, useEffect, useState } from "react";
import {
  ArrowUp,
  Download,
  File as FileIcon,
  Folder,
  FolderPlus,
  Link2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";
import { formatBytes, formatUnixSecs } from "../lib/format";
import type {
  DeviceInfo,
  FilePreview,
  QuickStorageRoot,
  RemoteDirEntry,
} from "../types/droidark";

interface FilesViewProps {
  selectedDevice: DeviceInfo | null;
  t: TranslationKeys;
}

export function FilesView({ selectedDevice, t }: FilesViewProps) {
  const [currentPath, setCurrentPath] = useState("/storage/emulated/0");
  const [roots, setRoots] = useState<QuickStorageRoot[]>([]);
  const [entries, setEntries] = useState<RemoteDirEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMode, setSearchMode] = useState(false);

  const [selectedEntry, setSelectedEntry] = useState<RemoteDirEntry | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const onlineSerial =
    selectedDevice && selectedDevice.state === "online" ? selectedDevice.serial : null;

  const loadDirectory = useCallback(
    async (path: string): Promise<void> => {
      if (!onlineSerial) return;
      setLoading(true);
      setErrorText(null);
      setSearchMode(false);
      try {
        const list = await api.filesListDir(onlineSerial, path);
        setEntries(list);
        setCurrentPath(path);
      } catch (err) {
        setErrorText(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [onlineSerial],
  );

  useEffect(() => {
    if (!onlineSerial) {
      setEntries([]);
      setRoots([]);
      return;
    }
    api
      .filesStorageRoots(onlineSerial)
      .then((found) => {
        setRoots(found);
      })
      .catch(() => {
        setRoots([]);
      });
    void loadDirectory("/storage/emulated/0");
  }, [onlineSerial, loadDirectory]);

  const handleGoUp = (): void => {
    if (currentPath === "/") return;
    const idx = currentPath.lastIndexOf("/");
    const parent = idx <= 0 ? "/" : currentPath.slice(0, idx);
    void loadDirectory(parent);
  };

  const handleSearch = async (): Promise<void> => {
    if (!onlineSerial || searchQuery.trim().length === 0) return;
    setLoading(true);
    setErrorText(null);
    try {
      const hits = await api.filesSearch(onlineSerial, currentPath, searchQuery.trim());
      setEntries(hits);
      setSearchMode(true);
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSelectEntry = async (entry: RemoteDirEntry): Promise<void> => {
    setSelectedEntry(entry);
    setPreview(null);
    if (!onlineSerial || entry.kind !== "file") return;
    setPreviewLoading(true);
    try {
      const res = await api.filesPreview(onlineSerial, entry.path, entry.size_bytes);
      setPreview(res);
    } catch (err) {
      setErrorText(errorMessage(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownload = async (entry: RemoteDirEntry): Promise<void> => {
    if (!onlineSerial) return;
    setErrorText(null);
    setStatusMsg(null);
    try {
      const dest =
        entry.kind === "directory"
          ? await api.pickDirectory(entry.name)
          : await api.pickSaveFile(entry.name);
      if (!dest) return;
      const finalTarget =
        entry.kind === "directory" ? `${dest}/${entry.name}` : dest;
      await api.filesDownload(
        onlineSerial,
        entry.path,
        finalTarget,
        entry.kind === "directory",
      );
      setStatusMsg(`Downloaded ${entry.name} -> ${finalTarget}`);
    } catch (err) {
      setErrorText(errorMessage(err));
    }
  };

  const handleUpload = async (): Promise<void> => {
    if (!onlineSerial) return;
    setErrorText(null);
    setStatusMsg(null);
    try {
      const src = await api.pickFile(t.filesUpload);
      if (!src) return;
      const base = src.split(/[\\/]/).pop() ?? "upload.bin";
      const target = currentPath === "/" ? `/${base}` : `${currentPath}/${base}`;
      await api.filesUpload(onlineSerial, src, target);
      setStatusMsg(`Uploaded ${base}`);
      await loadDirectory(currentPath);
    } catch (err) {
      setErrorText(errorMessage(err));
    }
  };

  const handleNewFolder = async (): Promise<void> => {
    if (!onlineSerial) return;
    const name = window.prompt(t.filesNewFolderPrompt);
    if (!name || name.trim().length === 0) return;
    setErrorText(null);
    try {
      const target =
        currentPath === "/" ? `/${name.trim()}` : `${currentPath}/${name.trim()}`;
      await api.filesMkdir(onlineSerial, target);
      await loadDirectory(currentPath);
    } catch (err) {
      setErrorText(errorMessage(err));
    }
  };

  const handleRename = async (entry: RemoteDirEntry): Promise<void> => {
    if (!onlineSerial) return;
    const nextName = window.prompt(t.filesRenamePrompt, entry.name);
    if (!nextName || nextName.trim().length === 0 || nextName.trim() === entry.name) return;
    const parentIdx = entry.path.lastIndexOf("/");
    const parent = parentIdx <= 0 ? "/" : entry.path.slice(0, parentIdx);
    const dest = parent === "/" ? `/${nextName.trim()}` : `${parent}/${nextName.trim()}`;
    setErrorText(null);
    try {
      await api.filesRename(onlineSerial, entry.path, dest);
      await loadDirectory(currentPath);
    } catch (err) {
      setErrorText(errorMessage(err));
    }
  };

  const handleDelete = async (entry: RemoteDirEntry): Promise<void> => {
    if (!onlineSerial) return;
    if (!window.confirm(`${t.filesDeleteConfirm}\n\n${entry.path}`)) return;
    setErrorText(null);
    try {
      await api.filesDelete(onlineSerial, entry.path);
      if (selectedEntry?.path === entry.path) {
        setSelectedEntry(null);
        setPreview(null);
      }
      await loadDirectory(currentPath);
    } catch (err) {
      setErrorText(errorMessage(err));
    }
  };

  const breadcrumbs =
    currentPath === "/"
      ? ["/"]
      : ["/", ...currentPath.split("/").filter((seg) => seg.length > 0)];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header & Quick Roots */}
      <div
        className="space-y-3 border-b px-6 py-4"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{t.filesTitle}</h1>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              {t.filesSubtitle}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!onlineSerial}
              onClick={handleNewFolder}
              className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-80 disabled:opacity-40"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <FolderPlus className="h-3.5 w-3.5" />
              {t.filesNewFolder}
            </button>
            <button
              type="button"
              disabled={!onlineSerial}
              onClick={handleUpload}
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Upload className="h-3.5 w-3.5" />
              {t.filesUpload}
            </button>
          </div>
        </div>

        {/* Quick Root Pills (Storage roots + outer `/` browsing) */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>
            {t.filesRootJump}:
          </span>
          {(roots.length > 0
            ? roots
            : [
                {
                  path: "/storage/emulated/0",
                  kind: "primary_emulated" as const,
                  label: "emulated/0",
                },
              ]
          ).map((r) => (
            <button
              key={r.path}
              type="button"
              disabled={!onlineSerial}
              onClick={() => loadDirectory(r.path)}
              className={`rounded-md border px-2.5 py-1 font-mono text-[11px] hover:opacity-80 disabled:opacity-40 ${
                currentPath === r.path
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                  : "border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              }`}
            >
              {r.path}
            </button>
          ))}
          <button
            type="button"
            disabled={!onlineSerial}
            onClick={() => loadDirectory("/")}
            className={`rounded-md border px-2.5 py-1 font-mono text-[11px] hover:opacity-80 disabled:opacity-40 ${
              currentPath === "/"
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--border-hairline)] bg-[var(--bg-surface)]"
            }`}
          >
            / (root)
          </button>
        </div>

        {/* Navigation Breadcrumb & Search */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!onlineSerial || currentPath === "/"}
            onClick={handleGoUp}
            className="rounded-md border p-1.5 transition hover:opacity-80 disabled:opacity-40"
            style={{ borderColor: "var(--border-hairline)" }}
            title={t.filesUp}
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!onlineSerial}
            onClick={() => loadDirectory(currentPath)}
            className="rounded-md border p-1.5 transition hover:opacity-80 disabled:opacity-40"
            style={{ borderColor: "var(--border-hairline)" }}
            title={t.filesRefresh}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>

          <div
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-lg border px-2.5 py-1.5 font-mono text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {breadcrumbs.map((seg, idx) => {
              const target =
                idx === 0 ? "/" : `/${breadcrumbs.slice(1, idx + 1).join("/")}`;
              return (
                <span key={target} className="flex items-center gap-1">
                  {idx > 1 && <span style={{ color: "var(--text-muted)" }}>/</span>}
                  <button
                    type="button"
                    onClick={() => loadDirectory(target)}
                    className="rounded px-1 hover:underline"
                  >
                    {seg}
                  </button>
                </span>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void handleSearch();
                }
              }}
              placeholder={t.filesSearchPlaceholder}
              className="w-56 rounded-lg border px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-teal-500/30"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-hairline)",
              }}
            />
            <button
              type="button"
              disabled={!onlineSerial || searchQuery.trim().length === 0}
              onClick={handleSearch}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium disabled:opacity-40"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <Search className="h-3.5 w-3.5" />
              {t.filesSearchBtn}
            </button>
            {searchMode && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  void loadDirectory(currentPath);
                }}
                className="rounded-lg border px-2.5 py-1.5 text-xs"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                {t.filesClearSearch}
              </button>
            )}
          </div>
        </div>

        {errorText && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {errorText}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            {statusMsg}
          </div>
        )}
      </div>

      {/* Main Split: File Table + Inline Preview Pane */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="min-w-0 flex-1 overflow-y-auto">
          {entries.length === 0 && !loading ? (
            <div
              className="flex h-full items-center justify-center text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              {t.filesEmptyDir}
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead
                className="sticky top-0 border-b"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-muted)",
                }}
              >
                <tr>
                  <th className="px-4 py-2 font-medium">{t.filesColName}</th>
                  <th className="w-32 whitespace-nowrap px-3 py-2 font-medium">{t.filesColPerms}</th>
                  <th className="w-24 whitespace-nowrap px-3 py-2 text-right font-medium">{t.filesColSize}</th>
                  <th className="w-40 whitespace-nowrap px-3 py-2 font-medium">{t.filesColModified}</th>
                  <th className="w-28 whitespace-nowrap px-3 py-2 text-right font-medium">{t.filesColActions}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const isSelected = selectedEntry?.path === entry.path;
                  return (
                    <tr
                      key={entry.path}
                      onClick={() => {
                        void handleSelectEntry(entry);
                      }}
                      onDoubleClick={() => {
                        if (entry.kind === "directory") {
                          void loadDirectory(entry.path);
                        }
                      }}
                      className="cursor-pointer border-b transition"
                      style={{
                        borderColor: "var(--border-hairline)",
                        backgroundColor: isSelected ? "var(--accent-soft)" : "transparent",
                      }}
                    >
                      <td className="px-4 py-2">
                        <div className="flex items-center gap-2">
                          {entry.kind === "directory" && (
                            <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                          )}
                          {entry.kind === "file" && (
                            <FileIcon
                              className="h-4 w-4 shrink-0"
                              style={{ color: "var(--text-muted)" }}
                            />
                          )}
                          {entry.kind === "symlink" && (
                            <Link2 className="h-4 w-4 shrink-0 text-sky-500" />
                          )}
                          <span className="truncate font-medium">
                            {searchMode ? entry.path : entry.name}
                          </span>
                          {entry.symlink_target && (
                            <span
                              className="truncate font-mono text-[10px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              -&gt; {entry.symlink_target}
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className="whitespace-nowrap px-3 py-2 font-mono text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {entry.permissions ?? "-"}
                      </td>
                      <td
                        className="whitespace-nowrap px-3 py-2 text-right tabular-nums"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {entry.kind === "file" ? formatBytes(entry.size_bytes) : "-"}
                      </td>
                      <td
                        className="whitespace-nowrap px-3 py-2 text-[11px] tabular-nums"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {formatUnixSecs(entry.mtime_secs)}
                      </td>
                      <td
                        className="px-3 py-2 text-right"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDownload(entry)}
                            className="rounded p-1 hover:bg-black/5 dark:hover:bg-white/10"
                            title={t.filesDownloadBtn}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRename(entry)}
                            className="rounded p-1 hover:bg-black/5 dark:hover:bg-white/10"
                            title="Rename"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(entry)}
                            className="rounded p-1 text-red-500 hover:bg-red-500/10"
                            title="Delete"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Preview Side Pane */}
        <aside
          className="flex w-80 shrink-0 flex-col border-l p-4"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-muted)" }}>
              {t.filesPreviewTitle}
            </h2>
            {selectedEntry && (
              <button
                type="button"
                onClick={() => handleDownload(selectedEntry)}
                className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                <Download className="h-3 w-3" />
                {t.filesDownloadBtn}
              </button>
            )}
          </div>

          {!selectedEntry ? (
            <div className="flex flex-1 items-center justify-center text-center text-xs" style={{ color: "var(--text-muted)" }}>
              {t.filesPreviewEmpty}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col space-y-3 overflow-y-auto text-xs">
              <div className="space-y-1">
                <div className="break-all font-medium">{selectedEntry.name}</div>
                <div className="break-all font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                  {selectedEntry.path}
                </div>
                <div className="tabular-nums text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {selectedEntry.kind === "file" ? formatBytes(selectedEntry.size_bytes) : selectedEntry.kind}
                </div>
              </div>

              {previewLoading && (
                <div style={{ color: "var(--text-muted)" }}>Loading preview...</div>
              )}

              {preview && preview.kind === "text" && (
                <pre
                  className="flex-1 overflow-auto whitespace-pre-wrap rounded-lg border p-3 font-mono text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  {preview.content}
                </pre>
              )}

              {preview && preview.kind === "data_uri" && preview.mime.startsWith("image/") && (
                <img
                  src={preview.data_uri}
                  alt={selectedEntry.name}
                  className="max-h-72 rounded-lg border object-contain"
                  style={{ borderColor: "var(--border-hairline)" }}
                />
              )}

              {preview && preview.kind === "data_uri" && preview.mime.startsWith("audio/") && (
                <audio controls src={preview.data_uri} className="w-full" />
              )}

              {preview && preview.kind === "data_uri" && preview.mime.startsWith("video/") && (
                <video controls src={preview.data_uri} className="max-h-64 w-full rounded-lg" />
              )}

              {preview && preview.kind === "too_large" && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-800 dark:text-amber-200">
                  {t.filesPreviewTooLarge} ({formatBytes(preview.size_bytes)} /{" "}
                  {formatBytes(preview.limit_bytes)})
                </div>
              )}

              {preview && preview.kind === "unsupported" && (
                <div style={{ color: "var(--text-muted)" }}>{t.filesPreviewUnsupported}</div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
