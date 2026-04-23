// SG-3: classical ground-plane + horizon derivation.
//
// Pure CPU, no ML. Given one or more depth frames (depth map per pixel, row-major,
// higher values = farther from camera), fit a least-squares plane `d = a*x + b*y + c`
// to points in the bottom fraction of the frame, then derive:
//   - the plane normal in (x, y, depth) space
//   - the horizon row (where the plane reaches a high-percentile depth of the frame)
//   - mean depth of the sampled ground region
//
// Called by SG-4 after SG-1 hands off a decoded depth asset. SG-4 is responsible
// for decoding the depth video into DepthFrame[]; this module is a pure function.

export type DepthFrame = {
  width: number;
  height: number;
  /** Row-major, top-to-bottom. Length MUST equal width * height. Higher = farther. */
  data: ArrayLike<number>;
};

export type GroundPlane = {
  /** Unit normal in (x, y, depth) space. */
  normal: [number, number, number];
  /** Horizon row as a ratio of image height. 0 = top, 1 = bottom. Clamped to [0, 1]. */
  horizon_y_ratio: number;
  /** Horizon row in pixel coordinates (rounded). Matches PRD §5 `ground_plane.y_horizon_px`. */
  y_horizon_px: number;
  /** Mean depth of the sampled ground region. */
  ground_depth_mean: number;
  /** Raw plane coefficients in pixel coords: d ≈ a*x + b*y + c. */
  plane: { a: number; b: number; c: number };
  /** Number of (x, y, d) samples used. */
  samples: number;
};

export type FitGroundPlaneOptions = {
  /** Fraction of the image (from the bottom) used for fitting. Default 1/3. */
  bottomRatio?: number;
  /** Sub-sample step in pixels (both axes). Default 4. */
  sampleStride?: number;
  /**
   * Depth percentile over all sampled pixels that defines "horizon depth".
   * Horizon row = y where plane(W/2, y) equals this depth. Default 0.95.
   */
  horizonPercentile?: number;
};

const DEFAULTS = {
  bottomRatio: 1 / 3,
  sampleStride: 4,
  horizonPercentile: 0.95,
} as const;

export function fitGroundPlane(
  frames: DepthFrame[],
  options: FitGroundPlaneOptions = {},
): GroundPlane {
  if (!frames || frames.length === 0) {
    throw new Error("fitGroundPlane: at least one frame is required");
  }

  const bottomRatio = clamp01(options.bottomRatio ?? DEFAULTS.bottomRatio);
  const stride = Math.max(1, Math.floor(options.sampleStride ?? DEFAULTS.sampleStride));
  const horizonPercentile = clamp01(options.horizonPercentile ?? DEFAULTS.horizonPercentile);

  // Accumulators for the 3x3 normal-equations system.
  let sxx = 0, sxy = 0, sx = 0;
  let syy = 0, sy = 0;
  let n = 0;
  let sxd = 0, syd = 0, sd = 0;

  const allDepths: number[] = [];
  const groundDepths: number[] = [];
  let frameWidth = 0;
  let frameHeight = 0;

  for (const f of frames) {
    validateFrame(f);
    frameWidth = f.width;
    frameHeight = f.height;
    const bottomStart = Math.floor(f.height * (1 - bottomRatio));

    // Collect every sampled depth for the percentile calculation (both
    // ground and non-ground). The bottom-only samples feed the plane fit.
    for (let y = 0; y < f.height; y += stride) {
      for (let x = 0; x < f.width; x += stride) {
        const d = f.data[y * f.width + x];
        if (!Number.isFinite(d)) continue;
        allDepths.push(d);
        if (y >= bottomStart) {
          sxx += x * x;
          sxy += x * y;
          sx += x;
          syy += y * y;
          sy += y;
          n += 1;
          sxd += x * d;
          syd += y * d;
          sd += d;
          groundDepths.push(d);
        }
      }
    }
  }

  if (n < 3) {
    throw new Error(
      `fitGroundPlane: need ≥3 ground samples (have ${n}); check bottomRatio/stride/frame size`,
    );
  }

  // Solve [[sxx sxy sx][sxy syy sy][sx sy n]] · [a b c]^T = [sxd syd sd]^T
  const m: Matrix3 = [
    [sxx, sxy, sx],
    [sxy, syy, sy],
    [sx, sy, n],
  ];
  const rhs: Vector3 = [sxd, syd, sd];
  const det = det3(m);

  let a = 0;
  let b = 0;
  let c = 0;
  if (Math.abs(det) < 1e-9) {
    // Degenerate geometry (e.g. single pixel row). Fall back to a flat plane
    // at the mean depth. Normal points straight along the camera axis.
    c = sd / n;
  } else {
    a = det3(replaceCol(m, 0, rhs)) / det;
    b = det3(replaceCol(m, 1, rhs)) / det;
    c = det3(replaceCol(m, 2, rhs)) / det;
  }

  // Plane d = a*x + b*y + c ↔ a*x + b*y − d + c = 0.
  // Gradient of (d − (a*x+b*y+c)) is (−a, −b, 1); normal points along gradient.
  const normal = normalize3(-a, -b, 1);

  const horizonDepth = percentile(allDepths, horizonPercentile);
  const xMid = frameWidth > 0 ? (frameWidth - 1) / 2 : 0;
  let horizonY: number;
  if (Math.abs(b) < 1e-6) {
    // No useful vertical depth gradient — horizon undefined. Fall back to top.
    horizonY = 0;
  } else {
    horizonY = (horizonDepth - a * xMid - c) / b;
  }
  const heightDenom = Math.max(1, frameHeight);
  const horizonRatio = clamp01(horizonY / heightDenom);
  const y_horizon_px = Math.round(horizonRatio * heightDenom);

  const groundDepthMean =
    groundDepths.reduce((acc, v) => acc + v, 0) / groundDepths.length;

  return {
    normal,
    horizon_y_ratio: horizonRatio,
    y_horizon_px,
    ground_depth_mean: groundDepthMean,
    plane: { a, b, c },
    samples: n,
  };
}

// ----- helpers ----------------------------------------------------------

function validateFrame(f: DepthFrame): void {
  if (!Number.isInteger(f.width) || f.width <= 0) {
    throw new Error(`invalid depth frame width: ${f.width}`);
  }
  if (!Number.isInteger(f.height) || f.height <= 0) {
    throw new Error(`invalid depth frame height: ${f.height}`);
  }
  if (f.data.length !== f.width * f.height) {
    throw new Error(
      `depth frame data length ${f.data.length} ≠ width*height ${f.width * f.height}`,
    );
  }
}

type Vector3 = [number, number, number];
type Matrix3 = [Vector3, Vector3, Vector3];

function det3(m: Matrix3): number {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

function replaceCol(m: Matrix3, col: 0 | 1 | 2, v: Vector3): Matrix3 {
  const out: Matrix3 = [
    [m[0][0], m[0][1], m[0][2]],
    [m[1][0], m[1][1], m[1][2]],
    [m[2][0], m[2][1], m[2][2]],
  ];
  out[0][col] = v[0];
  out[1][col] = v[1];
  out[2][col] = v[2];
  return out;
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const mag = Math.hypot(x, y, z);
  if (mag < 1e-12) return [0, 0, 1];
  // `+ 0` kills negative zero so deep-equal comparisons are stable.
  return [x / mag + 0, y / mag + 0, z / mag + 0];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp01(p) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const t = idx - lo;
  return sorted[lo] * (1 - t) + sorted[hi] * t;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}
