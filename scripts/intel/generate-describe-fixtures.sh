#!/usr/bin/env bash
# Synthesize 10 diverse short clips used by the INTEL-1 accuracy probe.
# Each clip is 3 s @ 24 fps, H.264 yuv420p, 640x360. Uses lavfi sources only
# so CI has zero external dependencies (homebrew ffmpeg ships without
# libfreetype, so no drawtext). Diversity covers color bars, fractals,
# cellular automata, gradients, and noise patterns — each is easy for a
# human to label.

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="$DIR/fixtures/intel-describe"
mkdir -p "$OUT"

COMMON=(-hide_banner -loglevel error -y)

make_clip() {
  local name="$1"
  local filter="$2"
  ffmpeg "${COMMON[@]}" -f lavfi -i "$filter" \
    -t 3 -r 24 -c:v libx264 -pix_fmt yuv420p -movflags +faststart "$OUT/$name.mp4"
}

#  1 — SMPTE color bars
make_clip "01_smpte_bars" "smptebars=size=640x360:rate=24"

#  2 — testsrc2: rainbow pattern + moving tile
make_clip "02_testsrc2" "testsrc2=size=640x360:rate=24"

#  3 — Mandelbrot zoom
make_clip "03_mandelbrot" "mandelbrot=size=640x360:rate=24:maxiter=800"

#  4 — RGB test pattern (vertical R/G/B stripes)
make_clip "04_rgb_stripes" "rgbtestsrc=size=640x360:rate=24"

#  5 — Conway's Game of Life (black & white)
make_clip "05_life" \
  "life=size=640x360:rate=24:mold=10:life_color=#FFFFFF:death_color=#000000:rule=B3/S23,format=yuv420p"

#  6 — Elementary cellular automaton (rule 30)
make_clip "06_cellauto" "cellauto=size=640x360:rate=24:rule=30,format=yuv420p"

#  7 — Sierpinski fractal
make_clip "07_sierpinski" "sierpinski=size=640x360:rate=24,format=yuv420p"

#  8 — Color spectrum (horizontal rainbow)
make_clip "08_color_spectrum" "colorspectrum=size=640x360:rate=24,format=yuv420p"

#  9 — Horizontal gradient (2-color diagonal)
make_clip "09_gradient" \
  "gradients=size=640x360:rate=24:duration=3:c0=0x0ea5e9:c1=0xf97316,format=yuv420p"

# 10 — Zone plate (concentric ring interference)
make_clip "10_zoneplate" "zoneplate=size=640x360:rate=24,format=yuv420p"

echo
echo "wrote 10 clips to $OUT"
ls -la "$OUT"
