import { useEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";

export type ActionDialogConfig =
  | {
      kind: "input";
      title: string;
      subtitle: string;
      placeholder: string;
      initialValue: string;
      confirmLabel: string;
      cancelLabel: string;
      invalidNameMessage: string;
      onConfirm: (value: string) => Promise<void>;
    }
  | {
      kind: "confirm";
      title: string;
      message: string;
      detailPath: string;
      confirmLabel: string;
      cancelLabel: string;
      danger?: boolean;
      onConfirm: () => Promise<void>;
    };

interface ActionDialogProps {
  dialog: ActionDialogConfig | null;
  onClose: () => void;
}

export function ActionDialog({ dialog, onClose }: ActionDialogProps) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!dialog) return;
    setError(null);
    setSubmitting(false);
    if (dialog.kind === "input") {
      setValue(dialog.initialValue);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [dialog]);

  useEffect(() => {
    if (!dialog) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dialog, submitting, onClose]);

  if (!dialog) return null;

  const handleSubmit = async (): Promise<void> => {
    if (submitting) return;
    setError(null);
    if (dialog.kind === "input") {
      const trimmed = value.trim();
      if (
        trimmed.length === 0 ||
        trimmed === "." ||
        trimmed === ".." ||
        trimmed.includes("/") ||
        trimmed.includes("\\")
      ) {
        setError(dialog.invalidNameMessage);
        return;
      }
      setSubmitting(true);
      try {
        await dialog.onConfirm(trimmed);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      await dialog.onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        className="w-full max-w-md rounded-xl border p-5 shadow-2xl"
        style={{
          backgroundColor: "var(--bg-window)",
          borderColor: "var(--border-strong)",
        }}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {dialog.kind === "confirm" && dialog.danger && (
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-500" />
            )}
            <h3 className="text-sm font-semibold">{dialog.title}</h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1 hover:bg-[var(--bg-hover)] disabled:opacity-40"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {dialog.kind === "input" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmit();
            }}
            className="space-y-3"
          >
            <div
              className="truncate font-mono text-xs"
              style={{ color: "var(--text-muted)" }}
              title={dialog.subtitle}
            >
              {dialog.subtitle}
            </div>
            <input
              ref={inputRef}
              type="text"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (error) setError(null);
              }}
              placeholder={dialog.placeholder}
              disabled={submitting}
              className="w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
              }}
            />
            {error && <p className="text-xs text-red-500">{error}</p>}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="rounded-md border px-3.5 py-1.5 text-[13px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
              >
                {dialog.cancelLabel}
              </button>
              <button
                type="submit"
                disabled={submitting || value.trim().length === 0}
                className="rounded-md px-4 py-1.5 text-[13px] font-medium hover:opacity-90 disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)", color: "var(--accent-fg)" }}
              >
                {dialog.confirmLabel}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <p className="text-[13px]" style={{ color: "var(--text-secondary)" }}>
              {dialog.message}
            </p>
            <div
              className="truncate rounded-md border px-3 py-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-primary)",
              }}
              title={dialog.detailPath}
            >
              {dialog.detailPath}
            </div>
            {error && <p className="text-xs text-red-500">{error}</p>}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="rounded-md border px-3.5 py-1.5 text-[13px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
              >
                {dialog.cancelLabel}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  void handleSubmit();
                }}
                className={`rounded-md px-4 py-1.5 text-[13px] font-medium hover:opacity-90 disabled:opacity-40 ${
                  dialog.danger ? "bg-red-600 text-white" : ""
                }`}
                style={
                  dialog.danger
                    ? undefined
                    : { backgroundColor: "var(--accent)", color: "var(--accent-fg)" }
                }
              >
                {dialog.confirmLabel}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
