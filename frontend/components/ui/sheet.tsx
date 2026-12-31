import type { ReactNode } from "react";

/** Opens the dialog as it mounts. Closing it before it goes gives focus back to where it was. */
function modal(dialog: HTMLDialogElement) {
  dialog.showModal();
  return () => dialog.close();
}

interface SheetProps {
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/** A question or menu from the bottom edge. A native dialog handles focus and Escape. */
export function Sheet({ label, onClose, children }: SheetProps) {
  return (
    <dialog
      aria-label={label}
      className="sheet"
      onClick={(event) => event.target === event.currentTarget && onClose()}
      onClose={(event) => !event.currentTarget.open && onClose()}
      ref={modal}
    >
      <div className="sheet__body">{children}</div>
    </dialog>
  );
}
