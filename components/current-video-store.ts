"use client";

import { useSyncExternalStore } from "react";

// Tiny module-scope store for the "currently selected video id". Keeps
// PlayerVersionsRow (writer) and the header Export button (reader) in sync
// without lifting both into a context provider that wraps the server page.

let value: string | null = null;
const listeners = new Set<() => void>();

export const currentVideoStore = {
  get(): string | null {
    return value;
  },
  set(next: string | null): void {
    if (next === value) return;
    value = next;
    for (const l of listeners) l();
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useCurrentVideoId(): string | null {
  return useSyncExternalStore(
    currentVideoStore.subscribe,
    currentVideoStore.get,
    () => null,
  );
}
