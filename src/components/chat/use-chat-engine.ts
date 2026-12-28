import type { UIMessage } from "ai";

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { createChat } from "./chat-engine";
import type { ChatStatus } from "./chat.types";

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
  const [instance, setInstance] = useState<ReturnType<typeof createChat>>();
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
  useLayoutEffect(() => {
    latest.current = { id, chat, history };
  }, [id, chat, history]);

  function setMessages(next: UIMessage[] | ((messages: UIMessage[], status: ChatStatus) => UIMessage[])) {
    const current = latest.current;
    if (!id || current.id !== id) return;
    const value =
      typeof next === "function"
        ? next(current.chat?.messages ?? current.history, current.chat?.status ?? "ready")
        : next;
    if (current.chat) current.chat.messages = value;
    else setTranscript({ id, messages: value });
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
