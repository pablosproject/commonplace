import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Recap } from "@commonplace/video-util";
import { runYoutubeRecapCommand } from "../src/command.js";

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "commonplace-cli-"));
  writeFileSync(join(workDir, "transcript.txt"), "[00:00:01] Hello\n");
  writeFileSync(
    join(workDir, "video-info.json"),
    JSON.stringify({
      id: "UF8uR6Z6KLc",
      webpage_url: "https://www.youtube.com/watch?v=UF8uR6Z6KLc",
      title: "Steve Jobs' 2005 Stanford Commencement Address",
    }),
  );
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

test("rejects a recap that still has stub placeholders", async () => {
  await runYoutubeRecapCommand(["generate-json-stub"], {}, workDir);

  await expect(
    runYoutubeRecapCommand(["validate"], {}, workDir),
  ).rejects.toThrow(/TODO placeholders[\s\S]*\/abstract/);
  await expect(
    runYoutubeRecapCommand(["link"], { RECAP_NO_OPEN: "1" }, workDir),
  ).rejects.toThrow(/TODO placeholders/);
});

describe("rejects a recap whose timepoints break the timeline", () => {
  const samplesDir = fileURLToPath(
    new URL("../../../data/samples", import.meta.url),
  );
  const sample: Recap = JSON.parse(
    readFileSync(
      join(samplesDir, readdirSync(samplesDir)[0], "video-recap-data.json"),
      "utf8",
    ),
  );

  const point = (seconds: number) => {
    const time = [seconds / 3600, (seconds % 3600) / 60, seconds % 60]
      .map((part) => String(Math.floor(part)).padStart(2, "0"))
      .join(":");
    return { time, seconds, title: "Point", description: "Description" };
  };

  const validate = (recap: Recap) => {
    writeFileSync(
      join(workDir, "video-recap-data.json"),
      JSON.stringify(recap),
    );
    return runYoutubeRecapCommand(["validate"], {}, workDir);
  };

  test("sections out of order", async () => {
    await expect(
      validate({
        ...sample,
        sections: [
          { title: "One", points: [point(0)] },
          { title: "Two", points: [point(600)] },
          { title: "Three", points: [point(300)] },
        ],
      }),
    ).rejects.toThrow(
      "- /sections/2/points/0/seconds Section starts at 300, before the previous section's start at 600",
    );
  });

  test("points out of order within a section", async () => {
    await expect(
      validate({
        ...sample,
        sections: [{ title: "One", points: [point(0), point(120), point(60)] }],
      }),
    ).rejects.toThrow(
      "- /sections/0/points/2/seconds 60 is before the previous point at 120",
    );
  });

  test("timepoints past the video duration", async () => {
    const error = validate({
      ...sample,
      video: {
        ...sample.video,
        duration: { seconds: 900, formatted: "00:15:00" },
      },
      highlights: [point(1200)],
      sections: [{ title: "One", points: [point(0), point(901)] }],
    });

    await expect(error).rejects.toThrow(
      "- /highlights/0/seconds 1200 is past the video duration of 900 seconds",
    );
    await expect(error).rejects.toThrow(
      "- /sections/0/points/1/seconds 901 is past the video duration of 900 seconds",
    );
  });

  test("accepts equal timepoints and any timepoint without a duration", async () => {
    await expect(
      validate({
        ...sample,
        video: { ...sample.video, duration: undefined },
        highlights: [point(5000)],
        sections: [
          { title: "One", points: [point(0), point(60), point(60)] },
          { title: "Two", points: [point(60)] },
        ],
      }),
    ).resolves.toBeDefined();
  });
});
