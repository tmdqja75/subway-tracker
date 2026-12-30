"use client";

import { type NotificationSettingsPhase, useNotificationSettings } from "../hooks/use-notification-settings";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";

const BLOCKED: Partial<Record<NotificationSettingsPhase, string>> = {
  unsupported: "이 브라우저는 알림을 지원하지 않아요.",
  server_disabled: "서버 알림이 꺼져 있어요.",
  permission_denied: "브라우저에서 알림이 차단되어 있어요.",
};

/** The switch for alerts on this phone, or the reason there is none. */
export function NotificationSettings() {
  const { phase, enable, disable, retry } = useNotificationSettings();
  const on = phase === "enabled" || phase === "unsubscribing";

  return (
    <div className="setting">
      <span>알림 받기</span>
      {BLOCKED[phase] ? <p className="setting__reason" role="status">{BLOCKED[phase]}</p> : null}
      {phase === "error" ? (
        <>
          <p className="setting__reason" role="alert">알림 설정을 확인하지 못했어요.</p>
          <Button onClick={retry} variant="ghost">다시 확인</Button>
        </>
      ) : null}
      {on || phase === "disabled" || phase === "subscribing" ? (
        <Switch
          checked={on}
          disabled={phase === "subscribing" || phase === "unsubscribing"}
          label="알림 받기"
          onChange={(next) => void (next ? enable() : disable())}
        />
      ) : null}
    </div>
  );
}
