import type { MiddlewareHandler } from "hono";

export function rateLimit(
  binding: "CREATE_LIMITER" | "READ_LIMITER" | "SYNC_WRITE_LIMITER",
): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const ip = c.req.header("CF-Connecting-IP");
    if (!ip) {
      return next();
    }

    const limiter = c.env[binding];
    if (!limiter) {
      throw new Error(`Missing rate limit binding ${binding}`);
    }

    const { success } = await limiter.limit({ key: ip });
    if (!success) {
      return c.json({ error: "Too many requests" }, 429, {
        "Retry-After": "60",
      });
    }

    return next();
  };
}
