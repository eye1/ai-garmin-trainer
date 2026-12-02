"use client";

import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

export type EnlargeHandler = (
  event: ReactMouseEvent<HTMLButtonElement>,
) => void;

export type WidgetBodySize = { width: number; height: number };

/** Icon-only header control that asks the Activity dashboard to enlarge a widget. */
export function EnlargeWidgetButton({
  title,
  onEnlarge,
}: {
  title: string;
  onEnlarge: EnlargeHandler;
}) {
  const label = `Enlarge ${title}`;
  return (
    <button
      type="button"
      className="activity-widget-enlarge"
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={onEnlarge}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path
          d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

/**
 * One near-window native modal for an enlarged Activity widget. It consumes
 * Escape (capture phase and native cancel) so the shell's window handler never
 * closes the dashboard behind it, and hands the measured body size to its content so a map can grow its viewport.
 */
export function ActivityWidgetModal({
  title,
  opener,
  onClose,
  children,
}: {
  title: string;
  opener: HTMLElement | null;
  onClose: () => void;
  children: (bodySize: WidgetBodySize) => ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const backdropPointerDown = useRef(false);
  const [bodySize, setBodySize] = useState<WidgetBodySize | null>(null);
  const returnFocusTo = useEffectEvent(() => opener);
  const dismiss = useEffectEvent(onClose);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const body = bodyRef.current;
    if (!dialog || !body) return;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>("button")?.focus();
    const measure = () =>
      setBodySize((current) => {
        const width = body.clientWidth;
        const height = body.clientHeight;
        return current?.width === width && current.height === height
          ? current
          : { width, height };
      });
    measure();
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(body);
    } else {
      window.addEventListener("resize", measure);
    }
    // Capture-phase so Escape closes only this modal wherever focus sits, and
    // never reaches the shell's window handler that would close the dashboard.
    const consumeEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    window.addEventListener("keydown", consumeEscape, true);
    return () => {
      window.removeEventListener("keydown", consumeEscape, true);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      dialog.close();
      const target = returnFocusTo();
      if (target?.isConnected) target.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="activity-widget-dialog"
      aria-label={title}
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onPointerDown={(event) => {
        backdropPointerDown.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (
          event.target === event.currentTarget &&
          backdropPointerDown.current
        ) {
          onClose();
        }
        backdropPointerDown.current = false;
      }}
    >
      <div className="activity-widget-panel">
        <div className="activity-widget-header">
          <h2>{title}</h2>
          <button type="button" className="chrome-button" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="activity-widget-body" ref={bodyRef}>
          {bodySize ? children(bodySize) : null}
        </div>
      </div>
    </dialog>
  );
}
