import { AlertTriangle } from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";

interface AdbSetupBannerProps {
  onOpenSettings: () => void;
  t: TranslationKeys;
}

export function AdbSetupBanner({ onOpenSettings, t }: AdbSetupBannerProps) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-800 dark:text-amber-200">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>
          <strong>{t.adbMissingTitle}</strong> · {t.adbMissingBody}
        </span>
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-700"
      >
        {t.adbOpenSetup}
      </button>
    </div>
  );
}
