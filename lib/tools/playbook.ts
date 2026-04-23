// PRD §E.5 error-recovery playbook.
//
// Handlers throw `Error` with a message shaped like:
//   - "object_not_found"                      (bare stem)
//   - "object_not_found:red jacket"           (stem + context after colon)
//   - "invalid_args:video_id,end_s"           (dispatcher contract failures)
//
// `lookupPlaybook(error)` returns the canonical GPT response template +
// retry policy for the error mode. The dispatcher uses `no_retry` to decide
// whether to loop (§11) and attaches the template to the failed
// LongJobMessage payload so FE / chat can surface the playbook line without
// leaking raw stack traces (§E.5: "Never surface raw stack traces").
//
// Templates use `{var}` placeholders resolved at render time from the
// LongJobMessage.payload + tool args the caller passes to renderPlaybook().

export type PlaybookEntry = {
  /** GPT response template — short, concrete, no filler (§E.5). */
  template: string;
  /** If true, the dispatcher must NOT auto-retry this error mode. */
  no_retry?: boolean;
  /** Optional human-readable stage note to render alongside the template. */
  category?:
    | "input_error"
    | "content_policy"
    | "rate_limit"
    | "model_warmup"
    | "verification"
    | "codec"
    | "unknown";
};

const PLAYBOOK: Record<string, PlaybookEntry> = {
  // --- mask_object -------------------------------------------------------
  object_not_found: {
    template:
      "I couldn't find '{object}' in the clip. Can you describe it differently, or click it in the player?",
    no_retry: true,
    category: "input_error",
  },
  low_confidence_mask: {
    template:
      "The mask for '{object}' looks shaky — there might be ambiguity. Want me to try anyway, or describe the object more specifically?",
    no_retry: true,
    category: "input_error",
  },
  sam2_api_failed: {
    template: "SAM2 couldn't finish masking. Retrying once.",
    category: "unknown",
  },

  // --- edit_region -------------------------------------------------------
  verification_failed_after_retry: {
    template:
      "Two passes and it's still not landing — can you add a reference image, or describe the change more precisely?",
    no_retry: true,
    category: "verification",
  },
  mask_failed: {
    template: "Masking failed before the edit could start. Retrying once.",
    category: "unknown",
  },
  scene_graph_failed: {
    template: "Scene-graph extraction failed. Retrying once.",
    category: "unknown",
  },
  keyframe_edit_failed: {
    template: "Keyframe edit didn't produce a clean anchor. Retrying once.",
    category: "unknown",
  },
  vace_failed: {
    template: "VACE propagation failed. Retrying once.",
    category: "unknown",
  },

  // --- generate_video ----------------------------------------------------
  model_cold_start_timeout: {
    template: "Model is warming up — retrying in 20 seconds.",
    category: "model_warmup",
  },
  replicate_rate_limit: {
    template: "Hitting rate limits on the video API. Wait 30 seconds and try again.",
    no_retry: true,
    category: "rate_limit",
  },
  content_policy_block: {
    template: "That prompt got flagged by the model's content policy. Try rephrasing.",
    no_retry: true,
    category: "content_policy",
  },

  // --- transcribe / captions --------------------------------------------
  no_audio_track: {
    template:
      "This clip has no audio, so captions aren't possible. Want to add text overlays instead?",
    no_retry: true,
    category: "input_error",
  },
  whisper_api_failed: {
    template: "Whisper call failed — retrying once.",
    category: "unknown",
  },

  // --- describe_video / verify_edit -------------------------------------
  vision_api_failed: {
    template: "Vision model call failed — retrying once.",
    category: "unknown",
  },
  video_not_found: {
    template: "That video id doesn't exist on the server. Reload and try again.",
    no_retry: true,
    category: "input_error",
  },

  // --- deterministic ----------------------------------------------------
  codec_unsupported: {
    template: "This video format isn't supported. Can you re-export as H.264 MP4?",
    no_retry: true,
    category: "codec",
  },
  tracking_failed: {
    template: "Subject tracking couldn't follow the focal subject. Retrying once.",
    category: "unknown",
  },

  // --- restyle ----------------------------------------------------------
  aleph_api_failed: {
    template: "The restyle model call failed — retrying once.",
    category: "unknown",
  },
  verification_failed: {
    template: "Verification failed — retrying once.",
    category: "verification",
  },

  // --- dispatcher contract failures (never retried) ---------------------
  invalid_args: {
    template:
      "I picked the wrong arguments for that tool. Let me try again with a different plan.",
    no_retry: true,
    category: "input_error",
  },
  no_handler_registered: {
    template: "That tool isn't wired up on the server yet.",
    no_retry: true,
    category: "input_error",
  },
  unknown_tool: {
    template: "Unknown tool name — check that the schema is registered.",
    no_retry: true,
    category: "input_error",
  },
  silent_stage_violation: {
    template: "Tool handler contract error — no stage events emitted. Not retried.",
    no_retry: true,
    category: "unknown",
  },
  handler_not_implemented: {
    template:
      "That tool isn't implemented yet — the matching specialist track hasn't landed.",
    no_retry: true,
    category: "unknown",
  },
  long_handler_not_implemented: {
    template:
      "That tool's long-running handler isn't implemented yet — GEN/KARD/RST to follow.",
    no_retry: true,
    category: "unknown",
  },
  jobs_create_failed: {
    template: "Couldn't create a jobs row. Check the database is reachable.",
    no_retry: true,
    category: "unknown",
  },
  concurrency_limit_reached: {
    template:
      "Already running {active}/{cap} long jobs — wait for one to finish and try again.",
    no_retry: true,
    category: "rate_limit",
  },

  // --- Trigger.dev run failures (Trigger already retries internally — the
  //     dispatcher must NOT double-retry).
  trigger_run_failed: {
    template: "Background job failed: {error_message}.",
    no_retry: true,
    category: "unknown",
  },
  trigger_run_crashed: {
    template: "Background job crashed. Retry manually if this recurs.",
    no_retry: true,
    category: "unknown",
  },
  trigger_run_system_failure: {
    template: "Trigger.dev hit a system failure. Retry later.",
    no_retry: true,
    category: "unknown",
  },
  trigger_run_expired: {
    template: "Background job expired before it completed.",
    no_retry: true,
    category: "unknown",
  },
  trigger_run_timed_out: {
    template: "Background job timed out. Try a shorter prompt or smaller clip.",
    no_retry: true,
    category: "unknown",
  },
  trigger_run_canceled: {
    template: "Background job was canceled.",
    no_retry: true,
    category: "unknown",
  },
  trigger_run_subscription_empty: {
    template: "Background job produced no updates — check Trigger.dev logs.",
    no_retry: true,
    category: "unknown",
  },
};

const FALLBACK: PlaybookEntry = {
  template: "Something went wrong: {error_message}. Want me to retry?",
  category: "unknown",
};

/** Parse the stem ("object_not_found") from messages like "object_not_found:red jacket". */
export function errorStem(error: string): string {
  const idx = error.indexOf(":");
  return idx === -1 ? error : error.slice(0, idx);
}

export function lookupPlaybook(error: string): PlaybookEntry {
  const stem = errorStem(error);
  return PLAYBOOK[stem] ?? FALLBACK;
}

/** Resolve `{var}` placeholders from a context map. */
export function renderPlaybook(
  entry: PlaybookEntry,
  vars: Record<string, string | number | undefined> = {},
): string {
  return entry.template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k];
    return v === undefined ? `{${k}}` : String(v);
  });
}

export function isRetryable(error: string): boolean {
  return !lookupPlaybook(error).no_retry;
}

export const PLAYBOOK_STEMS = Object.keys(PLAYBOOK);
