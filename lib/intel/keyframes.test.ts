import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evenlySpacedTimestamps, sampleKeyframes } from "./keyframes";

describe("evenlySpacedTimestamps", () => {
  it("returns n timestamps inside (0, duration)", () => {
    const ts = evenlySpacedTimestamps(10, 4);
    expect(ts).toHaveLength(4);
    for (const t of ts) {
      expect(t).toBeGreaterThan(0);
      expect(t).toBeLessThan(10);
    }
  });

  it("is symmetric around duration/2", () => {
    const ts = evenlySpacedTimestamps(10, 4);
    const sum = ts[0] + ts[3];
    expect(sum).toBeCloseTo(10, 5);
  });
});

const hasFfmpeg = (() => {
  const a = spawnSync("ffmpeg", ["-version"]);
  const b = spawnSync("ffprobe", ["-version"]);
  return a.status === 0 && b.status === 0;
})();

describe.skipIf(!hasFfmpeg)("sampleKeyframes (ffmpeg)", () => {
  let workdir: string;
  let clipPath: string;

  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), "intel-kf-test-"));
    clipPath = join(workdir, "testsrc.mp4");
    // 3-second 640x360 synthetic clip. Small enough for a unit test.
    const res = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x180:rate=15:duration=3",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        clipPath,
      ],
      { stdio: "inherit" },
    );
    if (res.status !== 0 || !existsSync(clipPath)) {
      throw new Error("failed to synthesize testsrc clip");
    }
  });

  afterAll(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  it("emits N PNG buffers with monotonically increasing timestamps", async () => {
    const frames = await sampleKeyframes(clipPath, { n: 4, max_width: 160 });
    expect(frames).toHaveLength(4);
    for (let i = 0; i < frames.length; i++) {
      expect(frames[i].index).toBe(i);
      expect(frames[i].png.length).toBeGreaterThan(200);
      // PNG magic bytes
      expect(frames[i].png.slice(0, 4).toString("hex")).toBe("89504e47");
      if (i > 0) expect(frames[i].t_s).toBeGreaterThan(frames[i - 1].t_s);
    }
  }, 20_000);
});
