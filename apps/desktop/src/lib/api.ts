import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";

import type {
  AdbStatus,
  BackupRequest,
  BatchDownloadItem,
  BatchTransferSummary,
  CoreEvent,
  DeviceInfo,
  DevicePackageHint,
  DownloadChannel,
  DownloadSourceInfo,
  KeepDroidConfig,
  FilePreview,
  InstallOutcome,
  LocalDirSnapshot,
  LocalQuickPaths,
  Locale,
  QuickStorageRoot,
  RemoteDirEntry,
  RunRecord,
  ScanReport,
  ScanScope,
  VerifyRequest,
} from "../types/keepdroid";

export const api = {
  getConfig: (): Promise<KeepDroidConfig> => invoke<KeepDroidConfig>("get_config"),

  saveConfig: (config: KeepDroidConfig): Promise<KeepDroidConfig> =>
    invoke<KeepDroidConfig>("save_config", { config }),

  getAdbStatus: (): Promise<AdbStatus> => invoke<AdbStatus>("get_adb_status"),

  getAdbDownloadUrls: (
    channel: DownloadChannel,
    locale: Locale,
  ): Promise<DownloadSourceInfo[]> =>
    invoke<DownloadSourceInfo[]>("get_adb_download_urls", { channel, locale }),

  installAdb: (
    channel: DownloadChannel,
    proxyUrl: string | null,
    locale: Locale,
  ): Promise<InstallOutcome> =>
    invoke<InstallOutcome>("install_adb", { channel, proxyUrl, locale }),

  importAdb: (path: string): Promise<InstallOutcome> =>
    invoke<InstallOutcome>("import_adb", { path }),

  listDevices: (): Promise<DeviceInfo[]> => invoke<DeviceInfo[]>("list_devices"),

  wirelessPair: (endpoint: string, code: string): Promise<string> =>
    invoke<string>("wireless_pair", { endpoint, code }),

  wirelessConnect: (endpoint: string): Promise<string> =>
    invoke<string>("wireless_connect", { endpoint }),

  wirelessDisconnect: (endpoint: string): Promise<string> =>
    invoke<string>("wireless_disconnect", { endpoint }),

  scanDevice: (
    serial: string,
    scope: ScanScope,
    locale: Locale,
  ): Promise<ScanReport> =>
    invoke<ScanReport>("scan_device_cmd", { serial, scope, locale }),

  startBackup: (request: BackupRequest): Promise<RunRecord> =>
    invoke<RunRecord>("start_backup_cmd", { request }),

  cancelActiveOperation: (): Promise<boolean> =>
    invoke<boolean>("cancel_active_operation"),

  runVerify: (request: VerifyRequest): Promise<RunRecord> =>
    invoke<RunRecord>("run_verify_cmd", { request }),

  listHistory: (): Promise<RunRecord[]> => invoke<RunRecord[]>("list_history_cmd"),

  getHistoryReport: (runId: string, locale: Locale): Promise<string> =>
    invoke<string>("get_history_report_cmd", { runId, locale }),

  deleteHistoryRun: async (runId: string): Promise<void> => {
    await invoke("delete_history_run_cmd", { runId });
  },

  listDevicePackages: (serial: string): Promise<DevicePackageHint[]> =>
    invoke<DevicePackageHint[]>("list_device_packages", { serial }),

  filesStorageRoots: (serial: string): Promise<QuickStorageRoot[]> =>
    invoke<QuickStorageRoot[]>("files_storage_roots", { serial }),

  filesListDir: (serial: string, path: string): Promise<RemoteDirEntry[]> =>
    invoke<RemoteDirEntry[]>("files_list_dir", { serial, path }),

  filesSearch: (
    serial: string,
    root: string,
    query: string,
  ): Promise<RemoteDirEntry[]> =>
    invoke<RemoteDirEntry[]>("files_search", { serial, root, query }),

  filesDownload: async (
    serial: string,
    remote: string,
    localDest: string,
    isDir: boolean,
  ): Promise<void> => {
    await invoke("files_download", { serial, remote, localDest, isDir });
  },

  filesDownloadBatch: (
    serial: string,
    items: BatchDownloadItem[],
    localDestDir: string,
    locale: Locale,
  ): Promise<BatchTransferSummary> =>
    invoke<BatchTransferSummary>("files_download_batch", {
      serial,
      items,
      localDestDir,
      locale,
    }),

  filesUpload: async (
    serial: string,
    localSrc: string,
    remoteDest: string,
  ): Promise<void> => {
    await invoke("files_upload", { serial, localSrc, remoteDest });
  },

  filesUploadBatch: (
    serial: string,
    localPaths: string[],
    remoteDestDir: string,
    locale: Locale,
  ): Promise<BatchTransferSummary> =>
    invoke<BatchTransferSummary>("files_upload_batch", {
      serial,
      localPaths,
      remoteDestDir,
      locale,
    }),

  filesMkdir: async (serial: string, remoteDir: string): Promise<void> => {
    await invoke("files_mkdir", { serial, remoteDir });
  },

  filesRename: async (serial: string, from: string, to: string): Promise<void> => {
    await invoke("files_rename", { serial, from, to });
  },

  filesDelete: async (serial: string, target: string): Promise<void> => {
    await invoke("files_delete", { serial, target });
  },

  filesPreview: (
    serial: string,
    remoteFile: string,
    knownSizeBytes: number,
  ): Promise<FilePreview> =>
    invoke<FilePreview>("files_preview", { serial, remoteFile, knownSizeBytes }),

  localQuickPaths: (): Promise<LocalQuickPaths> =>
    invoke<LocalQuickPaths>("local_quick_paths"),

  localListDir: (path: string, includeHidden?: boolean): Promise<LocalDirSnapshot> =>
    invoke<LocalDirSnapshot>("local_list_dir", {
      path,
      includeHidden: includeHidden ?? false,
    }),

  localMkdir: async (path: string): Promise<void> => {
    await invoke("local_mkdir", { path });
  },

  localRename: async (from: string, to: string): Promise<void> => {
    await invoke("local_rename", { from, to });
  },

  localOpenInFileManager: async (path: string): Promise<void> => {
    await invoke("local_open_in_file_manager", { path });
  },

  copyTextToClipboard: async (text: string): Promise<void> => {
    await invoke("copy_text_to_clipboard", { text });
  },

  openExternalUrl: async (url: string): Promise<void> => {
    await invoke("open_external_url", { url });
  },

  listenCoreEvents: (handler: (event: CoreEvent) => void): Promise<UnlistenFn> =>
    listen<CoreEvent>("keepdroid://event", (ev) => {
      handler(ev.payload);
    }),

  pickDirectory: async (title?: string): Promise<string | null> => {
    const selected = await open({ directory: true, multiple: false, title });
    return typeof selected === "string" ? selected : null;
  },

  pickFile: async (title?: string): Promise<string | null> => {
    const selected = await open({ directory: false, multiple: false, title });
    return typeof selected === "string" ? selected : null;
  },

  pickSaveFile: async (defaultPath?: string): Promise<string | null> => {
    const selected = await save({ defaultPath });
    return typeof selected === "string" ? selected : null;
  },
};

export function errorMessage(err: unknown): string {
  if (typeof err === "string") {
    return err;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}
