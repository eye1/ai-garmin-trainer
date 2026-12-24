import { type ReactNode, useId, useLayoutEffect, useRef } from "react";

export const UPGRADE_BACKUPS_NOTE =
  "Upgrade backups, if any, may still hold a copy. To remove it, delete the files in the backups folder beside your database.";

export function ConfirmationPanel({
  title,
  children,
  confirmLabel,
  onCancel,
  onConfirm,
  modal = false,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  modal?: boolean;
}) {
  const descriptionId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  useLayoutEffect(() => cancel.current?.focus(), []);
  return (
    <section
      className={
        modal ? "memory-confirm conversation-delete-panel" : "memory-confirm"
      }
      aria-label={title}
      aria-describedby={descriptionId}
      role={modal ? "dialog" : undefined}
      aria-modal={modal || undefined}
      onKeyDown={(event) => {
        if (!modal || event.key !== "Tab") return;
        event.preventDefault();
        (event.target === cancel.current
          ? confirm.current
          : cancel.current
        )?.focus();
      }}
    >
      <h4>{title}</h4>
      <div className="confirmation-copy" id={descriptionId}>
        {children}
      </div>
      <div className="button-row">
        <button type="button" onClick={onCancel} ref={cancel}>
          Cancel
        </button>
        <button
          type="button"
          className="danger-button"
          ref={confirm}
          onClick={() => {
            if (confirmed.current) return;
            confirmed.current = true;
            onConfirm();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </section>
  );
}
