interface ColumnResizeHandleProps {
  active: boolean;
  title: string;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
}

/**
 * Interactive 8px column border grabber placed on the left edge of a resizable `<th>`.
 */
export function ColumnResizeHandle({
  active,
  title,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onDoubleClick,
}: ColumnResizeHandleProps) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      title={title}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      className="group/col absolute inset-y-0 -left-1 z-20 flex w-2.5 cursor-col-resize touch-none select-none items-center justify-center"
    >
      <div
        className={`h-3.5 w-[2px] rounded-full transition-colors ${
          active
            ? "bg-[var(--accent)]"
            : "bg-[var(--border-hairline)] group-hover/col:bg-[var(--accent)]"
        }`}
      />
    </div>
  );
}
