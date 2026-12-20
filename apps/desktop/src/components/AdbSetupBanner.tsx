import { AlertTriangle, Download } from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";

interface AdbSetupBannerProps {
  onOpenSettings: () => void;
  t: TranslationKeys;
}

export function AdbSetupBanner({ onOpenSettings, t }: AdbSetupBannerProps) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-amber-500/30 bg-amber-500/10 px-5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
      <div className="flex items-center gap-2.5">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div>
          <span className="font-semibold">{t.adbMissingTitle}. </span>
          <span>{t.adbMissingBody}</span>
        </div>
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        className="flex shrink-0 items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-amber-700"
      >
        <Download className="h-3.5 w-3.5" />
        {t.adbOpenSetup}
      </button>
    </div>
  );
}
