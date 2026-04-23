import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/clients/supabase";
import type { Database, Json } from "@/types/db";

// DB-4 — typed CRUD for `public.messages` (chat transcript).
//
// Messages record every turn of the chat loop. `role` is one of
// user / assistant / system / tool (CHECK constraint in 0001_init.sql).
// `tool_calls_json` mirrors the OpenAI tool-calls array so the orchestrator
// can replay a conversation deterministically.

type Client = SupabaseClient<Database>;

export type MessageRow = Database["public"]["Tables"]["messages"]["Row"];
export type MessageInsert = Database["public"]["Tables"]["messages"]["Insert"];

export type MessageRole = "user" | "assistant" | "system" | "tool";

export type RepoOptions = { client?: Client };

export type CreateMessageInput = {
  project_id: string;
  role: MessageRole;
  content?: string | null;
  tool_calls_json?: Json | null;
  created_video_id?: string | null;
};

/** Append a message to a project's transcript. */
export async function createMessage(
  input: CreateMessageInput,
  opts: RepoOptions = {},
): Promise<MessageRow> {
  const sb = opts.client ?? supabaseServer();
  const payload: MessageInsert = {
    project_id: input.project_id,
    role: input.role,
    content: input.content ?? null,
    tool_calls_json: input.tool_calls_json ?? null,
    created_video_id: input.created_video_id ?? null,
  };
  const { data, error } = await sb
    .from("messages")
    .insert(payload)
    .select()
    .single();
  if (error || !data) {
    throw new Error(`createMessage failed: ${error?.message ?? "no row returned"}`);
  }
  return data;
}

/** Fetch a single message by id. Returns null if not found. */
export async function getMessage(
  id: string,
  opts: RepoOptions = {},
): Promise<MessageRow | null> {
  const sb = opts.client ?? supabaseServer();
  const { data, error } = await sb
    .from("messages")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`getMessage(${id}) failed: ${error.message}`);
  return data ?? null;
}

/**
 * Return the full transcript for a project in chronological order. Callers
 * needing pagination can pass `limit` and then filter client-side; the
 * existing index is `(project_id, created_at asc)`.
 */
export async function listByProject(
  projectId: string,
  opts: RepoOptions & { limit?: number } = {},
): Promise<MessageRow[]> {
  const sb = opts.client ?? supabaseServer();
  let q = sb
    .from("messages")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: true });
  if (opts.limit && opts.limit > 0) q = q.limit(opts.limit);
  const { data, error } = await q;
  if (error) {
    throw new Error(`messages.listByProject(${projectId}) failed: ${error.message}`);
  }
  return data ?? [];
}
