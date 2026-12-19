import type { SyncPart, syncRecordSchema } from "@commonplace/video-util";
import { DurableObject } from "cloudflare:workers";
import type { z } from "zod";

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type SyncRecord = z.infer<typeof syncRecordSchema>;

export class SyncGroup extends DurableObject<Env> {
  read(part: SyncPart) {
    return this.ctx.storage.kv.get<SyncRecord>(part);
  }

  async write(part: SyncPart, record: SyncRecord) {
    // No await from the version check to the alarm, so no other write can intervene.
    const current = this.ctx.storage.kv.get<SyncRecord>(part);
    if (current && current.version >= record.version) {
      return false;
    }

    this.ctx.storage.kv.put(part, record);
    await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);

    return true;
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
