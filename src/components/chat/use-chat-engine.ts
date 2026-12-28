import type { UIMessage } from "ai";

import { getTextFromMessage } from "#/lib/chat-types";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { createChat } from "./chat-engine";

import { getContactSubmissionStatus } from "./chat.utils";
type Engine = ReturnType<typeof createChat>;
type Update = UIMessage[] | ((messages: UIMessage[]) => UIMessage[]);

function applyUpdate(next: Update, messages: UIMessage[]) {
  return typeof next === "function" ? next(messages) : next;
}

function replyTo({ role, metadata }: UIMessage) {
  if (role !== "assistant" || !metadata || typeof metadata !== "object" || !("replyTo" in metadata)) return;
  return typeof metadata.replyTo === "string" ? metadata.replyTo : undefined;
}

function isComplete({ metadata }: UIMessage) {
  return !!metadata && typeof metadata === "object" && "complete" in metadata && metadata.complete === true;
}

function confirmsDelivery(message: UIMessage) {
  return message.role === "assistant" && message.parts.some((part) => getContactSubmissionStatus([part]) === "sent");
}

// The completed stream can be newer than the saved transcript. Only collapse
// responses explicitly tied to the same question, never adjacent voice turns.
function keepCompletedReplies(merged: UIMessage[], local: UIMessage[]) {
  const winners = new Map<string, string>();
  const deliveries = new Map<string, string>();
  for (const message of [...merged, ...local]) {
    const question = replyTo(message);
    if (question && isComplete(message)) winners.set(question, message.id);
    if (question && confirmsDelivery(message)) deliveries.set(question, message.id);
  }
  return merged.filter((message) => {
    const question = replyTo(message);
    const winner = question && (deliveries.get(question) ?? winners.get(question));
    return !winner || winner === message.id;
  });
}

function mergePartial(local: UIMessage, saved: UIMessage | undefined) {
  if (!saved) return local;
  const received = getTextFromMessage(local);
  const stored = getTextFromMessage(saved);
  const base = stored.length > received.length && stored.startsWith(received) ? saved : local;
  // A tool can finish independently of the text stream on either side.
  const results = new Map<string, UIMessage["parts"][number]>();
  for (const part of [...local.parts, ...saved.parts]) {
    if (
      "toolCallId" in part &&
      (part.state === "output-available" || part.state === "output-error" || part.state === "output-denied")
    ) {
      results.set(part.toolCallId, part);
    }
  }
  if (!results.size) return base;
  const parts = base.parts.map((part) => {
    if (!("toolCallId" in part)) return part;
    const result = results.get(part.toolCallId);
    results.delete(part.toolCallId);
    return result ?? part;
  });
  return { ...base, parts: [...parts, ...results.values()] };
}

function applyTranscript(engine: Engine, update: Update, saved: UIMessage[]) {
  const local = engine.messages;
  const merged = applyUpdate(update, local);
  if (engine.status !== "error") {
    engine.messages = keepCompletedReplies(merged, local);
    return;
  }

  // Before the merge, the failed request is still at the end of the local SDK history.
  const partial = local.at(-1)?.role === "assistant" ? local.at(-1) : undefined;
  const question = local.at(partial ? -2 : -1);
  if (question?.role !== "user") {
    engine.messages = merged;
    return;
  }
  // The connection can fail before the first chunk reaches this tab. The
  // server may still have a partial answer, or several after repeated retries.
  const replies = saved.filter((message) => message.id === partial?.id || replyTo(message) === question.id);
  // A retry gets a new response ID. Prefer its completed reply, but keep
  // a previous attempt that finished on the server after a disconnect.
  const completed = replies.filter(isComplete);
  // A delivery can succeed before the final text or even the first response
  // reaches this tab. Retrying that question would submit it a second time.
  const delivered = replies.find(confirmsDelivery) ?? (partial && confirmsDelivery(partial) ? partial : undefined);
  const recovered = delivered ?? completed.find(({ id }) => id === partial?.id) ?? completed.at(-1);
  const replyIds = new Set(replies.map(({ id }) => id));
  if (partial) replyIds.add(partial.id);
  if (recovered) {
    const answer = delivered && partial?.id === delivered.id ? mergePartial(partial, delivered) : recovered;
    engine.messages = merged
      .filter(({ id }) => id === recovered.id || !replyIds.has(id))
      .map((message) => (message.id === recovered.id ? answer : message));
    engine.clearError();
    return;
  }
  // regenerate() replaces only the last answer. Keep the failed turn together
  // at the tail, leaving voice turns and replies from other tabs intact.
  const retryReply = partial
    ? mergePartial(
        partial,
        replies.find(({ id }) => id === partial.id),
      )
    : replies.at(-1);
  const others = merged.filter(({ id }) => id !== question.id && !replyIds.has(id));
  engine.messages = [...others, question, ...(retryReply ? [retryReply] : [])];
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
