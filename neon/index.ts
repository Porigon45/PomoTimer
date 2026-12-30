import { createHash, timingSafeEqual } from "node:crypto";
import { attachDatabasePool } from "@neon/functions";
import { Pool, type PoolClient } from "pg";
import { z } from "zod";
import { requests } from "../desktop/contracts";
import { pendingSchema, recordsSchema, statistics, taskTotals, type Records } from "../desktop/sync-data";

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 8000, statement_timeout: 8000 });
attachDatabasePool(pool);

const snapshotQuery = "SELECT revision::text, records FROM pomotimer.snapshot WHERE singleton";
const saveQuery = "UPDATE pomotimer.snapshot SET revision = revision + 1, records = $1 WHERE singleton RETURNING revision::text";
const patchTask = requests.updateTask.omit({ id: true }).partial().strict();

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

function hasKey(header: string | null, expected: string | undefined) {
  if (!expected || !/^[a-f0-9]{64}$/.test(expected) || !header?.startsWith("Bearer ")) return false;
  const digest = createHash("sha256").update(header.slice(7)).digest();
  return timingSafeEqual(digest, Buffer.from(expected, "hex"));
}

async function readBody(request: Request, limit: number): Promise<unknown> {
  if (!request.headers.get("content-type")?.startsWith("application/json") || !request.body) throw new SyntaxError();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new RangeError();
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
}

function stored(row: { revision: string; records: unknown }) {
  return { revision: row.revision, records: recordsSchema.parse(row.records) };
}

async function transaction<T>(run: (client: PoolClient, current: ReturnType<typeof stored>) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client, stored((await client.query(snapshotQuery + " FOR UPDATE")).rows[0]));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function push(request: Request) {
  const operation = pendingSchema.parse(await readBody(request, 8 * 1024 * 1024));
  return transaction(async (client, current) => {
    const receipt = await client.query("SELECT revision::text FROM pomotimer.sync_receipt WHERE operation_id = $1", [operation.id]);
    if (receipt.rowCount) return json(receipt.rows[0]);
    if (current.revision !== operation.revision) return json({ error: "Revision changed" }, 409);
    const saved = (await client.query(saveQuery, [operation.records])).rows[0];
    await client.query("INSERT INTO pomotimer.sync_receipt VALUES ($1, $2)", [operation.id, saved.revision]);
    return json(saved);
  });
}

function sessionsResponse({ sessions }: Records, url: URL) {
  const date = (name: string) => {
    const raw = url.searchParams.get(name);
    return raw === null ? null : Date.parse(raw);
  };
  const from = date("from"), to = date("to");
  if (Number.isNaN(from) || Number.isNaN(to)) return json({ error: "Invalid date" }, 400);
  return json({ sessions: sessions.filter(session => {
    const end = Date.parse(session.endedAt);
    return (from === null || end >= from) && (to === null || end < to);
  }).sort((a, b) => b.endedAt.localeCompare(a.endedAt) || b.id - a.id) });
}

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const authorization = request.headers.get("authorization");
  const desktop = hasKey(authorization, process.env.POMOTIMER_SYNC_KEY_HASH);
  const muse = hasKey(authorization, process.env.POMOTIMER_MUSE_KEY_HASH);
  const sync = path === "/api/sync";
  if (sync ? !desktop : !muse && !(desktop && path === "/api/health")) {
    return json({ error: "Unauthorized" }, 401);
  }
  try {
    if (sync && method === "PUT") return await push(request);
    if (sync && method === "GET") {
      const since = url.searchParams.get("revision");
      const result = await pool.query(snapshotQuery + " AND revision::text IS DISTINCT FROM $1", [since]);
      return result.rowCount ? json(stored(result.rows[0])) : new Response(null, { status: 304 });
    }
    if (method === "GET" && path === "/api/health") {
      await pool.query("SELECT revision FROM pomotimer.snapshot WHERE singleton");
      return json({ ok: true, version: 1 });
    }
    if (method === "GET" && ["/api/tasks", "/api/sessions", "/api/statistics"].includes(path)) {
      const { records } = stored((await pool.query(snapshotQuery)).rows[0]);
      if (path === "/api/sessions") return sessionsResponse(records, url);
      const tasks = taskTotals(records);
      return path === "/api/tasks" ? json({ tasks }) : json(statistics(tasks, records.sessions));
    }
    if (method === "POST" && path === "/api/tasks") {
      const task = requests.addTask.strict().parse(await readBody(request, 16 * 1024));
      return await transaction(async (client, { records }) => {
        const { id } = (await client.query("SELECT nextval('pomotimer.muse_task_id')::text AS id")).rows[0];
        records.tasks.push({ ...task, id: Number(id), done: false, nextNote: "", createdAt: new Date().toISOString(), completedAt: null });
        await client.query(saveQuery, [records]);
        return json({ id: Number(id) }, 201);
      });
    }
    const taskPath = /^\/api\/tasks\/(\d+)$/.exec(path);
    if (method === "PATCH" && taskPath) {
      const patch = patchTask.parse(await readBody(request, 16 * 1024));
      return await transaction(async (client, { records }) => {
        const task = records.tasks.find(task => task.id === Number(taskPath[1]));
        if (!task) return json({ error: "Task not found" }, 404);
        Object.assign(task, patch);
        task.completedAt = task.done ? task.completedAt ?? new Date().toISOString() : null;
        await client.query(saveQuery, [records]);
        return json({ ok: true });
      });
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof RangeError) return json({ error: "Request too large" }, 413);
    if (error instanceof SyntaxError || error instanceof z.ZodError) return json({ error: "Invalid request" }, 400);
    console.error("PomoTimer database request failed");
    return json({ error: "Service unavailable" }, 503);
  }
}
