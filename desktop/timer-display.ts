import type { Timer } from "./contracts";

// Wall-clock time is the source of truth, independent of renderer throttling.
export function elapsed(timer: Timer, now = Date.now()): number {
  return timer.accumulatedSeconds + (timer.status === "running" && timer.segmentStartedAtMs !== null
    ? Math.max(0, (now - timer.segmentStartedAtMs) / 1000) : 0);
}
export function formatClock(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  const h = Math.floor(value / 3600), m = Math.floor(value % 3600 / 60), s = value % 60;
  const pad = (n:number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
export function timerDisplay(timer: Timer, now = Date.now()) {
  const used = elapsed(timer, now);
  const remaining = timer.plannedSeconds - used;
  const overtime = remaining < 0;
  const progress = Math.min(1, Math.max(0, used / timer.plannedSeconds));
  return {
    elapsedSeconds: used,
    clock: overtime ? "+" + formatClock(-remaining) : formatClock(Math.ceil(remaining)),
    overtime, progress,
    // Windows taskbar: no indicator when idle; green while working and yellow when paused.
    taskbarProgress: timer.status === "idle" ? -1 : progress,
    taskbarMode: (timer.status === "idle" ? "none" : timer.status === "paused" ? "paused" : "normal") as "none"|"paused"|"normal",
  };
}
