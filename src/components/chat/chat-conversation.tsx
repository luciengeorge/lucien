import type { ChatConversationState } from "#/lib/chat-types";
import type { UIMessage } from "ai";

import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "#/components/ui/message-scroller";
import { AnalyticsEvent, useAnalytics } from "#/lib/analytics";
import { getTextFromMessage, hasRenderableMessageContent, parseSerializedMessages } from "#/lib/chat-types";
import { getConversation } from "#/lib/functions/get-conversation";
import { resumeOrStartConversation, startNewConversation } from "#/lib/functions/start-new-conversation";
import { checkVoiceResting } from "#/lib/functions/start-voice-call";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, lazy, startTransition, Suspense, useEffect, useMemo, useRef, useState } from "react";

import type { ChatComposerHandle } from "./chat-composer-block";
import type { EndedCall } from "./chat-voice-call";
import type { VoiceCallStart } from "./chat-voice-start";

import { ChatComposerBlock } from "./chat-composer-block";
import { ChatIdentity } from "./chat-identity";
import { ChatIntroPlaceholder } from "./chat-intro-placeholder";
import { ChatPendingReply } from "./chat-pending-reply";
import { transcriptScrollBehaviour } from "./chat-scroll-position";
import { ChatSendFailed } from "./chat-send-failed";
import { ChatStarterPrompts } from "./chat-starter-prompts";
import { ChatSystemNote } from "./chat-status-marker";
import { ChatTimelineMessage } from "./chat-timeline-message";
import { ChatVoiceBoundary } from "./chat-voice-boundary";
import {
  ChatVoiceScreen,
  VOICE_PRIVACY_NOTE,
  VOICE_REFUSAL_COPY,
  VoiceBackButton,
  VoiceEndButton,
} from "./chat-voice-screen";
import { isVoiceEnabled, releaseUnusedCall, requestVoiceCall, waitForConversation } from "./chat-voice-start";
import { buildVoiceContext, waitForVoiceTranscript } from "./chat-voice.utils";
import {
  confirmsDelivery,
  entryItemClassName,
  getSettledAssistantAnalyticsEvents,
  isComplete,
  replyTo,
} from "./chat.utils";
import { createPoofSignals, PoofSignalsContext } from "./poof-signals";
import { useChatEngine, warmChatEngine } from "./use-chat-engine";

const VOICE_RESTING_QUERY_KEY = ["voice-resting"];
const loadVoiceCall = () => import("./chat-voice-call");
const ChatVoiceCall = lazy(loadVoiceCall);

function replyLength(message: UIMessage | undefined) {
  if (message?.role !== "assistant") return 0;
  return message.parts.reduce((total, part) => (part.type === "text" ? total + part.text.length : total), 0);
}

function withoutWithdrawnTurns(messages: UIMessage[], withdrawn: ReadonlySet<string>) {
  if (!withdrawn.size) return messages;
  return messages.filter((message) => {
    const question = replyTo(message);
    return !withdrawn.has(message.id) && (!question || !withdrawn.has(question));
  });
}

export function ChatConversation({
  chatState,
  onConversationChange,
}: {
  chatState: ChatConversationState;
  onConversationChange: (state: ChatConversationState) => void;
}) {
  const { capture } = useAnalytics();
  const [poofSignals] = useState(createPoofSignals);
  // Replies the visitor stopped, by id: they stay marked as stopped and never read as generating again.
  // State, not a ref like `stoppedLengthRef` below, because the transcript has to re-render.
  const [stoppedReplyIds, setStoppedReplyIds] = useState<ReadonlySet<string>>(() => new Set());
  // ChatPage remounts this component when the active conversation changes.
  // Keep questions across snapshots, even when a stopped retry temporarily
  // removes one. Only a completed answer or receipt can restore its parent.
  const questionsRef = useRef(new Map<string, UIMessage>());
  const withdrawnRef = useRef(new Set<string>());
  const receiptByQuestionRef = useRef(new Map<string, string>());
  // Once a message has appeared on the server, a later omission is authoritative.
  // Local sends and retries can still be in flight when the snapshot is taken.
  const storedIdsRef = useRef<Set<string> | null>(null);
  const activeTurnRef = useRef<string | undefined>(undefined);
  // A stopped reply settles to "ready" like a finished one; this keeps it out of the completion metrics.
  const stoppedLengthRef = useRef<number | null>(null);
  const initialMessages = useMemo(
    () => parseSerializedMessages(chatState.serializedMessages),
    [chatState.serializedMessages],
  );
  function storedIds() {
    return (storedIdsRef.current ??= new Set(initialMessages.map(({ id }) => id)));
  }

  const startConversationMutation = useMutation({
    mutationFn: ({ fresh }: { fresh: boolean }) => (fresh ? startNewConversation() : resumeOrStartConversation()),
    onSuccess(nextConversation, { fresh }) {
      // Every new conversation already holds the intro, so only a visitor turn means they are coming back.
      const resumedMessages = fresh ? [] : parseSerializedMessages(nextConversation.serializedMessages);
      if (resumedMessages.some((message) => message.role === "user")) {
        capture(AnalyticsEvent.conversationResumed, { message_count: resumedMessages.length });
      }
      startTransition(() => {
        onConversationChange(nextConversation);
      });
    },
  });
  const {
    isError: hasConversationStartFailed,
    isPending: isStartingNewConversation,
    mutate: startConversation,
  } = startConversationMutation;

  // The homepage renders a static, edge-cached shell with no conversation.
  // Resume the visitor's own (or create one, which sets the session cookie on
  // its own request) as soon as we mount without one, so a conversation exists
  // before the first send without making the document per-session / uncacheable.
  const conversationCreationStartedRef = useRef(false);
  useEffect(() => {
    if (chatState.conversation || conversationCreationStartedRef.current) return;
    conversationCreationStartedRef.current = true;
    startConversation({ fresh: false });
  }, [chatState.conversation, startConversation]);

  const {
    clearError,
    messages: visibleMessages,
    regenerate,
    sendMessage,
    setMessages,
    status,
    stop,
    start,
    failed,
  } = useChatEngine(chatState.conversation?.id, initialMessages, () => capture(AnalyticsEvent.chatRateLimited));
  const hasVisibleUserMessage = visibleMessages.some((message) => message.role === "user");
  const showIntroPlaceholder = visibleMessages.length === 0;
  const showStarterPrompts = !hasVisibleUserMessage && !showIntroPlaceholder;
  const showPendingReply =
    !showIntroPlaceholder && status !== "ready" && status !== "error" && visibleMessages.at(-1)?.role === "user";

  useEffect(() => {
    const id = chatState.conversation?.id;
    if (status === "submitted" || status === "streaming") {
      activeTurnRef.current = id;
      return;
    }
    // A bootstrapped intro, resumed history or a voice transcript is not a new text reply.
    if (!id || activeTurnRef.current !== id) return;
    activeTurnRef.current = undefined;
    const stoppedLength = stoppedLengthRef.current;
    stoppedLengthRef.current = null;
    if (status === "error") {
      capture(AnalyticsEvent.chatResponseFailed, {
        visible_message_count: visibleMessages.length,
      });
      return;
    }

    // An unanswered question may already have been withdrawn by the time the
    // stream settles. Use the length at Stop, even when it was zero.
    if (stoppedLength !== null) {
      capture(AnalyticsEvent.chatResponseStopped, {
        response_length: stoppedLength,
        visible_message_count: visibleMessages.length,
      });
      return;
    }

    const newReply = visibleMessages.at(-1);
    if (newReply?.role !== "assistant") return;

    capture(AnalyticsEvent.chatResponseCompleted, {
      response_length: replyLength(newReply),
      visible_message_count: visibleMessages.length,
    });

    for (const { event, properties } of getSettledAssistantAnalyticsEvents(newReply.parts)) {
      capture(event, properties);
    }
  }, [capture, chatState.conversation?.id, status, visibleMessages]);

  const isReady = Boolean(chatState.conversation);
  // Read by a voice call that is waiting for the conversation, long after the render that started it.
  const conversationStatusRef = useRef<"failed" | "pending" | "ready">("pending");
  const conversationStatus = isReady ? "ready" : hasConversationStartFailed ? "failed" : "pending";
  useEffect(() => {
    conversationStatusRef.current = conversationStatus;
  }, [conversationStatus]);
  const isStreaming = status === "submitted" || status === "streaming";
  // A message sent before the conversation exists waits here, shown as sent,
  // and goes out once the engine is bound to the real conversation id.
  const [queuedMessage, setQueuedMessage] = useState<string | null>(null);
  const isBusy = isStreaming || queuedMessage !== null;

  useEffect(() => {
    if (!isReady || !sendMessage || queuedMessage === null) return;
    setQueuedMessage(null);
    activeTurnRef.current = chatState.conversation?.id;
    void sendMessage({ text: queuedMessage });
  }, [isReady, queuedMessage, sendMessage, chatState.conversation?.id]);

  const sendOrQueue = async (text: string) => {
    stoppedLengthRef.current = null;
    if (!isReady || !sendMessage) {
      start();
      setQueuedMessage(text);
      return;
    }
    activeTurnRef.current = chatState.conversation?.id;
    await sendMessage({ text });
  };

  const composerRef = useRef<ChatComposerHandle>(null);

  const handleStop = () => {
    if (queuedMessage !== null) {
      composerRef.current?.restore(queuedMessage);
      setQueuedMessage(null);
      return;
    }
    const last = visibleMessages.at(-1);
    stoppedLengthRef.current = replyLength(last);

    // Stopped before any answer: the visitor most likely sent too early or wants to rephrase, so the
    // question comes back to the composer (undo send). The server withdraws its stored copy too.
    // Same "nothing yet" test as the server, but the server judges later: words written after the click
    // that never reached us make it keep its copy, as when the abort never reaches it at all.
    const question = last?.role === "assistant" ? visibleMessages.at(-2) : last;
    const receiptId = question?.role === "user" ? receiptByQuestionRef.current.get(question.id) : undefined;
    const answered = last?.role === "assistant" && hasRenderableMessageContent(last);
    if (last?.role === "assistant" && last.id !== receiptId) setStoppedReplyIds((ids) => new Set(ids).add(last.id));
    // Mark the turn before stop can settle the stream and release a deferred transcript.
    const withdrawn = withdrawnRef.current;
    if (!answered && question?.role === "user") {
      questionsRef.current.set(question.id, question);
      if (!receiptId) withdrawn.add(question.id);
      // A receipt for an earlier attempt doesn't belong to the empty retry.
      if (last?.role === "assistant" && last.id !== receiptId) withdrawn.add(last.id);
    }
    void Promise.resolve(stop?.()).then(() => {
      if (answered || question?.role !== "user") return;
      if (withdrawn.has(question.id) || (last?.role === "assistant" && withdrawn.has(last.id))) {
        setMessages((current) => withoutWithdrawnTurns(current, withdrawn));
      }
      if (!withdrawn.has(question.id)) return;
      composerRef.current?.restore(getTextFromMessage(question), question.id);
    });
  };

  const handleVoiceLoadFailed = () => {
    if (voiceCall) releaseUnusedCall(voiceCall.call);
    capture(AnalyticsEvent.voiceCallRefused, { reason: "connect_failed" });
  };

  const handleSend = async (message: string) => {
    setIsCallLate(false);
    setDroppedAfterId(null);
    capture(AnalyticsEvent.chatMessageSubmitted, {
      message_length: message.length,
      source: "composer",
    });
    await sendOrQueue(message);
  };

  const handleStarterPrompt = async (prompt: string) => {
    capture(AnalyticsEvent.starterPromptClicked, {
      prompt,
    });
    capture(AnalyticsEvent.chatMessageSubmitted, {
      message_length: prompt.length,
      source: "starter_prompt",
    });
    await sendOrQueue(prompt);
  };

  const handleResumeRequest = () => {
    if (isBusy) return;
    const prompt = "Can I see Lucien's resume?";
    capture(AnalyticsEvent.resumeRequested, { source: "composer_chip" });
    capture(AnalyticsEvent.chatMessageSubmitted, {
      message_length: prompt.length,
      source: "resume_chip",
    });
    void sendOrQueue(prompt);
  };

  const [voiceCall, setVoiceCall] = useState<{ call: Promise<VoiceCallStart>; context: string | null } | null>(null);
  const [isSavingCall, setIsSavingCall] = useState(false);
  // The webhook outran the wait: the transcript is saved, just not here yet.
  const [isCallLate, setIsCallLate] = useState(false);
  // A call whose line failed mid-way: a note sits after the last message from before it ended.
  const [droppedAfterId, setDroppedAfterId] = useState<string | null>(null);
  const transcriptWaitRef = useRef<AbortController | null>(null);
  // The page loads knowing (so no flash), and a refusal mid-visit greys the button too. Only while
  // greyed, it asks each minute whether voice is back, so it un-greys without a reload.
  const queryClient = useQueryClient();
  const [restedThisVisit, setRestedThisVisit] = useState(false);
  const mayBeResting = isVoiceEnabled() && (Boolean(chatState.voiceResting) || restedThisVisit);
  const { data: stillResting = true } = useQuery({
    enabled: mayBeResting,
    queryFn: () => checkVoiceResting(),
    queryKey: VOICE_RESTING_QUERY_KEY,
    refetchInterval: (query) => (query.state.data === false ? false : 60_000),
  });
  const voiceResting = mayBeResting && stillResting;

  // Aborted when the visitor leaves the call screen, so a call still waiting for the conversation never starts.
  const voiceStartRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      transcriptWaitRef.current?.abort();
      voiceStartRef.current?.abort();
    },
    [],
  );

  const handleVoiceStart = () => {
    if (isBusy || voiceCall || voiceResting) return;
    setIsCallLate(false);
    setDroppedAfterId(null);
    const start = new AbortController();
    voiceStartRef.current = start;
    const call = requestVoiceCall(
      () => waitForConversation(() => conversationStatusRef.current, undefined, start.signal),
      start.signal,
    );
    void call.then((result) => {
      if (result.ok || result.reason !== "resting") return;
      queryClient.setQueryData(VOICE_RESTING_QUERY_KEY, true);
      setRestedThisVisit(true);
    });
    setVoiceCall({ call, context: buildVoiceContext(visibleMessages) });
  };

  const handleVoiceEnd = (ended: EndedCall | null) => {
    voiceStartRef.current?.abort();
    setVoiceCall(null);
    requestAnimationFrame(() => composerRef.current?.focusVoice());
    if (!ended) return;
    if (ended.dropped) setDroppedAfterId(visibleMessages.at(-1)?.id ?? null);
    const controller = new AbortController();
    transcriptWaitRef.current = controller;
    setIsSavingCall(true);
    // Read-only, by id: a blip here must never start a new conversation and move the visitor onto it.
    void waitForVoiceTranscript({
      callId: ended.callId,
      fetchConversation: () => getConversation({ data: { conversationId: ended.conversationId } }),
      signal: controller.signal,
    }).then(({ found, state }) => {
      if (controller.signal.aborted) return;
      setIsSavingCall(false);
      setIsCallLate(!found);
      if (!state) return;
      // The call lands in the visitor's session conversation, which another tab may have moved on from.
      if (state.conversation?.id !== chatState.conversation?.id) {
        startTransition(() => {
          onConversationChange(state);
        });
        return;
      }
      const saved = parseSerializedMessages(state.serializedMessages);
      const stored = storedIds();
      const questions = questionsRef.current;
      for (const message of saved) {
        stored.add(message.id);
        if (message.role === "user") questions.set(message.id, message);
        const question = replyTo(message);
        if (!question || !confirmsDelivery(message)) continue;
        // A receipt can race Stop in either order. The contact was delivered
        // even if this tab never saw the first chunk.
        receiptByQuestionRef.current.set(question, message.id);
        withdrawnRef.current.delete(question);
        withdrawnRef.current.delete(message.id);
        composerRef.current?.confirmDelivery(question);
        setStoppedReplyIds((ids) => {
          if (!ids.has(message.id)) return ids;
          const next = new Set(ids);
          next.delete(message.id);
          return next;
        });
      }
      setMessages(
        (current) => {
          // Keep the saved order and complete replies, including those received
          // before a disconnect. A retry can reuse a pre-call question ID
          // that the server hadn't stored when it took this snapshot.
          const merged = new Map<string, UIMessage>();
          const savedIds = new Set(saved.map(({ id }) => id));
          for (const message of saved) {
            const parent = replyTo(message);
            if (parent && !savedIds.has(parent)) {
              // Stopping a retry can delete just the question, leaving an older
              // partial reply behind. Keep finished answers and deliveries even
              // if this tab disconnected before receiving them.
              if (!isComplete(message) && !confirmsDelivery(message)) continue;
              const question =
                current.find(({ id }) => id === parent) ??
                questions.get(parent) ??
                initialMessages.find(({ id }) => id === parent);
              if (question?.role === "user") merged.set(parent, question);
            }
            merged.set(message.id, message);
          }
          for (const message of current) {
            if (!stored.has(message.id) && !merged.has(message.id)) merged.set(message.id, message);
          }
          return withoutWithdrawnTurns([...merged.values()], withdrawnRef.current);
        },
        { savedTranscript: saved },
      );
    });
  };

  // Left before the call's code loaded, so the call itself never got the chance to hand its time back.
  const handleVoiceCancel = () => {
    if (voiceCall) releaseUnusedCall(voiceCall.call);
    handleVoiceEnd(null);
  };

  const handleNewConversation = () => {
    if (isStartingNewConversation) return;
    transcriptWaitRef.current?.abort();
    setIsSavingCall(false);
    setIsCallLate(false);
    setDroppedAfterId(null);
    capture(AnalyticsEvent.newConversationClicked, {
      source: "cta",
    });

    startConversation({ fresh: true });
  };

  return (
    <PoofSignalsContext value={poofSignals}>
      <section aria-label="Conversation with Poof" className="flex min-h-0 grow overflow-hidden bg-background">
        <div className="flex min-h-0 w-full grow flex-col gap-2 sm:gap-5">
          <ChatIdentity
            compact={hasVisibleUserMessage || queuedMessage !== null}
            isStartingNew={isStartingNewConversation}
            onNew={handleNewConversation}
          />

          <MessageScrollerProvider
            key={chatState.conversation?.id ?? "new-conversation"}
            {...transcriptScrollBehaviour(visibleMessages)}
          >
            <MessageScroller className="min-h-0 grow">
              <MessageScrollerViewport>
                <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-0 px-4 pb-20 sm:px-6 sm:pb-24">
                  {showIntroPlaceholder ? (
                    <ChatIntroPlaceholder withPoof={queuedMessage === null && !hasConversationStartFailed} />
                  ) : null}
                  {visibleMessages.map((message, index) => (
                    <Fragment key={message.id}>
                      <MessageScrollerItem
                        messageId={message.id}
                        scrollAnchor={message.role === "user"}
                        className={entryItemClassName(index === 0)}
                      >
                        <ChatTimelineMessage
                          isActive={index === visibleMessages.length - 1}
                          message={message}
                          status={status}
                          wasStopped={stoppedReplyIds.has(message.id)}
                        />
                      </MessageScrollerItem>
                      {message.id === droppedAfterId ? (
                        <div className={entryItemClassName(false)}>
                          <ChatSystemNote>The call dropped. Anything said so far is saved below.</ChatSystemNote>
                        </div>
                      ) : null}
                    </Fragment>
                  ))}
                  {queuedMessage === null ? null : (
                    <MessageScrollerItem messageId="queued-message" scrollAnchor className={entryItemClassName(false)}>
                      <ChatTimelineMessage
                        isActive
                        message={{ id: "queued-message", parts: [{ text: queuedMessage, type: "text" }], role: "user" }}
                        status="submitted"
                      />
                    </MessageScrollerItem>
                  )}
                  {showPendingReply || (queuedMessage !== null && !failed && !hasConversationStartFailed) ? (
                    <ChatPendingReply isFirst={false} />
                  ) : null}
                  {queuedMessage !== null && failed && isReady ? <ChatSendFailed withPoof onRetry={start} /> : null}
                  {hasConversationStartFailed && !isReady ? (
                    <ChatSendFailed withPoof onRetry={() => startConversation({ fresh: false })} />
                  ) : null}
                  {isSavingCall ? (
                    <div className={entryItemClassName(false)}>
                      <ChatSystemNote busy>Saving your call…</ChatSystemNote>
                    </div>
                  ) : null}
                  {isCallLate ? (
                    <div className={entryItemClassName(false)}>
                      <ChatSystemNote>Your call is still saving. Reload in a minute to see it here.</ChatSystemNote>
                    </div>
                  ) : null}
                  {status === "error" ? (
                    <ChatSendFailed
                      withPoof={visibleMessages.at(-1)?.role !== "assistant"}
                      onRetry={() => {
                        const last = visibleMessages.at(-1);
                        const question = last?.role === "assistant" ? visibleMessages.at(-2) : last;
                        if (question?.role === "user") storedIds().delete(question.id);
                        clearError?.();
                        activeTurnRef.current = chatState.conversation?.id;
                        void regenerate?.();
                      }}
                    />
                  ) : null}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>

          {showStarterPrompts ? (
            <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
              <ChatStarterPrompts disabled={queuedMessage !== null} onStarterPrompt={handleStarterPrompt} />
            </div>
          ) : null}

          <div className="sticky bottom-0 z-10" onInputCapture={warmChatEngine}>
            <div className="relative mx-auto w-full max-w-3xl px-4 sm:px-6">
              <div className="bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/75">
                <ChatComposerBlock
                  ref={composerRef}
                  isStreaming={isBusy}
                  onResumeRequest={handleResumeRequest}
                  onSend={handleSend}
                  onStop={handleStop}
                  onVoice={isVoiceEnabled() ? handleVoiceStart : undefined}
                  onVoiceIntent={() => void loadVoiceCall()}
                  voiceDisabled={isSavingCall}
                  voiceResting={voiceResting}
                />
              </div>
            </div>
          </div>
        </div>
        {voiceCall ? (
          <ChatVoiceBoundary
            fallback={
              <ChatVoiceScreen
                message={VOICE_REFUSAL_COPY.connect_failed}
                onEscape={() => handleVoiceEnd(null)}
                poof="confused"
              >
                <VoiceBackButton onClick={() => handleVoiceEnd(null)} />
              </ChatVoiceScreen>
            }
            onError={handleVoiceLoadFailed}
          >
            <Suspense
              fallback={
                <ChatVoiceScreen
                  announcement="Connecting to Poof"
                  note={VOICE_PRIVACY_NOTE}
                  onEscape={handleVoiceCancel}
                  poof="thinking"
                  status="Connecting"
                >
                  <VoiceEndButton onClick={handleVoiceCancel} />
                </ChatVoiceScreen>
              }
            >
              <ChatVoiceCall call={voiceCall.call} context={voiceCall.context} onClose={handleVoiceEnd} />
            </Suspense>
          </ChatVoiceBoundary>
        ) : null}
      </section>
    </PoofSignalsContext>
  );
}
