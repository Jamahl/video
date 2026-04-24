"use client";

import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Sparkles, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { publishChatSend } from "@/components/chat/bus";

import { buildGeneratePrompt, type GenerateFormValues } from "./generate-prompt";

const ASPECT_RATIOS = ["9:16", "1:1", "16:9", "4:5"] as const;
const TIERS = [
  { value: "wan-2.2", label: "Wan 2.2 (fast, default)" },
  { value: "kling-2.1", label: "Kling 2.1" },
  { value: "veo-3", label: "Veo 3" },
] as const;

const DEFAULTS: GenerateFormValues = {
  prompt: "",
  aspect: "9:16",
  duration: 8,
  tier: "wan-2.2",
};

export function GenerateModal() {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<GenerateFormValues>(DEFAULTS);

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = values.prompt.trim();
    if (!trimmed) return;
    publishChatSend(buildGeneratePrompt({ ...values, prompt: trimmed }));
    setOpen(false);
    setValues(DEFAULTS);
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={
          <Button variant="default" size="sm">
            <Sparkles data-icon="inline-start" />
            Generate
          </Button>
        }
      />
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[28rem] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-5 shadow-xl outline-none">
          <div className="mb-4 flex items-start justify-between">
            <div>
              <Dialog.Title className="text-sm font-semibold">
                Generate a clip
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-muted-foreground">
                Pipes into chat — the orchestrator picks the <code>generate_video</code> tool.
              </Dialog.Description>
            </div>
            <Dialog.Close
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Close"
                  type="button"
                >
                  <X />
                </Button>
              }
            />
          </div>

          <form
            className="flex flex-col gap-4"
            onSubmit={onSubmit}
            data-region="generate-form"
          >
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium">Prompt</span>
              <textarea
                required
                autoFocus
                rows={3}
                value={values.prompt}
                onChange={(e) =>
                  setValues((v) => ({ ...v, prompt: e.target.value }))
                }
                placeholder="A woman in a red jacket walking a Tokyo side street at night…"
                className="resize-none rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            </label>

            <div className="grid grid-cols-3 gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium">Aspect</span>
                <select
                  value={values.aspect}
                  onChange={(e) =>
                    setValues((v) => ({
                      ...v,
                      aspect: e.target.value as GenerateFormValues["aspect"],
                    }))
                  }
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {ASPECT_RATIOS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium">Duration (s)</span>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={values.duration}
                  onChange={(e) =>
                    setValues((v) => ({
                      ...v,
                      duration: Number(e.target.value) || 1,
                    }))
                  }
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-medium">Tier</span>
                <select
                  value={values.tier}
                  onChange={(e) =>
                    setValues((v) => ({
                      ...v,
                      tier: e.target.value as GenerateFormValues["tier"],
                    }))
                  }
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {TIERS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="mt-2 flex items-center justify-end gap-2">
              <Dialog.Close
                render={
                  <Button type="button" variant="ghost" size="sm">
                    Cancel
                  </Button>
                }
              />
              <Button
                type="submit"
                variant="default"
                size="sm"
                disabled={!values.prompt.trim()}
              >
                <Sparkles data-icon="inline-start" />
                Generate
              </Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
