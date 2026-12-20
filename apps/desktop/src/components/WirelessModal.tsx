import { useState } from "react";
import { Wifi, X, CheckCircle2, AlertCircle } from "lucide-react";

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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-md rounded-xl border shadow-2xl"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-4"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="flex items-center gap-2.5">
            <Wifi className="h-4 w-4" style={{ color: "var(--accent-text)" }} />
            <h2 className="text-base font-semibold">{t.wirelessTitle}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 transition hover:opacity-75"
            aria-label={t.wirelessClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            {t.wirelessDesc}
          </p>

          <div
            className="grid grid-cols-2 rounded-lg p-1"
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
                className="rounded-md px-3 py-1.5 text-xs font-medium transition"
                style={
                  tab === mode
                    ? {
                        backgroundColor: "var(--bg-surface)",
                        color: "var(--text-primary)",
                        boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
                      }
                    : { color: "var(--text-muted)" }
                }
              >
                {mode === "connect" ? t.wirelessTabConnect : t.wirelessTabPair}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            <div>
              <label
                className="mb-1 block text-xs font-medium"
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
                className="w-full rounded-lg border px-3 py-2 font-mono text-sm outline-none focus:ring-2 focus:ring-teal-500/30"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              />
            </div>

            {tab === "pair" && (
              <div>
                <label
                  className="mb-1 block text-xs font-medium"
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
                  className="w-full rounded-lg border px-3 py-2 font-mono text-sm outline-none focus:ring-2 focus:ring-teal-500/30"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-hairline)",
                  }}
                />
              </div>
            )}
          </div>

          {feedback && (
            <div
              className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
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
              className="rounded-lg border px-3 py-1.5 text-xs font-medium transition hover:opacity-80 disabled:opacity-40"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              {t.wirelessDisconnectBtn}
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-3 py-1.5 text-xs font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                {t.wirelessClose}
              </button>
              <button
                type="button"
                disabled={busy || endpoint.trim().length === 0 || (tab === "pair" && code.trim().length === 0)}
                onClick={handleAction}
                className="rounded-lg px-4 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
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
