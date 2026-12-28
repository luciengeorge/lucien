import type { UIMessage } from "ai";

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { createChat } from "./chat-engine";
type Engine = ReturnType<typeof createChat>;
type Update = UIMessage[] | ((messages: UIMessage[]) => UIMessage[]);

function applyUpdate(next: Update, messages: UIMessage[]) {
  return typeof next === "function" ? next(messages) : next;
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
  const pending = useRef<{ engine: Engine; update: Update } | null>(null);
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
    chat.messages = applyUpdate(saved.update, chat.messages);
  }, [id, chat, history, status]);

  function setMessages(next: Update, timing: "now" | "after-stream" = "now") {
    const current = latest.current;
    if (!id || current.id !== id) return;
    const engine = current.chat;
    if (!engine) {
      setTranscript({ id, messages: applyUpdate(next, current.history) });
    } else if (timing === "after-stream" && (engine.status === "submitted" || engine.status === "streaming")) {
      // The SDK can still overwrite the last message. Hold the saved copy until
      // the stream completes, disconnects or stops, then merge into the latest history.
      pending.current = { engine, update: next };
    } else {
      engine.messages = applyUpdate(next, engine.messages);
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
