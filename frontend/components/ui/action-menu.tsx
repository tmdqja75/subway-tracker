"use client";

import { useState } from "react";

import { Button } from "./button";
import { Sheet } from "./sheet";

export interface ActionMenuItem {
  label: string;
  confirm?: { title: string; action: string };
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface MenuSheetProps {
  label: string;
  items: ActionMenuItem[];
  onClose: () => void;
}

/** A list of actions; those with `confirm` ask first. */
export function MenuSheet({ label, items, onClose }: MenuSheetProps) {
  const [asking, setAsking] = useState<ActionMenuItem | null>(null);
  const choose = (item: ActionMenuItem) => {
    onClose();
    item.onSelect();
  };

  return (
    <Sheet label={asking?.confirm?.title ?? label} onClose={onClose}>
      {asking?.confirm ? (
        <>
          <h2>{asking.confirm.title}</h2>
          <Button onClick={() => choose(asking)} variant={asking.danger ? "danger" : "primary"}>
            {asking.confirm.action}
          </Button>
          <Button onClick={onClose} variant="secondary">돌아가기</Button>
        </>
      ) : items.map((item) => (
        <button
          className="sheet__item"
          data-danger={item.danger || undefined}
          disabled={item.disabled}
          key={item.label}
          onClick={() => (item.confirm ? setAsking(item) : choose(item))}
          type="button"
        >
          {item.label}
        </button>
      ))}
    </Sheet>
  );
}

interface ActionMenuProps {
  items: ActionMenuItem[];
  disabled?: boolean;
}

/** The "…" button. */
export function ActionMenu({ items, disabled = false }: ActionMenuProps) {
  const [open, setOpen] = useState(false);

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
      {open ? <MenuSheet items={items} label="더 보기" onClose={() => setOpen(false)} /> : null}
    </>
  );
}
