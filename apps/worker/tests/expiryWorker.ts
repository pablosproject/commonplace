import { SyncGroup as DeployedSyncGroup } from "../src/syncGroup";

export { default } from "../src/index";

export class SyncGroup extends DeployedSyncGroup {
  alarmTime() {
    return this.ctx.storage.getAlarm();
  }

  async breakStorage(method: "deleteAll" | "setAlarm") {
    this.ctx.storage[method] = () => Promise.reject(new Error("injected"));
  }

  expireNow() {
    return this.ctx.storage.setAlarm(Date.now());
  }
}
