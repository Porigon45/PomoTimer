import { z } from "zod";

const mode = z.enum(["focus", "short", "long"]);
export type Mode = z.infer<typeof mode>;
const id = z.number().int().positive();
const title = z.string().trim().min(1).max(120);
const category = z.string().trim().min(1).max(30);
const estimate = z.number().int().min(1).max(10000).nullable();
const note = z.string().max(200);
const planned = z.number().int().min(60).max(14400);
const ms = z.number().int().positive().nullable();
export const settingsSchema = z.object({
  focusMinutes: z.number().int().min(1).max(240),
  shortMinutes: z.number().int().min(1).max(120),
  longMinutes: z.number().int().min(1).max(240),
  sound: z.boolean(), volume: z.number().int().min(0).max(100),
  windowsNotificationWhileMiniVisible: z.boolean().default(true),
});
export const timerSchema = z.object({
  mode, taskId: id.nullable(), status: z.enum(["idle", "running", "paused"]),
  accumulatedSeconds: z.number().min(0).max(864000), segmentStartedAtMs: ms,
  plannedSeconds: planned, startedAtMs: ms,
}).refine(t => t.status === "idle" ? !t.startedAtMs && !t.segmentStartedAtMs && t.accumulatedSeconds === 0 :
  !!t.startedAtMs && (t.status === "running" ? !!t.segmentStartedAtMs : !t.segmentStartedAtMs),
  "タイマー状態が不正です");
export const requests = {
  getState: z.object({}),
  addTask: z.object({ title, category: category.default("その他"), estimateMinutes: estimate.default(null) }),
  updateTask: z.object({ id, title, category, estimateMinutes: estimate, done: z.boolean(), nextNote: note }),
  deleteTask: z.object({ id }),
  saveSettings: settingsSchema,
  saveTimer: timerSchema.safeExtend({ expected: timerSchema.optional() }),
  toggleTimer: z.object({ expected: timerSchema }),
  finishSession: z.object({
    taskId: id.nullable(), mode, plannedSeconds: planned, actualSeconds: z.number().int().min(1).max(864000),
    startedAtMs: z.number().int().positive(), note: note.default(""), markTaskDone: z.boolean().default(false),
    nextNote: note.default(""), nextMode: mode, nextPlannedSeconds: planned, expected: timerSchema.optional(),
  }),
  addManualSession: z.object({ taskId: id.nullable(), title: z.string().trim().max(120).default(""),
    category: category.default("その他"), minutes: z.number().int().min(1).max(1440), note: note.default("") }),
  deleteSession: z.object({ id }),
};
export type Settings = z.infer<typeof settingsSchema>;
export type Timer = z.infer<typeof timerSchema>;
export const taskSchema = z.object({ id, title, category, estimateMinutes: estimate, done: z.boolean(),
  nextNote: note, createdAt: z.string(), completedAt: z.string().nullable() });
export const sessionSchema = z.object({ id, taskId: id.nullable(), taskTitle: z.string(), category,
  mode, plannedSeconds: planned, actualSeconds: z.number().int().min(1).max(864000),
  startedAt: z.string(), endedAt: z.string(), note });
export type Task = z.infer<typeof taskSchema>;
export type Session = z.infer<typeof sessionSchema>;
export interface State {
  tasks: (Task & {actualSeconds: number; sessionCount: number; pomodoroCount: number})[];
  sessions: Session[];
  settings: Settings;
  timer: Omit<Timer, "segmentStartedAtMs" | "startedAtMs"> & {segmentStartedAt: string|null; startedAt: string|null};
}
export type Action = keyof typeof requests;
export type Args<K extends Action> = z.input<(typeof requests)[K]>;
export type Result<K extends Action> = K extends "getState" ? State : K extends "addTask" | "finishSession" | "addManualSession" ? {id:number} : {ok:true};
export type Api = { [K in Action]: (args: Args<K>) => Promise<Result<K>> };
export interface MiniSnapshot { timer: Timer; taskTitle: string | null; }
export interface DesktopBridge {
  invoke<K extends Action>(action: K, args: Args<K>): Promise<Result<K>>;
  onAlarm(callback: (volume: number) => void): () => void;
  onChanged(callback: () => void): () => void;
  hide(): Promise<void>;
  openDataFolder(): Promise<void>;
  getMiniState(): Promise<MiniSnapshot>;
  toggleTimer(expected: Timer): Promise<void>;
  toggleMini(): Promise<boolean>;
  hideMini(): Promise<void>;
  isMiniVisible(): Promise<boolean>;
  showMain(): Promise<void>;
  requestFinish(): Promise<void>;
  onMiniVisibility(callback: (visible: boolean) => void): () => void;
  onFinishRequested(callback: () => void): () => void;
  onStarted(callback: (volume: number) => void): () => void;
}
