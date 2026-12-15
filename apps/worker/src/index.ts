import { Hono } from "hono";
import { api } from "./api";
import { deleteExpiredSyncParts } from "./syncGroups";

const app = new Hono<{ Bindings: Env }>();

app.route("/api", api);
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default Object.assign(app, {
  async scheduled({ scheduledTime }, env) {
    if (env.LIBRARY_SYNC) {
      await deleteExpiredSyncParts(env.LIBRARY_SYNC, scheduledTime);
    }
  },
} satisfies ExportedHandler<Env>);
