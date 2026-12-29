import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Minus } from "lucide-react";

export interface NativeSelectOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: ReactNode;
}

interface NativeSelectProps<T extends string> {
  value: T;
  options: readonly NativeSelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  menuClassName?: string;
  direction?: "down" | "up";
  align?: "left" | "right";
  ariaLabel?: string;
}

export function NativeSelect<T extends string>({
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  className = "",
  menuClassName = "",
  direction = "down",
  align = "left",
  ariaLabel,
}: NativeSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent): void => {
      if (
        rootRef.current &&
        (!(e.target instanceof Node) || !rootRef.current.contains(e.target))
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const selected = options.find((opt) => opt.value === value) ?? null;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => {
          if (!disabled) {
            setOpen((v) => !v);
          }
        }}
        className="flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-45"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: open ? "var(--accent)" : "var(--border-strong)",
          color: selected ? "var(--text-primary)" : "var(--text-muted)",
        }}
      >
        <span className="flex min-w-0 items-center gap-2 truncate">
          {selected?.icon}
          <span className="truncate">{selected?.label ?? placeholder ?? ""}</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 opacity-65 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute z-50 min-w-full overflow-hidden rounded-lg border py-1 shadow-lg ${
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
          } ${align === "right" ? "right-0" : "left-0"} ${menuClassName}`}
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-strong)",
          }}
        >
          <div className="max-h-64 overflow-y-auto">
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    setOpen(false);
                    if (opt.value !== value) {
                      onChange(opt.value);
                    }
                  }}
                  className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] hover:bg-[var(--bg-hover)]"
                  style={{ color: active ? "var(--accent-text)" : "var(--text-primary)" }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {opt.icon}
                    <span className="min-w-0">
                      <span className={`block truncate ${active ? "font-medium" : ""}`}>
                        {opt.label}
                      </span>
                      {opt.description && (
                        <span
                          className="block truncate text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {opt.description}
                        </span>
                      )}
                    </span>
                  </span>
                  {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface NativeCheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  danger?: boolean;
  title?: string;
  ariaLabel?: string;
  onChange: (checked: boolean) => void;
}

export function NativeCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  danger = false,
  title,
  ariaLabel,
  onChange,
}: NativeCheckboxProps) {
  const active = checked || indeterminate;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={ariaLabel}
      disabled={disabled}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) {
          onChange(!checked);
        }
      }}
      className={`inline-flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] border align-middle transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg-surface)] disabled:opacity-25 ${
        active && danger ? "border-red-600 bg-red-600 text-white" : ""
      }`}
      style={
        active && danger
          ? undefined
          : active
            ? {
                backgroundColor: "var(--accent)",
                borderColor: "var(--accent)",
                color: "var(--accent-fg)",
              }
            : {
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
              }
      }
    >
      {indeterminate ? (
        <Minus className="h-3 w-3 stroke-[3]" />
      ) : checked ? (
        <Check className="h-3 w-3 stroke-[3]" />
      ) : null}
    </button>
  );
}

interface NativeRadioProps {
  checked: boolean;
  disabled?: boolean;
  danger?: boolean;
  ariaLabel?: string;
  onChange: () => void;
}

export function NativeRadio({
  checked,
  disabled = false,
  danger = false,
  ariaLabel,
  onChange,
}: NativeRadioProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled && !checked) {
          onChange();
        }
      }}
      className={`inline-flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-full border align-middle transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-35 ${
        checked && danger ? "border-red-600 bg-red-600" : ""
      }`}
      style={
        checked && danger
          ? undefined
          : checked
            ? {
                backgroundColor: "var(--accent)",
                borderColor: "var(--accent)",
              }
            : {
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
              }
      }
    >
      {checked && (
        <span
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: danger ? "#ffffff" : "var(--accent-fg)" }}
        />
      )}
    </button>
  );
}
