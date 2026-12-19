import { SYNC_RESOURCE } from "@commonplace/video-util";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/api";

afterEach(() => {
  vi.restoreAllMocks();
});

it("returns a generic 500 that leaks nothing when storage fails", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const brokenKv = {
    getWithMetadata: () => Promise.reject(new Error("secret-detail")),
  } as unknown as KVNamespace;

  const response = await api.request(
    "/r/AAAAAAAAAAAAAAAAAAAAAA",
    {},
    { SHORT_LINKS: brokenKv },
  );

  expect(response.status).toBe(500);
  const body = await response.text();
  expect(JSON.parse(body)).toEqual({ error: "Something went wrong" });
  expect(body).not.toContain("secret-detail");
  expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
    "secret-detail",
  );
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
});

it.each(["GET", "PUT"])(
  "answers %s with a generic 500 when sync storage fails",
  async (method) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fail = () => Promise.reject(new Error("secret-detail"));
    const readLimit = vi.fn(async () => ({ success: true }));
    const writeLimit = vi.fn(async () => ({ success: true }));

    const response = await api.request(
      `${SYNC_RESOURCE}/library`,
      {
        method,
        headers: {
          Authorization: `Bearer ${"K".repeat(43)}`,
          "CF-Connecting-IP": "127.0.0.1",
          "Content-Type": "application/json",
        },
        body:
          method === "PUT"
            ? JSON.stringify({ version: 1, data: "A".repeat(64) })
            : undefined,
      },
      {
        LIBRARY_SYNC: { getByName: () => ({ read: fail, write: fail }) },
        READ_LIMITER: { limit: readLimit },
        SYNC_WRITE_LIMITER: { limit: writeLimit },
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Something went wrong" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(readLimit).toHaveBeenCalledTimes(method === "GET" ? 1 : 0);
    expect(writeLimit).toHaveBeenCalledTimes(method === "PUT" ? 1 : 0);
  },
);
