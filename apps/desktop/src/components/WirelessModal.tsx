import { useState } from "react";
import { AlertCircle, CheckCircle2, Wifi, X } from "lucide-react";

import type { TranslationKeys } from "../i18n/translations";
import { api, errorMessage } from "../lib/api";

interface WirelessModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: () => Promise<void>;
  t: TranslationKeys;
}

export function WirelessModal({ open, onClose, onConnected, t }: WirelessModalProps) {
  const [tab, setTab] = useState<"connect" | "pair">("connect");
  const [endpoint, setEndpoint] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (!open) {
    return null;
  }

  const handleAction = async (): Promise<void> => {
    setBusy(true);
    setFeedback(null);
    try {
      const msg =
        tab === "pair"
          ? await api.wirelessPair(endpoint.trim(), code.trim())
          : await api.wirelessConnect(endpoint.trim());
      setFeedback({ ok: true, text: msg });
      await onConnected();
    } catch (err) {
      setFeedback({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (): Promise<void> => {
    setBusy(true);
    setFeedback(null);
    try {
      const msg = await api.wirelessDisconnect(endpoint.trim());
      setFeedback({ ok: true, text: msg });
      await onConnected();
    } catch (err) {
      setFeedback({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-md rounded-xl border shadow-2xl"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-strong)",
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-[var(--accent-text)]" />
            <h2 className="text-[15px] font-semibold">{t.wirelessTitle}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 hover:bg-[var(--bg-hover)]"
            aria-label={t.wirelessClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-[13px]">
          <p style={{ color: "var(--text-secondary)" }}>{t.wirelessDesc}</p>

          <div
            className="grid grid-cols-2 rounded-md p-0.5"
            style={{ backgroundColor: "var(--bg-subtle)" }}
          >
            {(["connect", "pair"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  setTab(mode);
                  setFeedback(null);
                }}
                className={`rounded py-1.5 text-[13px] font-medium ${
                  tab === mode
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-muted)]"
                }`}
              >
                {mode === "connect" ? t.wirelessTabConnect : t.wirelessTabPair}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            <div>
              <label
                className="mb-1 block text-[13px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t.wirelessEndpointLabel}
              </label>
              <input
                type="text"
                value={endpoint}
                onChange={(e) => {
                  setEndpoint(e.target.value);
                }}
                placeholder={
                  tab === "pair"
                    ? t.wirelessPairEndpointPlaceholder
                    : t.wirelessEndpointPlaceholder
                }
                className="w-full rounded-md border px-3 py-2 font-mono text-[13px] outline-none focus:border-[var(--accent)]"
                style={{
                  backgroundColor: "var(--bg-window)",
                  borderColor: "var(--border-hairline)",
                }}
              />
            </div>

            {tab === "pair" && (
              <div>
                <label
                  className="mb-1 block text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t.wirelessCodeLabel}
                </label>
                <input
                  type="text"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value);
                  }}
                  placeholder={t.wirelessCodePlaceholder}
                  className="w-full rounded-md border px-3 py-2 font-mono text-[13px] outline-none focus:border-[var(--accent)]"
                  style={{
                    backgroundColor: "var(--bg-window)",
                    borderColor: "var(--border-hairline)",
                  }}
                />
              </div>
            )}
          </div>

          {feedback && (
            <div
              className={`flex items-start gap-2 rounded-md border p-3 text-[13px] ${
                feedback.ok
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
              }`}
            >
              {feedback.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span className="break-all">{feedback.text}</span>
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={handleDisconnect}
              className="rounded-md border px-3 py-1.5 text-[13px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ borderColor: "var(--border-strong)" }}
            >
              {t.wirelessDisconnectBtn}
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md px-3 py-1.5 text-[13px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t.wirelessClose}
              </button>
              <button
                type="button"
                disabled={
                  busy ||
                  endpoint.trim().length === 0 ||
                  (tab === "pair" && code.trim().length === 0)
                }
                onClick={handleAction}
                className="rounded-md px-4 py-1.5 text-[13px] font-medium hover:opacity-90 disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
              >
                {tab === "pair" ? t.wirelessPairBtn : t.wirelessConnectBtn}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
