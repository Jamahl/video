import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database } from "@/types/db";

// DB-4 — typed CRUD for `public.projects`.
//
// Projects are the top-level tenant boundary for the prototype (single-tenant,
// no owner_id). Most writes are create / archive; reads are almost always by
// id or "list non-archived newest first".

type Client = SupabaseClient<Database>;

export type ProjectRow = Database["public"]["Tables"]["projects"]["Row"];
export type ProjectInsert = Database["public"]["Tables"]["projects"]["Insert"];

export type RepoOptions = { client?: Client };

export type CreateProjectInput = {
  name: string;
};

/** Insert a project and return the created row. Throws on Supabase error. */
export async function createProject(
  input: CreateProjectInput,
  opts: RepoOptions = {},
): Promise<ProjectRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: ProjectInsert = { name: input.name };
  const { data, error } = await sb
    .from("projects")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createProject failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/** Fetch a project by id. Returns null if not found. */
export async function getProject(
  id: string,
  opts: RepoOptions = {},
): Promise<ProjectRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("projects")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getProject(${id}) failed: ${error.message}`);
  return data ?? null;
}

/**
 * List projects, newest first. Filters out archived rows by default so the
 * chat home screen doesn't surface them; pass `includeArchived: true` for
 * admin / trash views.
 */
export async function listProjects(
  opts: RepoOptions & { includeArchived?: boolean; limit?: number } = {},
): Promise<ProjectRow[]> {
  const sb = opts.client ?? supabaseServer();
  let q = sb
    .from("projects")
    .select("*")
    .order("created_at", { ascending: false });
  if (!opts.includeArchived) q = q.is("archived_at", null);
  if (opts.limit && opts.limit > 0) q = q.limit(opts.limit);
  const { data, error } = await q;
  if (error) throw new Error(`listProjects failed: ${error.message}`);
  return data ?? [];
}

/** Soft-archive a project by setting archived_at. Idempotent. */
export async function archiveProject(
  id: string,
  opts: RepoOptions = {},
): Promise<ProjectRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("projects")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`archiveProject(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/** Rename a project. */
export async function renameProject(
  id: string,
  name: string,
  opts: RepoOptions = {},
): Promise<ProjectRow> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("projects")
    .update({ name })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`renameProject(${id}) failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}
