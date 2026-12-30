import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "./store";
import { emptyRecords, mergeRecords, receiptSchema, sameRecords, snapshotSchema, type ConflictChoice } from "./sync-data";

export const cloudConfigSchema = z.object({
  url: z.url().transform(value => new URL(value)).refine(url =>
    url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash,
  ).transform(url => url.origin),
  key: z.string().regex(/^[a-f0-9]{64}$/),
});

export class CloudSync {
  private running?: Promise<string>;

  constructor(
    private store: Store,
    private config: z.output<typeof cloudConfigSchema>,
    private changed: () => void,
    private request = fetch,
  ) {}

  run(choice?: ConflictChoice) {
    this.running ??= this.synchronize(choice).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async synchronize(choice?: ConflictChoice) {
    const target = this.config.url;
    const endpoint = new URL("/api/sync", target);
    const headers = { Authorization: "Bearer " + this.config.key, "Content-Type": "application/json" };
    for (let attempt = 0; attempt < 5; attempt++) {
      const { sync } = this.store.syncData();
      if (sync && sync.target !== target) return "保存済みの同期先と設定が一致しません";
      if (sync?.pending) {
        const response = await this.request(endpoint, {
          method: "PUT", headers, redirect: "error", signal: AbortSignal.timeout(20000),
          body: JSON.stringify(sync.pending),
        });
        if (response.status === 409) {
          this.store.saveSync({ ...sync, pending: undefined });
          continue;
        }
        if (!response.ok) return `送信できませんでした (HTTP ${response.status})`;
        const { revision } = receiptSchema.parse(await response.json());
        this.store.saveSync({ target, revision, records: sync.pending.records });
        continue;
      }
      const initial = { target, revision: "0", records: emptyRecords };
      const base = sync ?? initial;
      const pullUrl = new URL(endpoint);
      if (sync) pullUrl.searchParams.set("revision", base.revision);
      const response = await this.request(pullUrl, { headers, redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!response.ok && response.status !== 304) return `取得できませんでした (HTTP ${response.status})`;
      const cloud = response.status === 304 ? base : snapshotSchema.parse(await response.json());
      const { tasks, sessions } = this.store.syncData();
      const local = { tasks, sessions };
      if (response.status === 304 && sameRecords(local, base.records)) return "同期済み";
      const { records, conflicts } = mergeRecords(base.records, local, cloud.records, choice);
      if (conflicts && !choice) return `競合が ${conflicts} 件あります`;
      choice = undefined;
      const pending = sameRecords(records, cloud.records) ? undefined : { id: randomUUID(), revision: cloud.revision, records };
      if (!this.store.saveSync({ target, ...cloud, pending }, records)) return "作業中のタスクが変更されました。計測終了後に同期します";
      if (!sameRecords(local, records)) this.changed();
      if (!pending) return "同期済み";
    }
    return "更新が重なりました。次回に再試行します";
  }
}
