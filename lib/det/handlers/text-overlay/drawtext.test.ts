import { describe, it, expect } from "vitest";

import { buildDrawText, quoteArgValue } from "./drawtext";
import { TEXT_OVERLAY_STYLES } from "./styles";

describe("buildDrawText", () => {
  const base = {
    textfile: "overlay.txt",
    style: TEXT_OVERLAY_STYLES.hook,
    position: "center" as const,
    start_s: 1,
    end_s: 4,
    animation: "fade" as const,
  };

  it("includes textfile, font, size, colour, stroke, and enable window", () => {
    const f = buildDrawText(base);
    expect(f.startsWith("drawtext=")).toBe(true);
    expect(f).toContain("textfile=overlay.txt");
    expect(f).toContain("font=Arial");
    expect(f).toContain("fontsize=80");
    expect(f).toContain("fontcolor=white");
    expect(f).toContain("borderw=6");
    expect(f).toContain("bordercolor=black@1.0");
    expect(f).toContain("enable=between(t\\,1\\,4)");
  });

  it("centers horizontally for named positions", () => {
    const f = buildDrawText({ ...base, position: "top" });
    expect(f).toContain("x=(w-text_w)/2");
    // y for "top" anchored at 8% of h.
    expect(f).toMatch(/y=h\*0\.08/);
  });

  it("bottom position subtracts text_h so it sits above the edge", () => {
    const f = buildDrawText({ ...base, position: "bottom" });
    expect(f).toMatch(/y=h\*0\.88-text_h/);
  });

  it("literal {x,y} positions pass straight through", () => {
    const f = buildDrawText({ ...base, position: { x: 100, y: 200 } });
    expect(f).toContain("x=100");
    expect(f).toContain("y=200");
  });

  it("fade animation emits a linear alpha ramp", () => {
    const f = buildDrawText({ ...base, animation: "fade" });
    expect(f).toContain("alpha=if(lt(t\\,1+0.3)\\,(t-1)/0.3\\,if(gt(t\\,4-0.3)\\,(4-t)/0.3\\,1))");
  });

  it("pop animation uses a pow(...,0.5) intro curve", () => {
    const f = buildDrawText({ ...base, animation: "pop" });
    expect(f).toContain("pow((t-1)/0.3\\,0.5)");
  });

  it("slide_up animation pins alpha=1 and animates y with a slide offset", () => {
    const f = buildDrawText({ ...base, position: "bottom", animation: "slide_up" });
    expect(f).toContain("alpha=1");
    // y expression includes +80 slide offset decaying over SLIDE_S=0.35s.
    expect(f).toMatch(/\+80\*\(1-\(t-1\)\/0\.35\)/);
  });

  it("cta style enables the box + boxcolor arguments", () => {
    const f = buildDrawText({ ...base, style: TEXT_OVERLAY_STYLES.cta });
    expect(f).toContain("box=1");
    expect(f).toContain("boxcolor=black@0.7");
    expect(f).toContain("boxborderw=24");
  });

  it("minimal style omits the box", () => {
    const f = buildDrawText({ ...base, style: TEXT_OVERLAY_STYLES.minimal });
    expect(f).not.toContain("box=1");
  });

  it("rejects end_s <= start_s", () => {
    expect(() => buildDrawText({ ...base, start_s: 3, end_s: 3 })).toThrow(
      /must be greater than/,
    );
  });
});

describe("quoteArgValue", () => {
  it("leaves already-escaped values alone", () => {
    expect(quoteArgValue("if(t\\,1\\,2)")).toBe("if(t\\,1\\,2)");
  });
  it("escapes raw colons and commas", () => {
    expect(quoteArgValue("a:b,c")).toBe("a\\:b\\,c");
  });
  it("leaves safe values alone", () => {
    expect(quoteArgValue("white")).toBe("white");
    expect(quoteArgValue("0.5")).toBe("0.5");
  });
});
