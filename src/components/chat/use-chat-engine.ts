import type { UIMessage } from "ai";

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { createChat } from "./chat-engine";
type Engine = ReturnType<typeof createChat>;
type Update = UIMessage[] | ((messages: UIMessage[]) => UIMessage[]);

function applyUpdate(next: Update, messages: UIMessage[]) {
  return typeof next === "function" ? next(messages) : next;
}

function applyTranscript(engine: Engine, update: Update, saved: UIMessage[]) {
  const local = engine.messages;
  const merged = applyUpdate(update, local);
  if (engine.status !== "error") {
    engine.messages = merged;
    return;
  }

  // Before the merge, the failed request is still at the end of the local SDK history.
  const partial = local.at(-1)?.role === "assistant" ? local.at(-1) : undefined;
  const question = local.at(partial ? -2 : -1);
  if (question?.role !== "user") {
    engine.messages = merged;
    return;
  }
  // The server also persists interrupted text. An ID match alone only
  // identifies the turn, it doesn't establish that the answer finished.
  const recovered = saved.some(({ id, role, metadata }) => {
    if (role !== "assistant" || !metadata || typeof metadata !== "object") return false;
    if (!("complete" in metadata) || metadata.complete !== true) return false;
    return partial ? id === partial.id : "replyTo" in metadata && metadata.replyTo === question.id;
  });
  if (recovered) {
    engine.messages = merged;
    engine.clearError();
    return;
  }
  // regenerate() retries the tail. A voice turn or another tab's reply must
  // never become the retry target or be truncated when the visitor tries again.
  const others = merged.filter(({ id }) => id !== question.id && id !== partial?.id);
  engine.messages = [...others, question, ...(partial ? [partial] : [])];
}

let loading: Promise<typeof import("./chat-engine")> | undefined;
function loadEngine() {
  return (loading ??= import("./chat-engine").catch((error) => {
    loading = undefined;
    throw error;
  }));
}
const idle = () => () => {};

export function warmChatEngine() {
  // An unsuccessful prefetch must not interrupt typing. Retry on send.
  if (!loading) void loadEngine().catch(() => {});
}

export function useChatEngine(id: string | undefined, initial: UIMessage[], onRateLimit: () => void) {
  const [factory, setFactory] = useState<typeof createChat>();
  const [failed, setFailed] = useState(false);
  const [transcript, setTranscript] = useState<{ id: string; messages: UIMessage[] }>();
  const [instance, setInstance] = useState<Engine>();
  const history = transcript && transcript.id === id ? transcript.messages : initial;
  const chat = instance?.id === id ? instance : undefined;
  if (factory && id && !chat) setInstance(factory(id, history, onRateLimit));

  function start() {
    setFailed(false);
    void loadEngine().then(
      ({ createChat }) => setFactory(() => createChat),
      () => setFailed(true),
    );
  }

  // Subscribe to the same SDK stores as useChat, but only once the visitor
  // needs a transport. The server-rendered transcript and composer stay mounted.
  const messages = useSyncExternalStore(
    chat?.["~registerMessagesCallback"] ?? idle,
    () => chat?.messages ?? history,
    () => initial,
  );
  const status = useSyncExternalStore(
    chat?.["~registerStatusCallback"] ?? idle,
    () => chat?.status ?? "ready",
    () => "ready" as const,
  );
  // Delayed transcript and stop callbacks can predate the current SDK instance.
  const latest = useRef({ id, chat, history });
  const pending = useRef<{ engine: Engine; update: Update; transcript: UIMessage[] } | null>(null);
  useLayoutEffect(() => {
    latest.current = { id, chat, history };
    const saved = pending.current;
    if (!saved) return;
    if (chat !== saved.engine) {
      pending.current = null;
      return;
    }
    if (status === "streaming" || status === "submitted") return;
    pending.current = null;
    applyTranscript(chat, saved.update, saved.transcript);
  }, [id, chat, history, status]);

  function setMessages(next: Update, options?: { savedTranscript: UIMessage[] }) {
    const current = latest.current;
    if (!id || current.id !== id) return;
    const engine = current.chat;
    if (!engine) {
      setTranscript({ id, messages: applyUpdate(next, current.history) });
    } else if (!options) {
      engine.messages = applyUpdate(next, engine.messages);
    } else if (engine.status === "submitted" || engine.status === "streaming") {
      // The SDK can still overwrite the last message. Hold the saved copy until
      // the stream completes, disconnects or stops, then merge into the latest history.
      pending.current = { engine, update: next, transcript: options.savedTranscript };
    } else {
      applyTranscript(engine, next, options.savedTranscript);
    }
  }

  return {
    messages,
    status,
    setMessages,
    start,
    failed,
    sendMessage: chat?.sendMessage,
    stop: chat?.stop,
    regenerate: chat?.regenerate,
    clearError: chat?.clearError,
  };
}
