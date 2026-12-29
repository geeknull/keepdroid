import { useCallback, useRef, useState } from "react";

export interface ColumnWidths {
  sizeWidth: number;
  modifiedWidth: number;
}

const DEFAULT_WIDTHS: ColumnWidths = {
  sizeWidth: 96,
  modifiedWidth: 158,
};

function readSavedWidths(storageKey: string, defaults: ColumnWidths): ColumnWidths {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return defaults;
    const rawSize = "sizeWidth" in parsed ? parsed.sizeWidth : undefined;
    const rawModified = "modifiedWidth" in parsed ? parsed.modifiedWidth : undefined;
    const sizeWidth =
      typeof rawSize === "number" && Number.isFinite(rawSize)
        ? Math.max(64, Math.min(220, Math.round(rawSize)))
        : defaults.sizeWidth;
    const modifiedWidth =
      typeof rawModified === "number" && Number.isFinite(rawModified)
        ? Math.max(108, Math.min(260, Math.round(rawModified)))
        : defaults.modifiedWidth;
    return { sizeWidth, modifiedWidth };
  } catch {
    return defaults;
  }
}

/**
 * Pointer-capture column width manager for fixed-layout file tables (`Name | Size | Modified`).
 * Dragging the divider to the left of `Size` adjusts `sizeWidth` (trading width with `Name`);
 * dragging the divider to the left of `Modified` adjusts `modifiedWidth`.
 */
export function useResizableColumns(
  storageKey: string,
  defaults: ColumnWidths = DEFAULT_WIDTHS,
) {
  const [widths, setWidths] = useState<ColumnWidths>(() => readSavedWidths(storageKey, defaults));
  const [draggingCol, setDraggingCol] = useState<"size" | "modified" | null>(null);
  const dragRef = useRef<{
    col: "size" | "modified";
    startX: number;
    startValue: number;
    latest: ColumnWidths;
  } | null>(null);

  const persist = useCallback(
    (next: ColumnWidths) => {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // Ignore storage failures.
      }
    },
    [storageKey],
  );

  const startResize = useCallback(
    (col: "size" | "modified", e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragRef.current = {
        col,
        startX: e.clientX,
        startValue: col === "size" ? widths.sizeWidth : widths.modifiedWidth,
        latest: widths,
      };
      setDraggingCol(col);
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    [widths],
  );

  const moveResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const deltaX = e.clientX - drag.startX;
    // Moving the divider LEFT widens the column on its right; moving RIGHT narrows it.
    const nextValue = Math.round(drag.startValue - deltaX);
    setWidths((prev) => {
      const next: ColumnWidths =
        drag.col === "size"
          ? { ...prev, sizeWidth: Math.max(64, Math.min(220, nextValue)) }
          : { ...prev, modifiedWidth: Math.max(108, Math.min(260, nextValue)) };
      drag.latest = next;
      return next;
    });
  }, []);

  const endResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      setDraggingCol(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      persist(drag.latest);
    },
    [persist],
  );

  const resetCol = useCallback(
    (col: "size" | "modified") => {
      setWidths((prev) => {
        const next: ColumnWidths =
          col === "size"
            ? { ...prev, sizeWidth: defaults.sizeWidth }
            : { ...prev, modifiedWidth: defaults.modifiedWidth };
        persist(next);
        return next;
      });
    },
    [defaults.modifiedWidth, defaults.sizeWidth, persist],
  );

  return {
    widths,
    draggingCol,
    startResize,
    moveResize,
    endResize,
    resetCol,
  };
}
