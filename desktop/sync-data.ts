import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { sessionSchema, taskSchema, type Session, type Task } from "./contracts";

// Desktop allocates low task IDs. Muse allocates high IDs on the server.
export const museTaskIdStart = 1_000_000_000_000;
export const recordsSchema = z.object({
  tasks: z.array(taskSchema).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
  sessions: z.array(sessionSchema).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
});
export type Records = z.infer<typeof recordsSchema>;
export const emptyRecords: Records = { tasks: [], sessions: [] };
const revision = z.string().regex(/^\d{1,19}$/);
export const snapshotSchema = z.object({ revision, records: recordsSchema });
export const pendingSchema = z.object({ id: z.uuid(), revision, records: recordsSchema });
export const receiptSchema = z.object({ revision });
export const syncStateSchema = snapshotSchema.extend({ target: z.url(), pending: pendingSchema.optional() });
export type SyncState = z.infer<typeof syncStateSchema>;

export function taskTotals({ tasks, sessions }: Records) {
  const totals = new Map<number, { actualSeconds: number; sessionCount: number; pomodoroCount: number }>();
  for (const session of sessions) {
    if (session.mode !== "focus" || session.taskId === null) continue;
    const total = totals.get(session.taskId) ?? { actualSeconds: 0, sessionCount: 0, pomodoroCount: 0 };
    total.actualSeconds += session.actualSeconds;
    total.sessionCount++;
    if (session.actualSeconds >= session.plannedSeconds) total.pomodoroCount++;
    totals.set(session.taskId, total);
  }
  return tasks.map(task => ({
    ...task, ...(totals.get(task.id) ?? { actualSeconds: 0, sessionCount: 0, pomodoroCount: 0 }),
  })).sort((a, b) => Number(a.done) - Number(b.done) || a.id - b.id);
}

export function statistics(tasks: ReturnType<typeof taskTotals>, sessions: Session[]) {
  const categories = new Map<string, { category: string; completedTasks: number; actualSeconds: number; estimateMinutes: number; estimatedActualSeconds: number }>();
  for (const task of tasks.filter(task => task.done)) {
    const category = categories.get(task.category) ?? {
      category: task.category, completedTasks: 0, actualSeconds: 0, estimateMinutes: 0, estimatedActualSeconds: 0,
    };
    category.completedTasks++;
    category.actualSeconds += task.actualSeconds;
    if (task.estimateMinutes !== null) {
      category.estimateMinutes += task.estimateMinutes;
      category.estimatedActualSeconds += task.actualSeconds;
    }
    categories.set(task.category, category);
  }
  return {
    categories: [...categories.values()].map(category => ({
      ...category, averageActualMinutes: category.actualSeconds / 60 / category.completedTasks,
      estimatedRatio: category.estimateMinutes ? category.estimatedActualSeconds / 60 / category.estimateMinutes : null,
    })),
    totalFocusSeconds: sessions.filter(session => session.mode === "focus").reduce((sum, session) => sum + session.actualSeconds, 0),
  };
}

export type ConflictChoice = "desktop" | "cloud";

export function mergeRecords(base: Records, local: Records, cloud: Records, choice?: ConflictChoice) {
  let conflicts = 0;
  function pick<T>(before: T, desktop: T, remote: T): T {
    if (isDeepStrictEqual(desktop, remote) || isDeepStrictEqual(before, remote)) return desktop;
    if (isDeepStrictEqual(before, desktop)) return remote;
    conflicts++;
    return choice === "cloud" ? remote : desktop;
  }
  function mergeList<T extends { id: number }>(
    before: T[], desktop: T[], remote: T[], merge: (base: T, local: T, cloud: T) => T,
  ) {
    const index = (rows: T[]) => new Map(rows.map(row => [row.id, row]));
    const previous = index(before), left = index(desktop), right = index(remote);
    const ids = [...new Set([...previous.keys(), ...left.keys(), ...right.keys()])].sort((a, b) => a - b);
    return ids.flatMap(id => {
      const a = previous.get(id), b = left.get(id), c = right.get(id);
      const row = a && b && c ? merge(a, b, c) : pick(a, b, c);
      return row ? [row] : [];
    });
  }
  function mergeTask(a: Task, b: Task, c: Task): Task {
    // Completing a task changes these two fields as a unit.
    const completion = ({ done, completedAt }: Task) => ({ done, completedAt });
    return {
      ...a,
      title: pick(a.title, b.title, c.title),
      category: pick(a.category, b.category, c.category),
      estimateMinutes: pick(a.estimateMinutes, b.estimateMinutes, c.estimateMinutes),
      nextNote: pick(a.nextNote, b.nextNote, c.nextNote),
      ...pick(completion(a), completion(b), completion(c)),
    };
  }
  const tasks = mergeList(base.tasks, local.tasks, cloud.tasks, mergeTask);
  const sessions = mergeList(base.sessions, local.sessions, cloud.sessions, pick);
  return { records: { tasks, sessions }, conflicts };
}

export function sameRecords(a: Records, b: Records) {
  const ordered = ({ tasks, sessions }: Records) => ({
    tasks: [...tasks].sort((l, r) => l.id - r.id), sessions: [...sessions].sort((l, r) => l.id - r.id),
  });
  return isDeepStrictEqual(ordered(a), ordered(b));
}
