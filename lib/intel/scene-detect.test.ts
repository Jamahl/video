import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutsToShots, detectShots, parseSceneMetadata } from "./scene-detect";

describe("parseSceneMetadata", () => {
  it("pairs pts_time with the following scene_score line", () => {
    const stderr = [
      "[Parsed_metadata_1 @ 0x1] frame:0    pts:30720   pts_time:2",
      "[Parsed_metadata_1 @ 0x1] lavfi.scene_score=0.526417",
      "[Parsed_metadata_1 @ 0x1] frame:1    pts:45000   pts_time:3.5",
      "[Parsed_metadata_1 @ 0x1] lavfi.scene_score=0.4",
    ].join("\n");
    expect(parseSceneMetadata(stderr)).toEqual([
      { t_s: 2, score: 0.526417 },
      { t_s: 3.5, score: 0.4 },
    ]);
  });

  it("ignores unpaired frame or score lines", () => {
    const stderr = [
      "[Parsed_metadata_1 @ 0x1] lavfi.scene_score=0.6", // no frame line before
      "[Parsed_metadata_1 @ 0x1] frame:0    pts:0       pts_time:0.5",
      // no score follows
      "[Parsed_metadata_1 @ 0x1] frame:1    pts:1000    pts_time:1.5",
      "[Parsed_metadata_1 @ 0x1] lavfi.scene_score=0.9",
    ].join("\n");
    expect(parseSceneMetadata(stderr)).toEqual([{ t_s: 1.5, score: 0.9 }]);
  });
});

describe("cutsToShots", () => {
  it("brackets cuts with 0 and duration", () => {
    const shots = cutsToShots([{ t_s: 2, score: 0.5 }], 5, 0.25);
    expect(shots).toEqual([
      { index: 0, start_s: 0, end_s: 2 },
      { index: 1, start_s: 2, end_s: 5 },
    ]);
  });

  it("collapses near-duplicate cuts under min_shot_length", () => {
    const shots = cutsToShots(
      [
        { t_s: 2, score: 0.5 },
        { t_s: 2.1, score: 0.4 },
      ],
      5,
      0.5,
    );
    expect(shots).toHaveLength(2);
    expect(shots[0].end_s).toBe(2);
  });

  it("returns a single shot when there are no cuts", () => {
    expect(cutsToShots([], 5, 0.25)).toEqual([
      { index: 0, start_s: 0, end_s: 5 },
    ]);
  });

  it("drops a trailing cut that would yield a sub-minimum tail", () => {
    const shots = cutsToShots([{ t_s: 4.9, score: 0.9 }], 5, 0.25);
    expect(shots).toEqual([{ index: 0, start_s: 0, end_s: 5 }]);
  });
});

const hasFfmpeg = (() => {
  const a = spawnSync("ffmpeg", ["-version"]);
  const b = spawnSync("ffprobe", ["-version"]);
  return a.status === 0 && b.status === 0;
})();

describe.skipIf(!hasFfmpeg)("detectShots (ffmpeg, synth 2-shot clip)", () => {
  let workdir: string;
  let twoShotPath: string;
  let oneShotPath: string;

  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), "intel-scene-test-"));
    const a = join(workdir, "a.mp4");
    const b = join(workdir, "b.mp4");
    twoShotPath = join(workdir, "two.mp4");
    oneShotPath = join(workdir, "one.mp4");
    mustRun([
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "smptebars=size=320x180:rate=15:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      a,
    ]);
    mustRun([
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=red:size=320x180:rate=15:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      b,
    ]);
    const list = join(workdir, "list.txt");
    mustRun([
      "bash",
      "-c",
      `printf "file '%s'\\nfile '%s'\\n" "${a}" "${b}" > "${list}"`,
    ]);
    mustRun([
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      list,
      "-c",
      "copy",
      twoShotPath,
    ]);
    mustRun([
      "ffmpeg",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "smptebars=size=320x180:rate=15:duration=3",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      oneShotPath,
    ]);
    if (!existsSync(twoShotPath) || !existsSync(oneShotPath)) {
      throw new Error("failed to build synth fixtures");
    }
  });

  afterAll(() => rmSync(workdir, { recursive: true, force: true }));

  it("detects a single cut at the concat boundary", async () => {
    const shots = await detectShots(twoShotPath, { threshold: 0.3 });
    expect(shots).toHaveLength(2);
    expect(shots[0].start_s).toBe(0);
    expect(shots[1].start_s).toBeCloseTo(2, 0);
  }, 20_000);

  it("returns a single shot for a single-shot clip", async () => {
    const shots = await detectShots(oneShotPath, { threshold: 0.3 });
    expect(shots).toHaveLength(1);
  }, 20_000);
});

function mustRun(cmd: string[]): void {
  const res = spawnSync(cmd[0], cmd.slice(1), { stdio: "inherit" });
  if (res.status !== 0) throw new Error(`cmd failed: ${cmd.join(" ")}`);
}
