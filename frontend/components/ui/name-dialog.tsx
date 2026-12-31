"use client";

import { type FormEvent, useState } from "react";

import { useLockedAction } from "../../hooks/use-locked-action";
import { Button } from "./button";
import { Sheet } from "./sheet";

interface NameDialogProps {
  title: string;
  initial?: string;
  /** Rejecting keeps the dialog open with a message. */
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}

export function NameDialog({ title, initial = "", onSubmit, onClose }: NameDialogProps) {
  const [name, setName] = useState(initial);
  const { run, locked, error } = useLockedAction("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) {
      void run(() => onSubmit(name.trim()), onClose, () => "저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
    }
  };

  return (
    <Sheet label={title} onClose={onClose}>
      <form className="name-form" onSubmit={submit}>
        <label>
          <h2>{title}</h2>
          <input autoFocus className="text-field" maxLength={20} onChange={(event) => setName(event.target.value)} value={name} />
        </label>
        {error ? <p className="panel__error" role="alert">{error}</p> : null}
        <Button disabled={locked} type="submit">저장</Button>
        <Button onClick={onClose} variant="secondary">돌아가기</Button>
      </form>
    </Sheet>
  );
}
