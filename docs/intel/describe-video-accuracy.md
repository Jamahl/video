# describe_video accuracy — INTEL-1

Run via `pnpm tsx scripts/intel/describe-accuracy.ts` inside the INTEL worktree.
Passes when the summary, objects list, or shot summaries contain any
`keywords_any` entry from `fixtures/intel-describe/manifest.json`.

Result: **7 / 10** passed. PRD §INTEL-1 end requires ≥7/10.

Run timestamp (UTC): 2026-04-23T12:05:10.813Z

## 01_smpte_bars — PASS

- **Label:** SMPTE color bars — classic test pattern, vertical bars in rainbow order with pluge below
- **Matched keyword:** color bars
- **Latency:** 3592 ms
- **Summary:** The video consists of a static display of color bars, commonly used as a test pattern in video production. The mood is neutral and technical, with no notable motion or activity.
- **Objects:** color bars

## 02_testsrc2 — PASS

- **Label:** ffmpeg testsrc2 rainbow pattern with gray band and a scrolling tile
- **Matched keyword:** gradient
- **Latency:** 4117 ms
- **Summary:** The video features a colorful, abstract pattern with vertical stripes in various colors. Overlaid on the stripes are moving geometric shapes, including a diagonal gradient line and a grid of squares. The mood is dynamic and vibrant, with continuous motion throughout.
- **Objects:** vertical color stripes, diagonal gradient line, grid of squares, moving geometric shapes

## 03_mandelbrot — PASS

- **Label:** Mandelbrot fractal — animated zoom into colored spirals
- **Matched keyword:** fractal
- **Latency:** 7089 ms
- **Summary:** The video features a colorful fractal animation with vibrant green, red, and orange hues against a pink background. The fractal pattern gradually zooms in, revealing intricate details and shapes. The mood is dynamic and visually engaging, with smooth motion throughout.
- **Objects:** fractal pattern, green and red hues, pink background

## 04_rgb_stripes — FAIL

- **Label:** RGB test pattern — three vertical stripes: red, green, blue
- **Matched keyword:** —
- **Latency:** 2512 ms
- **Summary:** The video consists of a static image displaying three horizontal color bands: red at the top, green in the middle, and blue at the bottom. There is no motion or change throughout the video, creating a calm and static mood.
- **Objects:** red band, green band, blue band

## 05_life — FAIL

- **Label:** Conway's Game of Life — black-and-white cellular automaton evolving over time
- **Matched keyword:** —
- **Latency:** 5269 ms
- **Summary:** The video shows a continuous pattern of white particles moving randomly against a black background. The mood is calm and abstract, with the particles creating a dynamic visual effect. There is no notable change in the pattern or motion throughout the clip.
- **Objects:** white particles, black background

## 06_cellauto — PASS

- **Label:** Elementary cellular automaton (rule 30) — triangular black-and-white pattern scrolling vertically
- **Matched keyword:** pattern
- **Latency:** 6010 ms
- **Summary:** The video consists of a series of abstract, intricate patterns that shift slightly over time. The mood is neutral and visually stimulating, with no discernible location or characters. The motion is subtle, with patterns evolving gradually.
- **Objects:** —

## 07_sierpinski — PASS

- **Label:** Sierpinski fractal — recursive triangular self-similar pattern
- **Matched keyword:** sierpinski
- **Latency:** 5383 ms
- **Summary:** The video features a zooming animation of a complex fractal pattern, likely a Sierpinski carpet. The pattern is black and white, with intricate geometric shapes that become more detailed as the zoom progresses. The mood is abstract and mesmerizing, with a continuous motion inward.
- **Objects:** fractal pattern, geometric shapes

## 08_color_spectrum — PASS

- **Label:** Color spectrum — smooth rainbow gradient sweeping across the frame
- **Matched keyword:** gradient
- **Latency:** 4867 ms
- **Summary:** The video displays a continuous gradient of colors transitioning smoothly from red to violet. The mood is calm and visually engaging, with no notable motion other than the color shift.
- **Objects:** color gradient

## 09_gradient — PASS

- **Label:** Two-color gradient (blue → orange) filling the frame
- **Matched keyword:** gradient
- **Latency:** 2799 ms
- **Summary:** The video consists of a static gradient background transitioning smoothly from orange to blue. There is no notable motion or change in the scene, maintaining a calm and serene mood throughout.
- **Objects:** —

## 10_zoneplate — FAIL

- **Label:** Zone plate — concentric grayscale rings / moiré ring pattern
- **Matched keyword:** —
- **Latency:** 3871 ms
- **Summary:** The video features a person performing a dance routine in a studio setting. The mood is energetic and lively, with the dancer moving dynamically across the floor. The background is minimal, focusing attention on the dancer's movements.
- **Objects:** dance studio, dancer, black shirt, white sneakers
