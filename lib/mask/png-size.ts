// Minimal PNG width/height probe.
//
// PNG layout (spec §11):
//   bytes 0-7   : signature 89 50 4E 47 0D 0A 1A 0A
//   bytes 8-11  : IHDR chunk length (always 13)
//   bytes 12-15 : "IHDR"
//   bytes 16-19 : width  (uint32 BE)
//   bytes 20-23 : height (uint32 BE)
//
// We only need the first 24 bytes, so callers can pass a `Range: bytes=0-31`
// fetch to keep the probe cheap.

export type ImageSize = { width: number; height: number };

export const PNG_MAGIC = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export function parsePngSize(buf: Uint8Array): ImageSize | null {
  if (buf.length < 24) return null;
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (buf[i] !== PNG_MAGIC[i]) return null;
  }
  if (
    buf[12] !== 0x49 || // I
    buf[13] !== 0x48 || // H
    buf[14] !== 0x44 || // D
    buf[15] !== 0x52 // R
  ) {
    return null;
  }
  const width =
    (buf[16] << 24) | (buf[17] << 16) | (buf[18] << 8) | buf[19];
  const height =
    (buf[20] << 24) | (buf[21] << 16) | (buf[22] << 8) | buf[23];
  if (width <= 0 || height <= 0) return null;
  return { width: width >>> 0, height: height >>> 0 };
}
