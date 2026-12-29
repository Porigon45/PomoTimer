import type { Settings } from "./contracts";

/** The Windows toast is independent of the audible alert and timer completion. */
export function shouldShowWindowsNotification(settings: Pick<Settings, "windowsNotificationWhileMiniVisible">, miniVisible: boolean): boolean {
  return !miniVisible || settings.windowsNotificationWhileMiniVisible;
}
