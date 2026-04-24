"use client";

// Tiny window-CustomEvent bus so peripheral UI (Generate modal, future upload
// dropzone, slash-commands) can push text through ChatPanel.send without
// lifting state or wiring a context.

const EVENT = "videocursor:chat-send";

export type ChatSendDetail = { text: string };

export function publishChatSend(text: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ChatSendDetail>(EVENT, { detail: { text } }),
  );
}

export function subscribeChatSend(
  handler: (text: string) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (e: Event) => handler((e as CustomEvent<ChatSendDetail>).detail.text);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
