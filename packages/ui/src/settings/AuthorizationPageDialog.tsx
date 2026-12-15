import React, { useEffect, useRef, useState } from "react";

import { Dialog } from "../components/dialog/Dialog";
import { settle } from "../components/hooks/settle";
import { useT } from "../i18n/react";
import { Button } from "../primitives";

/** Lets the user open the browser, then explicitly confirm the page is visible. */
export function AuthorizationPageDialog({ onOpen, onConfirm, onFailure, onClose, subject, initiallyOpened = false }: {
  onOpen: () => Promise<void>;
  onConfirm: () => Promise<void>;
  onFailure: (cause: unknown, action: "open" | "confirm") => void;
  onClose: () => void;
  subject?: React.ReactNode;
  initiallyOpened?: boolean;
}): React.ReactElement {
  const t = useT();
  const [opened, setOpened] = useState(false);
  const [pending, setPending] = useState<"open" | "confirm">();
  const mounted = useRef(false);
  const running = useRef(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const canConfirm = initiallyOpened || opened;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (opened && !pending) confirmButton.current?.focus();
  }, [opened, pending]);

  const run = (kind: "open" | "confirm", action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setPending(kind);
    void settle(action, (cause) => {
      if (mounted.current) onFailure(cause, kind);
    }, () => {
      running.current = false;
      if (mounted.current) setPending(undefined);
    });
  };

  const open = () => run("open", async () => {
    await onOpen();
    if (mounted.current) setOpened(true);
  });
  const confirm = () => {
    if (canConfirm) run("confirm", onConfirm);
  };

  return (
    <Dialog title={t("settings.signInPage.title")} onClose={onClose} footer={(
      <>
        <Button type="button" variant={canConfirm ? "secondary" : "primary"} pending={pending === "open"} disabled={pending === "confirm"} autoFocus onPress={open}>
          {t("settings.signInPage.open")}
        </Button>
        <Button ref={confirmButton} type="button" variant={canConfirm ? "primary" : "secondary"} disabled={!canConfirm || pending === "open"} pending={pending === "confirm"} onPress={confirm}>
          {t("settings.signInPage.opened")}
        </Button>
      </>
    )}>
      {subject && <p>{subject}</p>}
      <p>{t("settings.signInPage.prompt")}</p>
    </Dialog>
  );
}
