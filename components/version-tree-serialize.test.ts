import { describe, expect, it } from "vitest";
import {
  bfsOrder,
  pickInitialCurrent,
  serializeVersionTree,
} from "./version-tree-serialize";
import type { VersionTree } from "@/lib/repo/version-tree";

function row(id: string, parent_id: string | null, created_at: string) {
  return {
    id,
    parent_id,
    project_id: "p1",
    source_type: "generation",
    storage_key: `videos/${id}.mp4`,
    video_url: null,
    prompt: `prompt-${id}`,
    duration_s: 10,
    aspect_ratio: "9:16",
    thumb_url: null,
    subject_lora_url: null,
    shot_metadata_json: {},
    created_at,
  } as VersionTree["nodes"][string]["video"];
}

function makeTree(): VersionTree {
  // r1 → c1, r1 → c2, c1 → g1; r2 (separate root)
  return {
    roots: ["r1", "r2"],
    nodes: {
      r1: { video: row("r1", null, "2026-04-01T00:00:00Z"), children: ["c1", "c2"] },
      c1: { video: row("c1", "r1", "2026-04-02T00:00:00Z"), children: ["g1"] },
      c2: { video: row("c2", "r1", "2026-04-03T00:00:00Z"), children: [] },
      g1: { video: row("g1", "c1", "2026-04-04T00:00:00Z"), children: [] },
      r2: { video: row("r2", null, "2026-04-05T00:00:00Z"), children: [] },
    },
  };
}

describe("bfsOrder", () => {
  it("emits roots before children, in order", () => {
    expect(bfsOrder(makeTree())).toEqual(["r1", "r2", "c1", "c2", "g1"]);
  });
  it("skips cycles defensively", () => {
    const tree: VersionTree = {
      roots: ["a"],
      nodes: {
        a: { video: row("a", null, "t0"), children: ["b"] },
        b: { video: row("b", "a", "t1"), children: ["a"] },
      },
    };
    expect(bfsOrder(tree)).toEqual(["a", "b"]);
  });
});

describe("serializeVersionTree", () => {
  it("preserves shape and flags playback availability", () => {
    const tree = makeTree();
    const playable = new Set(["r1", "g1"]);
    const s = serializeVersionTree(tree, (id) => playable.has(id));
    expect(s.roots).toEqual(["r1", "r2"]);
    expect(s.nodes.r1.video.hasPlayback).toBe(true);
    expect(s.nodes.c1.video.hasPlayback).toBe(false);
    expect(s.nodes.g1.video.hasPlayback).toBe(true);
    expect(s.nodes.r1.video.prompt).toBe("prompt-r1");
    expect(s.nodes.r1.children).toEqual(["c1", "c2"]);
  });
});

describe("pickInitialCurrent", () => {
  it("picks the freshest leaf", () => {
    expect(pickInitialCurrent(makeTree())).toBe("r2");
  });
  it("falls back to the freshest node when no leaves", () => {
    expect(pickInitialCurrent({ roots: [], nodes: {} })).toBeNull();
  });
});
