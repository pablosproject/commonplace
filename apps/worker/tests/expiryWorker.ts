import { SyncGroup as DeployedSyncGroup } from "../src/syncGroup";

export { default } from "../src/index";

export class SyncGroup extends DeployedSyncGroup {
  alarmTime() {
    return this.ctx.storage.getAlarm();
  }

  expireNow() {
    return this.ctx.storage.setAlarm(Date.now());
  }
}
