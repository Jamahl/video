import { describe, expect, it } from "vitest";
import { parsePngSize, PNG_MAGIC } from "./png-size";

function makePngHeader(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(24);
  buf.set(PNG_MAGIC, 0);
  // bytes 8-11: chunk length (13) — not strictly validated but set for realism
  buf[8] = 0;
  buf[9] = 0;
  buf[10] = 0;
  buf[11] = 13;
  buf[12] = 0x49; // I
  buf[13] = 0x48; // H
  buf[14] = 0x44; // D
  buf[15] = 0x52; // R
  buf[16] = (width >>> 24) & 0xff;
  buf[17] = (width >>> 16) & 0xff;
  buf[18] = (width >>> 8) & 0xff;
  buf[19] = width & 0xff;
  buf[20] = (height >>> 24) & 0xff;
  buf[21] = (height >>> 16) & 0xff;
  buf[22] = (height >>> 8) & 0xff;
  buf[23] = height & 0xff;
  return buf;
}

describe("parsePngSize", () => {
  it("reads width + height from a well-formed PNG header", () => {
    expect(parsePngSize(makePngHeader(1920, 1080))).toEqual({
      width: 1920,
      height: 1080,
    });
    expect(parsePngSize(makePngHeader(1, 1))).toEqual({ width: 1, height: 1 });
  });
  it("returns null if the buffer is too short", () => {
    expect(parsePngSize(new Uint8Array(8))).toBeNull();
  });
  it("returns null when the PNG signature is missing", () => {
    const buf = makePngHeader(100, 100);
    buf[0] = 0x00;
    expect(parsePngSize(buf)).toBeNull();
  });
  it("returns null when the IHDR marker is missing", () => {
    const buf = makePngHeader(100, 100);
    buf[12] = 0x00;
    expect(parsePngSize(buf)).toBeNull();
  });
  it("returns null for zero-sized dims", () => {
    expect(parsePngSize(makePngHeader(0, 100))).toBeNull();
  });
});
