import type { SyncDataset, syncRecordSchema } from "@commonplace/video-util";
import { DurableObject } from "cloudflare:workers";
import type { z } from "zod";

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const EXPIRY_RETRY_MS = 24 * 60 * 60 * 1000;

type SyncRecord = z.infer<typeof syncRecordSchema>;

export class SyncGroup extends DurableObject<Env> {
  read(dataset: SyncDataset) {
    return this.ctx.storage.kv.get<SyncRecord>(dataset);
  }

  write(dataset: SyncDataset, record: SyncRecord) {
    // The transaction stores the record and its expiry together or not at all;
    // no other await inside it lets a write intervene after the version check.
    return this.ctx.storage.transaction(async () => {
      const current = this.ctx.storage.kv.get<SyncRecord>(dataset);
      if (current && current.version >= record.version) {
        return false;
      }

      this.ctx.storage.kv.put(dataset, record);
      await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);

      return true;
    });
  }

  async alarm() {
    // The runtime gives up after a few retries, long before a daily quota resets.
    try {
      await this.ctx.storage.deleteAll();
    } catch (error) {
      console.error("Sync group expiry failed", error);
      await this.ctx.storage.setAlarm(Date.now() + EXPIRY_RETRY_MS);
    }
  }
}
