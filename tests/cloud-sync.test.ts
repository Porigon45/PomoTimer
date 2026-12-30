import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CloudSync } from "../desktop/cloud-sync";
import { Store } from "../desktop/store";
import { emptyRecords, pendingSchema, type Records } from "../desktop/sync-data";

test("an acknowledged retry preserves a later local edit across app restarts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pomo-cloud-test-"));
  const path = join(dir, "state.json");
  const config = { url: "https://sync.example.test", key: "a".repeat(64) };
  let remote: Records = emptyRecords;
  let revision = 0;
  const receipts = new Map<string, string>();
  const request: typeof fetch = async (input, init) => {
    if (init?.method !== "PUT") {
      if (new URL(String(input)).searchParams.get("revision") === String(revision)) {
        return new Response(null, { status: 304 });
      }
      return Response.json({ revision: String(revision), records: remote });
    }
    const operation = pendingSchema.parse(JSON.parse(String(init.body)));
    const receipt = receipts.get(operation.id);
    if (receipt) return Response.json({ revision: receipt });
    assert.equal(operation.revision, String(revision));
    remote = operation.records;
    receipts.set(operation.id, String(++revision));
    if (revision === 1) throw new Error("Lost server response");
    return Response.json({ revision: String(revision) });
  };
  try {
    let store = new Store(path);
    const { id } = store.invoke("addTask", { title: "Initial task" });
    await assert.rejects(new CloudSync(store, config, () => {}, request).run(), /Lost server response/);
    store = new Store(path);
    store.invoke("updateTask", { ...store.state().tasks[0], title: "Edited offline", id });
    assert.equal(await new CloudSync(store, config, () => {}, request).run(), "同期済み");
    assert.equal(remote.tasks.length, 1);
    assert.equal(remote.tasks[0].title, "Edited offline");
    assert.equal(store.syncData().sync?.pending, undefined);
    assert.equal(revision, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
