"use client";

import { useRef, useState } from "react";

import { Button } from "./button";

export interface ActionMenuItem {
  label: string;
  confirm?: { title: string; action: string };
  danger?: boolean;
  onSelect: () => void;
}

interface ActionMenuProps {
  items: ActionMenuItem[];
  disabled?: boolean;
}

/** The "…" button. A native dialog handles focus and Escape. */
export function ActionMenu({ items, disabled = false }: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<ActionMenuItem | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  const show = (dialog: HTMLDialogElement | null) => {
    dialogRef.current = dialog;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
  };
  const close = () => {
    dialogRef.current?.close(); // gives focus back to the button
    setOpen(false);
    setAsking(null);
  };
  const choose = (item: ActionMenuItem) => {
    close();
    item.onSelect();
  };

  return (
    <>
      <button
        aria-haspopup="dialog"
        aria-label="더 보기"
        className="action-menu__open"
        disabled={disabled}
        onClick={() => setOpen(true)}
        type="button"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
      </button>
      {open ? (
        <dialog
          aria-label={asking?.confirm?.title ?? "더 보기"}
          className="sheet"
          onClick={(event) => event.target === event.currentTarget && close()}
          onClose={close}
          ref={show}
        >
          <div className="sheet__body">
            {asking?.confirm ? (
              <>
                <h2>{asking.confirm.title}</h2>
                <Button onClick={() => choose(asking)} variant={asking.danger ? "danger" : "primary"}>
                  {asking.confirm.action}
                </Button>
                <Button onClick={close} variant="secondary">돌아가기</Button>
              </>
            ) : items.map((item) => (
              <button
                className="sheet__item"
                data-danger={item.danger || undefined}
                key={item.label}
                onClick={() => (item.confirm ? setAsking(item) : choose(item))}
                type="button"
              >
                {item.label}
              </button>
            ))}
          </div>
        </dialog>
      ) : null}
    </>
  );
}
