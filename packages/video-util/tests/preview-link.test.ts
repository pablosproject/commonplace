import { describe, expect, test } from "vitest";
import { decodePreviewHash, encodePreview, parseRecap } from "../src/index";
import { point, recap, testVectorRecap } from "./fixtures";

const testVectorPayload =
  "bZJBaxsxEIX_yjAXX5b1xsFxEZRSEnpoe6rTQhpy0EpjS1irMZrZXYzxfy_rJE2Lc9OA3nufnuaI4gJ19hcViZzR4FXdYIVD9MRojhg9Gvz55UP_4-b3zbfvDivsS0KDQXUvZj4fx7E-cK99S7Xjbj5adeHT8PF_jUZNhAbXSgPBV25lBoumWcJabd5w8XDLXUfZUUdZ4bP3hUTwVKFtRYt1igbvQyECUS6RBDaFuxenFDcEtuVewXHO5DTmLWgg8KxSQeKBwGYPiUWq88mT1VBjhZ2N-d7uyI72gAYfuC-gsSOIAil2UclXIAye80xhtKIEUSHFYcoQ7ogzASWhmZxBJtMQtyHFbVBB83jEyQ8NNo1plqZZYYVCjrMXNNfN6q2d20t4rNCTuBL3-vw_D9yDsxk4p8Pra__ehsS8m-StdbvRFi81np7OcZP8leY57W6qACvcc8wXoFcLc734F3S1XLyBvtfSBendubEUB3q_ptPThOY4u9S_LN9a7QFCn7flUMN52DCnKKHG0x8";
const testVectorHash = `#v=1&d=${testVectorPayload}`;

describe("preview links", () => {
  test("round-trips an encoded value", async () => {
    const encoded = await encodePreview(recap);

    expect(encoded.version).toBe("1");
    expect(encoded.payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(encoded.hash).toBe(`#v=1&d=${encoded.payload}`);
    expect(await decodePreviewHash(encoded.hash)).toEqual(recap);
  });

  test("rejects unsupported or incomplete fragments", async () => {
    await expect(decodePreviewHash("#v=2&d=abc")).rejects.toThrow();
    await expect(decodePreviewHash("#v=1")).rejects.toThrow();
  });

  test("rejects a truncated payload", async () => {
    const encoded = await encodePreview(recap);

    await expect(
      decodePreviewHash(encoded.hash.slice(0, -10)),
    ).rejects.toThrow();
  });

  test("stops decompression past the size limit", async () => {
    const encoded = await encodePreview({ padding: "a".repeat(2_000_000) });

    expect(encoded.hash.length).toBeLessThan(10_000);
    await expect(decodePreviewHash(encoded.hash)).rejects.toThrow(/too large/);
  });

  test("exports recap validation separately from decoding", async () => {
    const encoded = await encodePreview({ ...recap, schemaVersion: "2.0" });

    await expect(decodePreviewHash(encoded.hash)).resolves.toMatchObject({
      schemaVersion: "2.0",
    });
    expect(() => parseRecap({ ...recap, schemaVersion: "2.0" })).toThrow();
  });

  test("rejects mismatched timepoint values through recap validation", () => {
    expect(() =>
      parseRecap({
        ...recap,
        highlights: [{ ...point, seconds: 2 }],
      }),
    ).toThrow(/Timestamp mismatch/);
  });
});

describe("preview link test vector", () => {
  test("decodes to exactly the documented recap", async () => {
    const decoded = await decodePreviewHash(testVectorHash);

    expect(JSON.stringify(decoded)).toBe(JSON.stringify(testVectorRecap));
    expect(parseRecap(decoded)).toEqual(testVectorRecap);
  });

  test("rejects an unsupported version", async () => {
    await expect(
      decodePreviewHash(`#v=2&d=${testVectorPayload}`),
    ).rejects.toThrow(/Unsupported or incomplete/);
  });

  test("rejects a fragment without data", async () => {
    await expect(decodePreviewHash("#v=1")).rejects.toThrow(
      /Unsupported or incomplete/,
    );
  });

  test("rejects the link with its last 50 characters removed", async () => {
    await expect(
      decodePreviewHash(testVectorHash.slice(0, -50)),
    ).rejects.toThrow();
  });

  test("rejects an unknown schemaVersion or field in the decoded recap", async () => {
    const decoded = parseRecap(await decodePreviewHash(testVectorHash));

    expect(() => parseRecap({ ...decoded, schemaVersion: "2.0" })).toThrow();
    expect(() => parseRecap({ ...decoded, extra: true })).toThrow();
  });
});
