import "server-only";
import OpenAI from "openai";
import { env } from "@/lib/env";

let client: OpenAI | null = null;

export function openai(): OpenAI {
  if (client) return client;
  client = new OpenAI({ apiKey: env().OPENAI_API_KEY });
  return client;
}
