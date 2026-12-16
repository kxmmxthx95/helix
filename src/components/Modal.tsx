import { useEffect, useId, useRef } from "react";
import { X } from "@/components/icons";
import { Sheet, usePhone } from "@/components/Sheet";
import { cn } from "@/lib/utils";

/**
 * Centered pop-up for short forms (a Sheet is the side drawer for long lists). Native <dialog>:
 * top layer, focus trap and focus return come from the browser. Controlled — Esc and a click on
 * the backdrop only call onOpenChange(false), so the parent decides whether it may close.
 * Phones/tablets (< lg) get a bottom sheet instead, unless `centered` (wide, table-like content).
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  centered = false,
  compact = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  /** Actions below the body (cancel / save, etc.). */
  footer?: React.ReactNode;
  className?: string;
  /** Keep the centered pop-up on phones too. */
  centered?: boolean;
  /** Tighter padding, for short landscape screens (7" POS tablet). */
  compact?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const phone = usePhone();
  const asSheet = phone && !centered;
  const hasBody = children != null && children !== false; // no body (confirm pop-ups): no empty band between header and footer
  const showCloseOnTablet = compact && !footer;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !asSheet && !dialog.open) dialog.showModal();
    if ((!open || asSheet) && dialog.open) dialog.close();
  }, [open, asSheet]);

  if (asSheet)
    return (
      <Sheet open={open} onOpenChange={onOpenChange} title={title} description={description} footer={footer} closable>
        {children}
      </Sheet>
    );

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onOpenChange(false);
      }}
      onClick={(e) => e.target === ref.current && onOpenChange(false)}
      className={cn(
        "drawer-float fixed left-1/2 top-1/2 bottom-auto right-auto m-0 h-fit max-h-[calc(100dvh-2rem)] -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-md overflow-hidden rounded-2xl p-0 text-foreground backdrop:bg-black/35 backdrop:backdrop-blur-[2px] dark:backdrop:bg-black/60 open:flex open:flex-col",
        className,
      )}
    >
      <div className={cn("relative shrink-0", compact ? "px-4 pb-2 pt-3" : "px-5 pb-3 pt-5", showCloseOnTablet && "min-h-[3.25rem]", hasBody && "border-b border-border")}>
        <button
          type="button"
          aria-label="ปิด"
          onClick={() => onOpenChange(false)}
          className={cn("tappable absolute flex items-center justify-center rounded-full bg-muted text-muted-foreground", showCloseOnTablet ? "right-2 top-1 size-11" : "right-3 top-3 size-8 sm:hidden")}
        >
          <X className="h-4 w-4" />
        </button>
        <h2 id={titleId} className={cn("font-heading max-sm:pr-10 text-[17px] font-semibold leading-6 tracking-[-0.01em]", showCloseOnTablet && "pr-11")}>
          {title}
        </h2>
        {description && <p className="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{description}</p>}
      </div>
      {hasBody && <div className={cn("scrollbar-hidden min-h-0 flex-auto overflow-y-auto overscroll-contain", compact ? "px-4 py-2" : "px-5 py-4")}>{children}</div>}
      {footer && <div className={cn("shrink-0", compact ? "px-4 pb-3 pt-2" : "px-5 pb-5 pt-3", hasBody && "border-t border-border")}>{footer}</div>}
    </dialog>
  );
}
