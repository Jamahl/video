import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";
import { BUCKETS, SIGNED_URL_TTL_SECONDS } from "@/lib/clients/supabase";
import {
  createSignedUploadUrl,
  defaultTtlSeconds,
  getSignedUrl,
  getSignedUrls,
  parseStorageKey,
  parseSupabaseUri,
  removeObject,
  signStorageKey,
  toSupabaseUri,
  uploadObject,
} from "./storage";

type FakeCall = {
  method: string;
  bucket: string;
  args: unknown[];
};

function fakeClient(
  handlers: Partial<{
    createSignedUrl: (bucket: string, path: string, expiresIn: number, options?: unknown) => unknown;
    createSignedUrls: (bucket: string, paths: string[], expiresIn: number, options?: unknown) => unknown;
    upload: (bucket: string, path: string, body: unknown, options?: unknown) => unknown;
    createSignedUploadUrl: (bucket: string, path: string, options?: unknown) => unknown;
    remove: (bucket: string, paths: string[]) => unknown;
  }>,
) {
  const calls: FakeCall[] = [];
  const client = {
    storage: {
      from(bucket: string) {
        return {
          createSignedUrl: vi.fn(async (path: string, expiresIn: number, options?: unknown) => {
            calls.push({ method: "createSignedUrl", bucket, args: [path, expiresIn, options] });
            return handlers.createSignedUrl?.(bucket, path, expiresIn, options) ?? {
              data: { signedUrl: `https://signed/${bucket}/${path}?ttl=${expiresIn}` },
              error: null,
            };
          }),
          createSignedUrls: vi.fn(async (paths: string[], expiresIn: number, options?: unknown) => {
            calls.push({ method: "createSignedUrls", bucket, args: [paths, expiresIn, options] });
            return handlers.createSignedUrls?.(bucket, paths, expiresIn, options) ?? {
              data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${bucket}/${p}`, error: null })),
              error: null,
            };
          }),
          upload: vi.fn(async (path: string, body: unknown, options?: unknown) => {
            calls.push({ method: "upload", bucket, args: [path, body, options] });
            return handlers.upload?.(bucket, path, body, options) ?? {
              data: { id: "00000000-0000-0000-0000-000000000000", path, fullPath: `${bucket}/${path}` },
              error: null,
            };
          }),
          createSignedUploadUrl: vi.fn(async (path: string, options?: unknown) => {
            calls.push({ method: "createSignedUploadUrl", bucket, args: [path, options] });
            return handlers.createSignedUploadUrl?.(bucket, path, options) ?? {
              data: { signedUrl: `https://upload/${bucket}/${path}`, token: "tok", path },
              error: null,
            };
          }),
          remove: vi.fn(async (paths: string[]) => {
            calls.push({ method: "remove", bucket, args: [paths] });
            return handlers.remove?.(bucket, paths) ?? { data: [], error: null };
          }),
        };
      },
    },
  } as unknown as SupabaseClient<Database>;
  return { client, calls };
}

describe("defaultTtlSeconds", () => {
  it("maps each bucket to a SIGNED_URL_TTL_SECONDS value", () => {
    for (const bucket of Object.values(BUCKETS)) {
      const ttl = defaultTtlSeconds(bucket);
      const allowed = new Set<number>(Object.values(SIGNED_URL_TTL_SECONDS));
      expect(allowed.has(ttl)).toBe(true);
    }
  });

  it("exports get the long export TTL; fixtures get the week-long TTL", () => {
    expect(defaultTtlSeconds("exports")).toBe(SIGNED_URL_TTL_SECONDS.exports);
    expect(defaultTtlSeconds("fixtures")).toBe(SIGNED_URL_TTL_SECONDS.fixtures);
    expect(defaultTtlSeconds("videos")).toBe(SIGNED_URL_TTL_SECONDS.playback);
  });
});

describe("getSignedUrl", () => {
  it("uses the bucket-default TTL when none is passed", async () => {
    const { client, calls } = fakeClient({});
    const url = await getSignedUrl("exports", "a/b.mp4", { client });
    expect(url).toContain("/exports/a/b.mp4");
    expect(calls[0].args[1]).toBe(SIGNED_URL_TTL_SECONDS.exports);
  });

  it("honors an explicit expiresIn override", async () => {
    const { client, calls } = fakeClient({});
    await getSignedUrl("videos", "x.mp4", { client, expiresIn: 123 });
    expect(calls[0].args[1]).toBe(123);
  });

  it("forwards the download option when provided", async () => {
    const { client, calls } = fakeClient({});
    await getSignedUrl("exports", "x.mp4", { client, download: "my.mp4" });
    expect((calls[0].args[2] as { download?: unknown }).download).toBe("my.mp4");
  });

  it("rejects unsafe paths", async () => {
    const { client } = fakeClient({});
    await expect(getSignedUrl("videos", "/abs", { client })).rejects.toThrow(/must not start with/);
    await expect(getSignedUrl("videos", "a/../b", { client })).rejects.toThrow(/must not contain/);
    await expect(getSignedUrl("videos", "", { client })).rejects.toThrow(/non-empty/);
  });

  it("rejects non-positive TTLs", async () => {
    const { client } = fakeClient({});
    await expect(getSignedUrl("videos", "x.mp4", { client, expiresIn: 0 })).rejects.toThrow(/> 0/);
  });

  it("propagates Supabase errors", async () => {
    const { client } = fakeClient({
      createSignedUrl: () => ({ data: null, error: { name: "StorageApiError", message: "boom" } }),
    });
    await expect(getSignedUrl("videos", "x.mp4", { client })).rejects.toThrow(/boom/);
  });
});

describe("getSignedUrls", () => {
  it("returns one entry per input path preserving partial failures", async () => {
    const { client } = fakeClient({
      createSignedUrls: (_b, paths) => ({
        data: [
          { path: paths[0], signedUrl: `https://s/${paths[0]}`, error: null },
          { path: paths[1], signedUrl: null, error: "not_found" },
        ],
        error: null,
      }),
    });
    const out = await getSignedUrls("videos", ["a.mp4", "b.mp4"], { client });
    expect(out).toHaveLength(2);
    expect(out[0].signedUrl).toContain("a.mp4");
    expect(out[1].signedUrl).toBeNull();
    expect(out[1].error).toBe("not_found");
  });

  it("returns an empty array without calling Supabase for zero paths", async () => {
    const { client, calls } = fakeClient({});
    const out = await getSignedUrls("videos", [], { client });
    expect(out).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("uploadObject", () => {
  it("returns canonical URI + storage key using the real bucket name", async () => {
    const { client, calls } = fakeClient({});
    const out = await uploadObject("videos", "proj-1/clip.mp4", new Uint8Array([1, 2, 3]), {
      client,
      contentType: "video/mp4",
    });
    expect(out.bucket).toBe("videos");
    expect(out.path).toBe("proj-1/clip.mp4");
    expect(out.fullPath).toBe("videos/proj-1/clip.mp4");
    expect(out.supabaseUri).toBe("supabase://videos/proj-1/clip.mp4");
    expect(out.storageKey).toBe("videos/proj-1/clip.mp4");
    // default cacheControl + contentType forwarded
    const uploadOpts = calls[0].args[2] as { contentType?: string; cacheControl?: string; upsert?: boolean };
    expect(uploadOpts.contentType).toBe("video/mp4");
    expect(uploadOpts.cacheControl).toBe("3600");
    expect(uploadOpts.upsert).toBe(false);
  });

  it("propagates upload errors with bucket + path context", async () => {
    const { client } = fakeClient({
      upload: () => ({ data: null, error: { name: "x", message: "nope" } }),
    });
    await expect(
      uploadObject("fixtures", "sample/x.mp4", "hi", { client }),
    ).rejects.toThrow(/fixtures\/sample\/x\.mp4.*nope/);
  });
});

describe("createSignedUploadUrl", () => {
  it("returns token + signedUrl from Supabase", async () => {
    const { client } = fakeClient({});
    const out = await createSignedUploadUrl("videos", "x.mp4", { client });
    expect(out.token).toBe("tok");
    expect(out.signedUrl).toContain("/videos/x.mp4");
  });
});

describe("removeObject", () => {
  it("calls storage.remove with the single path", async () => {
    const { client, calls } = fakeClient({});
    await removeObject("masks", "m/1.png", { client });
    expect(calls[0].method).toBe("remove");
    expect(calls[0].args[0]).toEqual(["m/1.png"]);
  });
});

describe("URI + storage-key helpers", () => {
  it("round-trips supabase:// URIs", () => {
    const uri = toSupabaseUri("fixtures", "sample/x.mp4");
    expect(uri).toBe("supabase://fixtures/sample/x.mp4");
    expect(parseSupabaseUri(uri)).toEqual({ bucket: "fixtures", path: "sample/x.mp4" });
  });

  it("returns null for malformed or unknown-bucket URIs", () => {
    expect(parseSupabaseUri("https://example/x")).toBeNull();
    expect(parseSupabaseUri("supabase://not-a-bucket/x")).toBeNull();
  });

  it("parses storage_key values like videos.storage_key", () => {
    expect(parseStorageKey("videos/proj/clip.mp4")).toEqual({ bucket: "videos", path: "proj/clip.mp4" });
    expect(parseStorageKey("unknown/x")).toBeNull();
    expect(parseStorageKey("videos/")).toBeNull();
    expect(parseStorageKey("no-slash")).toBeNull();
  });

  it("signStorageKey routes through getSignedUrl", async () => {
    const { client, calls } = fakeClient({});
    const url = await signStorageKey("videos/proj/clip.mp4", { client });
    expect(url).toContain("/videos/proj/clip.mp4");
    expect(calls[0].args[1]).toBe(SIGNED_URL_TTL_SECONDS.playback);
  });

  it("rejects malformed storage keys", async () => {
    const { client } = fakeClient({});
    await expect(signStorageKey("no-slash", { client })).rejects.toThrow(/malformed/);
  });
});
