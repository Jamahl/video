import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blockSsim,
  computeFrameDiff,
  decodeGrayPng,
  meanAbsDiff,
  type DecodedGray,
} from "./frame-diff";

function gray(width: number, height: number, fill: (x: number, y: number) => number): DecodedGray {
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels[y * width + x] = Math.max(0, Math.min(255, Math.round(fill(x, y))));
    }
  }
  return { width, height, pixels };
}

describe("meanAbsDiff", () => {
  it("is 0 for identical buffers", () => {
    const a = new Uint8Array([10, 20, 30, 40]);
    const b = new Uint8Array([10, 20, 30, 40]);
    expect(meanAbsDiff(a, b)).toBe(0);
  });

  it("is 1 for fully inverted buffers", () => {
    const a = new Uint8Array([0, 0, 0, 0]);
    const b = new Uint8Array([255, 255, 255, 255]);
    expect(meanAbsDiff(a, b)).toBe(1);
  });

  it("averages per-pixel absolute difference / 255", () => {
    const a = new Uint8Array([0, 0, 0, 0]);
    const b = new Uint8Array([51, 51, 51, 51]); // 20% brighter
    expect(meanAbsDiff(a, b)).toBeCloseTo(0.2, 3);
  });

  it("throws on length mismatch", () => {
    expect(() => meanAbsDiff(new Uint8Array([1]), new Uint8Array([1, 2]))).toThrow(
      /length mismatch/,
    );
  });
});

describe("blockSsim", () => {
  it("returns 1 for identical images", () => {
    const a = gray(16, 16, (x, y) => (x * 13 + y * 17) & 0xff);
    const b = gray(16, 16, (x, y) => (x * 13 + y * 17) & 0xff);
    expect(blockSsim(a, b)).toBeCloseTo(1, 6);
  });

  it("drops well below 1 for a very different pair", () => {
    const a = gray(16, 16, () => 0);
    const b = gray(16, 16, () => 255);
    const s = blockSsim(a, b);
    // SSIM on a flat pair with no variance collapses to the luminance term,
    // which is ~ C1 / (μx² + μy² + C1). For (0, 255) that is ~1e-4 — call it
    // "very low" and don't pin the exact value.
    expect(s).toBeLessThan(0.01);
  });

  it("is higher for small perturbation than for a big one", () => {
    const base = gray(32, 32, (x, y) => (x * 7 + y * 11) % 200);
    const small = gray(32, 32, (x, y) => (x * 7 + y * 11) % 200 + 2);
    const big = gray(32, 32, (x, y) => ((x * 7 + y * 11) % 200 + 80) & 0xff);
    const sSmall = blockSsim(base, small);
    const sBig = blockSsim(base, big);
    expect(sSmall).toBeGreaterThan(sBig);
    expect(sSmall).toBeGreaterThan(0.9);
  });

  it("throws on dim mismatch", () => {
    const a = gray(16, 16, () => 0);
    const b = gray(16, 8, () => 0);
    expect(() => blockSsim(a, b)).toThrow(/dim mismatch/);
  });
});

describe("computeFrameDiff (mocked)", () => {
  it("aggregates mean SSIM and mean diff over sampled pairs", async () => {
    const samplePairedFrames = async () => [
      { t_s: 0.5, parent: Buffer.from("p0"), edited: Buffer.from("e0") },
      { t_s: 1.5, parent: Buffer.from("p1"), edited: Buffer.from("e1") },
    ];
    const decodeGray = async (png: Buffer, width: number): Promise<DecodedGray> => {
      // Return a uniform buffer derived from the input so paired calls
      // differ predictably.
      const v = png.toString().startsWith("p") ? 100 : 140;
      return gray(width, 8, () => v);
    };
    const res = await computeFrameDiff(
      "http://parent",
      "http://edited",
      { n: 2, decode_width: 16 },
      { samplePairedFrames, decodeGray },
    );
    expect(res.frames).toHaveLength(2);
    expect(res.frames[0].t_s).toBe(0.5);
    expect(res.frames[1].t_s).toBe(1.5);
    expect(res.mean_diff).toBeCloseTo(40 / 255, 5);
    // Identical flat colour per pair yields very-low SSIM (near zero) by
    // the same luminance collapse as the unit above; we just confirm it's
    // the aggregate over both pairs.
    expect(res.mean_ssim).toBeCloseTo(res.frames[0].ssim, 6);
  });

  it("throws when sampler returns no pairs", async () => {
    const samplePairedFrames = async () => [];
    await expect(
      computeFrameDiff("p", "e", { n: 2 }, { samplePairedFrames }),
    ).rejects.toThrow(/returned 0 pairs/);
  });

  it("rejects invalid n", async () => {
    await expect(computeFrameDiff("p", "e", { n: 0 })).rejects.toThrow(/invalid n/);
    await expect(computeFrameDiff("p", "e", { n: 33 })).rejects.toThrow(/invalid n/);
  });
});

const hasFfmpeg = (() => {
  const a = spawnSync("ffmpeg", ["-version"]);
  const b = spawnSync("ffprobe", ["-version"]);
  return a.status === 0 && b.status === 0;
})();

describe.skipIf(!hasFfmpeg)("frame-diff live ffmpeg", () => {
  let workdir: string;
  let clipA: string;
  let clipB: string;

  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), "ver-fdiff-"));
    clipA = join(workdir, "a.mp4");
    clipB = join(workdir, "b.mp4");
    const mk = (path: string, src: string) =>
      spawnSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-f",
          "lavfi",
          "-i",
          src,
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          path,
        ],
        { stdio: "inherit" },
      );
    if (mk(clipA, "testsrc2=size=320x180:rate=15:duration=3").status !== 0) {
      throw new Error("failed to synthesize clipA");
    }
    // Identical pattern but colour-negated so every frame differs.
    if (
      mk(clipB, "testsrc2=size=320x180:rate=15:duration=3,negate").status !== 0
    ) {
      throw new Error("failed to synthesize clipB");
    }
    if (!existsSync(clipA) || !existsSync(clipB)) {
      throw new Error("synthetic clips missing");
    }
  });

  afterAll(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  it("identical clip vs itself → mean_ssim ≈ 1, mean_diff ≈ 0", async () => {
    const res = await computeFrameDiff(clipA, clipA, { n: 3, decode_width: 128 });
    expect(res.frames).toHaveLength(3);
    expect(res.mean_ssim).toBeGreaterThan(0.99);
    expect(res.mean_diff).toBeLessThan(0.01);
  }, 30_000);

  it("negated clip differs — mean_diff > 0.3 and mean_ssim drops", async () => {
    const same = await computeFrameDiff(clipA, clipA, { n: 3, decode_width: 128 });
    const neg = await computeFrameDiff(clipA, clipB, { n: 3, decode_width: 128 });
    expect(neg.mean_diff).toBeGreaterThan(0.3);
    expect(neg.mean_ssim).toBeLessThan(same.mean_ssim);
  }, 30_000);

  it("decodeGrayPng returns a raster with the requested width", async () => {
    const png = (() => {
      const out = spawnSync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-ss",
          "0.5",
          "-i",
          clipA,
          "-frames:v",
          "1",
          "-f",
          "image2pipe",
          "-vcodec",
          "png",
          "-",
        ],
        { maxBuffer: 8 * 1024 * 1024 },
      );
      if (out.status !== 0) throw new Error("ffmpeg extract failed");
      return out.stdout;
    })();
    const decoded = await decodeGrayPng(png, 64);
    expect(decoded.width).toBe(64);
    expect(decoded.height).toBeGreaterThan(0);
    expect(decoded.pixels.length).toBe(decoded.width * decoded.height);
  }, 20_000);
});
