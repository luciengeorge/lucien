import type { ChatConversationState } from "#/lib/chat-types";
import type { UIMessage } from "ai";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatConversation } from "./chat-conversation";

const capture = vi.fn();
vi.mock("#/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("#/lib/analytics")>()),
  useAnalytics: () => ({ capture }),
}));

const chat: { messages: UIMessage[]; setMessages: ReturnType<typeof vi.fn>; status: "ready" | "streaming" | "error" } =
  {
    messages: [],
    setMessages: vi.fn(),
    status: "ready",
  };
vi.mock("./use-chat-engine", () => ({
  warmChatEngine: vi.fn(),
  useChatEngine: () => ({ ...chat, clearError: vi.fn(), regenerate: vi.fn(), sendMessage: vi.fn(), stop: vi.fn() }),
}));

const resumeOrStartConversation = vi.fn<() => Promise<ChatConversationState>>();
vi.mock("#/lib/functions/start-new-conversation", () => ({
  resumeOrStartConversation: () => resumeOrStartConversation(),
  startNewConversation: vi.fn(),
}));

const getConversation = vi.fn();
vi.mock("#/lib/functions/get-conversation", () => ({
  getConversation: (options: unknown) => getConversation(options),
}));

const waitForVoiceTranscript = vi.hoisted(() => {
  const holder: { override: (() => Promise<unknown>) | null } = { override: null };
  return holder;
});
vi.mock("./chat-voice.utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chat-voice.utils")>();
  return {
    ...actual,
    waitForVoiceTranscript: (options: Parameters<typeof actual.waitForVoiceTranscript>[0]) =>
      waitForVoiceTranscript.override?.() ?? actual.waitForVoiceTranscript({ ...options, intervalMs: 10 }),
  };
});

const startVoiceCall = vi.fn();
const checkVoiceResting = vi.fn();
vi.mock("#/lib/functions/start-voice-call", () => ({
  checkVoiceResting: () => checkVoiceResting(),
  startVoiceCall: () => startVoiceCall(),
}));

const releaseVoiceCall = vi.fn();
vi.mock("#/lib/functions/release-voice-call", () => ({
  releaseVoiceCall: (options: unknown) => releaseVoiceCall(options),
}));

const settleVoiceCall = vi.fn();
vi.mock("#/lib/functions/settle-voice-call", () => ({
  settleVoiceCall: (options: unknown) => settleVoiceCall(options),
}));

const sendContactMessage = vi.fn();
vi.mock("#/lib/functions/send-contact-message", () => ({
  sendContactMessage: (options: unknown) => sendContactMessage(options),
}));

type SdkProps = {
  onConnect?: (props: { conversationId: string }) => void;
  onDisconnect?: (details: { reason: string }) => void;
  onError?: (message: string, context?: unknown) => void;
  onMessage?: (props: { message: string; role: "agent" | "user" }) => void;
};
type SessionOptions = {
  clientTools: Record<string, (parameters?: unknown) => unknown>;
  connectionType: string;
  conversationToken: string;
  dynamicVariables: Record<string, string>;
};
const sdk: {
  endSession: ReturnType<typeof vi.fn>;
  inputFrequencies: ReturnType<typeof vi.fn<() => Uint8Array>>;
  isSpeaking: boolean;
  props: SdkProps;
  sendContextualUpdate: ReturnType<typeof vi.fn>;
  startSession: ReturnType<typeof vi.fn<(options: SessionOptions) => void>>;
} = {
  endSession: vi.fn(),
  inputFrequencies: vi.fn(() => new Uint8Array(64).fill(180)),
  isSpeaking: false,
  props: {},
  sendContextualUpdate: vi.fn(),
  startSession: vi.fn<(options: SessionOptions) => void>(),
};
vi.mock("@elevenlabs/react", () => ({
  ConversationProvider: ({ children }: { children: React.ReactNode }) => children,
  useConversation: (props: SdkProps) => {
    sdk.props = props;
    return {
      endSession: sdk.endSession,
      getInputByteFrequencyData: sdk.inputFrequencies,
      getInputVolume: () => 0,
      getOutputVolume: () => 0,
      isSpeaking: sdk.isSpeaking,
      sendContextualUpdate: sdk.sendContextualUpdate,
      startSession: sdk.startSession,
    };
  },
}));

const getUserMedia = vi.fn();

const intro: UIMessage = { id: "intro", parts: [{ text: "Hi, I'm Poof", type: "text" }], role: "assistant" };
const question: UIMessage = { id: "u1", parts: [{ text: "What does he build?", type: "text" }], role: "user" };
const answer: UIMessage = { id: "a1", parts: [{ text: "AI products.", type: "text" }], role: "assistant" };
const conversation = { createdAt: 0, id: "conv-1", sessionId: "s", updatedAt: 0 };
const granted = {
  callId: "call-1",
  conversationId: "conv-1",
  maxSecs: 240,
  ok: true,
  today: "Monday, 26 October 2026",
  token: "webrtc-token",
};

function renderChat(
  onConversationChange = vi.fn(),
  { voiceResting = false, withConversation = true, serializedMessages = Array<string>() } = {},
) {
  const client = new QueryClient();
  const ui = () => (
    <QueryClientProvider client={client}>
      <ChatConversation
        chatState={{ conversation: withConversation ? conversation : null, serializedMessages, voiceResting }}
        onConversationChange={onConversationChange}
      />
    </QueryClientProvider>
  );
  const { unmount, rerender } = render(ui());
  return { onConversationChange, unmount, rerender: () => rerender(ui()) };
}

async function startCall() {
  fireEvent.click(screen.getByRole("button", { name: "Talk to Poof" }));
  await screen.findByRole("dialog", { name: "Voice call with Poof" });
}

async function connect() {
  await startCall();
  await waitFor(() => expect(sdk.startSession).toHaveBeenCalled());
  act(() => sdk.props.onConnect?.({ conversationId: "el-1" }));
}

const capturedEvents = () => capture.mock.calls.map(([event]) => event);

beforeEach(() => {
  // jsdom has no canvas; the waveform draws nothing here, and these tests only need it fed.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubEnv("VITE_VOICE_ENABLED", "true");
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] });
  startVoiceCall.mockResolvedValue(granted);
  resumeOrStartConversation.mockResolvedValue({ conversation, serializedMessages: [] });
  releaseVoiceCall.mockResolvedValue(null);
  checkVoiceResting.mockResolvedValue(false);
  settleVoiceCall.mockResolvedValue({ status: "settled" });
  getConversation.mockResolvedValue({ conversation, serializedMessages: [] });
  waitForVoiceTranscript.override = null;
  chat.messages = [intro];
  chat.status = "ready";
  sdk.isSpeaking = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  sdk.props = {};
});

describe("voice entry", () => {
  it("is not offered while the flag is off", () => {
    vi.stubEnv("VITE_VOICE_ENABLED", "");
    renderChat();
    expect(screen.queryByRole("button", { name: "Talk to Poof" })).toBeNull();
  });

  it("gives way to Stop while a reply streams", () => {
    chat.messages = [intro, question];
    chat.status = "streaming";
    renderChat();
    expect(screen.queryByRole("button", { name: "Talk to Poof" })).toBeNull();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });
});

describe("voice before the conversation exists", () => {
  const talk = () => screen.getByRole("button", { name: "Talk to Poof" });

  it("enables the button at once, asks for the mic, and starts the call only once the conversation arrives", async () => {
    let arrive!: (state: ChatConversationState) => void;
    resumeOrStartConversation.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    function Harness() {
      const [state, setState] = useState<ChatConversationState>({ conversation: null, serializedMessages: [] });
      return (
        <QueryClientProvider client={new QueryClient()}>
          <ChatConversation chatState={state} onConversationChange={setState} />
        </QueryClientProvider>
      );
    }
    render(<Harness />);
    expect(talk().getAttribute("aria-disabled")).toBeNull();

    await startCall();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    expect(startVoiceCall).not.toHaveBeenCalled();

    await act(async () => arrive({ conversation, serializedMessages: [] }));
    await waitFor(() => expect(startVoiceCall).toHaveBeenCalledTimes(1));
  });

  it("never reserves a call when the visitor leaves before the conversation arrives", async () => {
    let arrive!: (state: ChatConversationState) => void;
    resumeOrStartConversation.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    function Harness() {
      const [state, setState] = useState<ChatConversationState>({ conversation: null, serializedMessages: [] });
      return (
        <QueryClientProvider client={new QueryClient()}>
          <ChatConversation chatState={state} onConversationChange={setState} />
        </QueryClientProvider>
      );
    }
    render(<Harness />);

    await startCall();
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    fireEvent.keyDown(document, { key: "Escape" });
    await act(async () => arrive({ conversation, serializedMessages: [] }));
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(startVoiceCall).not.toHaveBeenCalled();
  });

  it("gives the connect_failed message and never calls the server when creation fails", async () => {
    resumeOrStartConversation.mockRejectedValue(new Error("boom"));
    renderChat(vi.fn(), { withConversation: false });
    await startCall();

    expect(await screen.findByText(/couldn't connect/)).toBeTruthy();
    expect(startVoiceCall).not.toHaveBeenCalled();
  });
});

describe("voice call", () => {
  it("opens at once and starts a WebRTC session with the call's token and variables", async () => {
    renderChat();
    await startCall();

    expect(screen.getByText(/processed by ElevenLabs/)).toBeTruthy();
    // The first test to open a call also pays for compiling the lazily loaded call code.
    await waitFor(() => expect(sdk.startSession).toHaveBeenCalledTimes(1), { timeout: 5000 });
    const options = sdk.startSession.mock.calls[0]?.[0];
    expect(options).toMatchObject({
      connectionType: "webrtc",
      conversationToken: "webrtc-token",
      dynamicVariables: { call_id: "call-1", today: "Monday, 26 October 2026" },
    });
    expect(Object.keys(options?.clientTools ?? {})).toEqual(["show_contact_form", "set_mood"]);
  });

  it.each([
    ["visitor_limit", /all the talking for today/],
    ["ip_limit", /all the talking for today/],
    ["global_limit", /resting for the month/],
    ["call_active", /already open/],
    ["unavailable", /isn't available right now/],
  ])("explains a %s refusal and leads back to the chat", async (reason, copy) => {
    startVoiceCall.mockResolvedValue({ ok: false, reason });
    renderChat();
    await startCall();

    expect(await screen.findByText(copy)).toBeTruthy();
    expect(sdk.startSession).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith("voice_call_refused", { reason });

    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says how to allow the microphone, without spending a call, when it is blocked", async () => {
    getUserMedia.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    renderChat();
    await startCall();

    expect(await screen.findByText(/address bar/)).toBeTruthy();
    expect(startVoiceCall).not.toHaveBeenCalled();
  });

  it("hands Poof the typed chat once connected", async () => {
    chat.messages = [intro, question, answer];
    renderChat();
    await connect();

    expect(sdk.sendContextualUpdate).toHaveBeenCalledTimes(1);
    expect(sdk.sendContextualUpdate.mock.calls[0]?.[0]).toContain("Visitor: What does he build?\nPoof: AI products.");
    expect(capturedEvents()).toContain("voice_call_started");
  });

  it("sends nothing when the visitor has not typed anything", async () => {
    renderChat();
    await connect();

    expect(sdk.sendContextualUpdate).not.toHaveBeenCalled();
  });

  it("counts down the last thirty seconds and hangs up at zero", async () => {
    startVoiceCall.mockResolvedValue({ ...granted, maxSecs: 40 });
    renderChat();
    await startCall();
    await waitFor(() => expect(sdk.startSession).toHaveBeenCalled());
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    act(() => sdk.props.onConnect?.({ conversationId: "el-1" }));

    act(() => vi.advanceTimersByTime(5000));
    expect(screen.queryByText(/left$/)).toBeNull();

    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("0:25 left")).toBeTruthy();

    act(() => vi.advanceTimersByTime(26_000));
    expect(sdk.endSession).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(capture).toHaveBeenCalledWith("voice_call_ended", expect.objectContaining({ ended_by: "timer" }));
  });

  it("opens the contact form when Poof calls show_contact_form, and keeps the call going", async () => {
    sendContactMessage.mockResolvedValue({ status: "sent" });
    renderChat();
    await connect();

    act(() => {
      sdk.startSession.mock.calls[0]?.[0].clientTools.show_contact_form?.();
    });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Let's talk about a role." } });
    fireEvent.change(screen.getByLabelText(/How to reach you/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to Lucien" }));

    expect(await screen.findByText("Message sent to Lucien")).toBeTruthy();
    expect(sendContactMessage).toHaveBeenCalledWith({
      data: { contact: "ada@example.com", message: "Let's talk about a role.", name: "" },
    });
    expect(sdk.endSession).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Voice call with Poof" })).toBeTruthy();
  });

  describe("show_contact_form parameters", () => {
    async function openForm(parameters?: unknown) {
      renderChat();
      await connect();
      const show = (next?: unknown) =>
        act(() => {
          sdk.startSession.mock.calls[0]?.[0].clientTools.show_contact_form?.(next);
        });
      show(parameters);
      return show;
    }
    const field = (label: string | RegExp) => screen.getByLabelText(label);

    it("opens the form filled in with what the visitor already said, still editable", async () => {
      await openForm({ contact: " ada@example.com ", message: "Let's talk about a role.", name: "Ada" });

      expect(field("Message")).toHaveProperty("value", "Let's talk about a role.");
      expect(field(/How to reach you/)).toHaveProperty("value", "ada@example.com");
      expect(field(/Your name/)).toHaveProperty("value", "Ada");
      fireEvent.change(field(/Your name/), { target: { value: "Ada L" } });
      expect(field(/Your name/)).toHaveProperty("value", "Ada L");
    });

    it("sends the prefilled values", async () => {
      sendContactMessage.mockResolvedValue({ status: "sent" });
      await openForm({ contact: "ada@example.com", message: "Hi Lucien", name: "Ada" });

      fireEvent.click(screen.getByRole("button", { name: "Send to Lucien" }));

      await screen.findByText("Message sent to Lucien");
      expect(sendContactMessage).toHaveBeenCalledWith({
        data: { contact: "ada@example.com", message: "Hi Lucien", name: "Ada" },
      });
    });

    it("ignores values that are not strings or are over the form's limits, keeping the rest", async () => {
      await openForm({ contact: "x".repeat(201), message: "Hello", name: 42 });

      expect(field("Message")).toHaveProperty("value", "Hello");
      expect(field(/How to reach you/)).toHaveProperty("value", "");
      expect(field(/Your name/)).toHaveProperty("value", "");
    });

    it("opens an empty form when called with nothing, or with junk", async () => {
      await openForm(null);

      expect(field("Message")).toHaveProperty("value", "");
      expect(field(/How to reach you/)).toHaveProperty("value", "");
      expect(field(/Your name/)).toHaveProperty("value", "");
    });

    it("on a second call fills only the empty fields, never what the visitor typed", async () => {
      const show = await openForm({ name: "Ada" });
      fireEvent.change(field("Message"), { target: { value: "My own words" } });
      fireEvent.change(field(/Your name/), { target: { value: "Ada L" } });

      show({ contact: "ada@example.com", message: "Poof's version", name: "Ada" });

      expect(field("Message")).toHaveProperty("value", "My own words");
      expect(field(/Your name/)).toHaveProperty("value", "Ada L");
      expect(field(/How to reach you/)).toHaveProperty("value", "ada@example.com");
    });
  });

  it("shows the mood Poof sets on the call's face, and ignores moods it does not know", async () => {
    renderChat();
    await connect();
    const face = () =>
      screen.getByRole("dialog", { name: "Voice call with Poof" }).querySelector('[data-slot="poof-mark"]');
    const setMood = (parameters: unknown) =>
      act(() => {
        sdk.startSession.mock.calls[0]?.[0].clientTools.set_mood?.(parameters);
      });

    expect(face()?.getAttribute("data-feeling")).toBe("neutral");
    setMood({ mood: "excited" });
    expect(face()?.getAttribute("data-feeling")).toBe("excited");
    setMood({ mood: "grumpy" });
    setMood(null);
    expect(face()?.getAttribute("data-feeling")).toBe("excited");
  });

  it("takes the mood from an audio tag opening the agent's turn, and ignores unknown tags", async () => {
    renderChat();
    await connect();
    const face = () =>
      screen.getByRole("dialog", { name: "Voice call with Poof" }).querySelector('[data-slot="poof-mark"]');
    const say = (message: string, role: "agent" | "user" = "agent") =>
      act(() => {
        sdk.props.onMessage?.({ message, role });
      });

    say("[Thoughtful] Lucien studied at McGill.");
    expect(face()?.getAttribute("data-feeling")).toBe("thoughtful");
    say("[grumpy] Hmm.");
    say("[excited] Not the visitor.", "user");
    say("Yes [excited] there.");
    expect(face()?.getAttribute("data-feeling")).toBe("thoughtful");
  });

  it("ends on Escape", async () => {
    renderChat();
    await connect();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(sdk.endSession).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes when Poof hangs up", async () => {
    renderChat();
    await connect();

    act(() => sdk.props.onDisconnect?.({ reason: "agent" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(capture).toHaveBeenCalledWith("voice_call_ended", expect.objectContaining({ ended_by: "agent" }));
  });

  it("refetches the chat after hanging up until the call's transcript is in it", async () => {
    const said: UIMessage = {
      id: "voice-el-1-0",
      metadata: { callId: "call-1", channel: "voice" },
      parts: [{ text: "Tell me about Fyxer", type: "text" }],
      role: "user",
    };
    getConversation
      .mockResolvedValueOnce({ conversation, serializedMessages: [JSON.stringify(intro)] })
      .mockResolvedValue({ conversation, serializedMessages: [JSON.stringify(intro), JSON.stringify(said)] });
    renderChat();
    await connect();

    fireEvent.click(screen.getByRole("button", { name: "End call" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Saving your call…").closest('[role="status"]')?.className).toContain("text-center");
    await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce(), { timeout: 4000 });
    const update = chat.setMessages.mock.calls[0]![0];
    const question = { ...said, id: "typed", metadata: undefined };
    expect(update([intro])).toEqual([intro, said]);
    expect(update([intro, question])).toEqual([intro, said, question]);
    expect(getConversation).toHaveBeenCalledTimes(2);
    expect(getConversation).toHaveBeenCalledWith({ data: { conversationId: "conv-1" } });
    // Read-only: a blip must never start a fresh conversation and move the visitor onto it.
    expect(resumeOrStartConversation).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("Saving your call…")).toBeNull());
  });

  it("drops a question withdrawn by another tab while keeping an unsaved local send", async () => {
    chat.messages = [intro, question];
    const voice: UIMessage = { ...answer, id: "voice", metadata: { callId: "call-1", channel: "voice" } };
    const local = { ...question, id: "new", parts: [{ type: "text" as const, text: "New question" }] };
    getConversation.mockResolvedValue({
      conversation,
      serializedMessages: [intro, voice].map((m) => JSON.stringify(m)),
    });
    renderChat(vi.fn(), { serializedMessages: chat.messages.map((m) => JSON.stringify(m)) });
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
    const [merge] = chat.setMessages.mock.calls[0]!;
    expect(merge([intro, question, local])).toEqual([intro, voice, local]);
  });

  it.each(["answer", "receipt"])("recovers a question first seen on a previous call for a late %s", async (kind) => {
    const { rerender } = renderChat();
    const voice: UIMessage = { ...answer, id: "voice", metadata: { callId: "call-1", channel: "voice" } };
    const late: UIMessage = {
      ...answer,
      metadata: { replyTo: question.id, complete: kind === "answer" },
      parts:
        kind === "answer"
          ? answer.parts
          : [
              {
                type: "tool-contact_lucien",
                toolCallId: "c",
                input: {},
                state: "output-available",
                output: { status: "sent" },
              },
            ],
    };
    async function refresh(messages: UIMessage[]) {
      getConversation.mockResolvedValue({ conversation, serializedMessages: messages.map((m) => JSON.stringify(m)) });
      chat.setMessages.mockClear();
      sdk.startSession.mockClear();
      await connect();
      fireEvent.click(screen.getByRole("button", { name: "End call" }));
      await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
      const [merge] = chat.setMessages.mock.calls[0]!;
      chat.messages = merge(chat.messages);
      rerender();
    }
    await refresh([intro, question, voice]);
    expect(chat.messages).toEqual([intro, question, voice]);
    await refresh([intro, voice]);
    expect(chat.messages).toEqual([intro, voice]);
    await refresh([intro, voice, late]);
    expect(chat.messages).toEqual([intro, voice, question, late]);
  });

  it("restores a completed text answer and its question when a stopped retry removed the question", async () => {
    const earlier = { ...question, id: "unrelated" };
    const completed = { ...answer, metadata: { replyTo: question.id, complete: true } };
    const partial = { ...answer, id: "retry", metadata: { replyTo: question.id, complete: false } };
    const voice: UIMessage = { ...answer, id: "voice", metadata: { callId: "call-1", channel: "voice" } };
    chat.status = "error";
    chat.messages = [intro, earlier, question, partial];
    getConversation.mockResolvedValue({
      conversation,
      serializedMessages: [intro, earlier, completed, partial, voice].map((m) => JSON.stringify(m)),
    });
    renderChat(vi.fn(), { serializedMessages: chat.messages.map((m) => JSON.stringify(m)) });
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
    const [merge] = chat.setMessages.mock.calls[0]!;
    expect(merge(chat.messages)).toEqual([intro, earlier, question, completed, voice]);
    expect(merge([intro, earlier])).toEqual([intro, earlier, question, completed, voice]);
  });

  it.each(["failed", "sent"] as const)(
    "reconciles an earlier %s contact reply when another tab stops a retry and withdraws its question",
    async (status) => {
      const earlier = { ...question, id: "unrelated" };
      const partial: UIMessage = {
        ...answer,
        metadata: { replyTo: question.id, complete: false },
        parts: [
          ...answer.parts,
          {
            type: "tool-contact_lucien",
            toolCallId: "prior",
            input: {},
            state: "output-available",
            output: { status },
          },
        ],
      };
      const voice: UIMessage = { ...answer, id: "voice", metadata: { callId: "call-1", channel: "voice" } };
      chat.messages = [intro, earlier, question, partial];
      getConversation.mockResolvedValue({
        conversation,
        serializedMessages: [intro, earlier, partial, voice].map((m) => JSON.stringify(m)),
      });
      renderChat(vi.fn(), { serializedMessages: chat.messages.map((m) => JSON.stringify(m)) });
      await connect();
      fireEvent.click(screen.getByRole("button", { name: "End call" }));
      await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
      const [merge] = chat.setMessages.mock.calls[0]!;
      expect(merge(chat.messages)).toEqual(
        status === "sent" ? [intro, earlier, question, partial, voice] : [intro, earlier, voice],
      );
    },
  );

  it.each([
    { order: "before", retry: false, missingQuestion: false },
    { order: "after", retry: false, missingQuestion: false },
    { order: "before", retry: true, missingQuestion: false },
    { order: "after", retry: true, missingQuestion: true },
    { order: "before", retry: true, missingQuestion: true },
    { order: "after", retry: false, missingQuestion: true },
  ])(
    "keeps a sent receipt arriving $order Stop and the next draft (retry: $retry, missing question: $missingQuestion)",
    async ({ order, retry, missingQuestion }) => {
      const voice: UIMessage = { ...answer, id: "voice", metadata: { callId: "call-1", channel: "voice" } };
      const receipt: UIMessage = {
        id: "receipt",
        role: "assistant",
        metadata: { replyTo: question.id, complete: false },
        parts: [
          {
            type: "tool-contact_lucien",
            toolCallId: "c1",
            input: {},
            state: "output-available",
            output: { status: "sent" },
          },
        ],
      };
      const saved = [intro, voice, ...(missingQuestion ? [] : [question]), receipt];
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      getConversation.mockImplementation(async () => {
        await gate;
        return { conversation, serializedMessages: saved.map((m) => JSON.stringify(m)) };
      });
      const { rerender } = renderChat();
      await connect();
      fireEvent.click(screen.getByRole("button", { name: "End call" }));
      chat.messages = [
        intro,
        question,
        { ...receipt, id: retry ? "empty-retry" : receipt.id, parts: [], metadata: undefined },
      ];
      chat.status = "streaming";
      rerender();
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Next draft" } });
      if (order === "before") {
        release();
        await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
      }
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      if (order === "after") {
        await waitFor(() => expect(screen.getByDisplayValue(/What does he build/)).toBeTruthy());
        // The real engine applies the undo immediately, before the receipt
        // changes which messages are marked withdrawn.
        const [undo] = chat.setMessages.mock.calls[0]!;
        chat.messages = undo(chat.messages);
        expect(chat.messages).toEqual([intro]);
        chat.setMessages.mockClear();
        release();
      }
      await waitFor(() =>
        expect(chat.setMessages.mock.calls.some(([, options]) => options?.savedTranscript)).toBe(true),
      );
      const merged = chat.setMessages.mock.calls.reduce((messages, [apply]) => apply(messages), chat.messages);
      expect(merged).toEqual([intro, voice, question, receipt]);
      expect(screen.getByDisplayValue("Next draft")).toBeTruthy();
    },
  );

  it("preserves a retried pre-call question when the transcript predates its first successful write", async () => {
    chat.messages = [intro, question];
    const voice: UIMessage = { ...answer, id: "voice", metadata: { callId: "call-1", channel: "voice" } };
    const saved = [intro, voice];
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    getConversation.mockImplementation(async () => {
      await gate;
      return { conversation, serializedMessages: saved.map((message) => JSON.stringify(message)) };
    });
    chat.status = "error";
    renderChat(vi.fn(), { serializedMessages: chat.messages.map((m) => JSON.stringify(m)) });
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    release();
    await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
    const [merge] = chat.setMessages.mock.calls[0]!;
    expect(merge([intro, question, answer])).toEqual([...saved, question, answer]);
  });

  it("keeps a saved answer after its question when the text stream is still catching up", async () => {
    const voice: UIMessage = {
      id: "voice",
      role: "user",
      metadata: { callId: "call-1", channel: "voice" },
      parts: [{ type: "text", text: "Hello" }],
    };
    const question: UIMessage = { id: "typed", role: "user", parts: [{ type: "text", text: "What's next?" }] };
    const answer: UIMessage = { id: "answer", role: "assistant", parts: [{ type: "text", text: "Here it is" }] };
    const saved = [intro, voice, question, answer];
    getConversation.mockResolvedValue({
      conversation,
      serializedMessages: saved.map((message) => JSON.stringify(message)),
    });
    renderChat();
    await connect();
    fireEvent.click(screen.getByRole("button", { name: "End call" }));
    await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce(), { timeout: 4000 });
    const update = chat.setMessages.mock.calls[0]![0];
    expect(update([intro, question])).toEqual(saved);
    const streaming = { ...answer, parts: [{ type: "text", text: "Here" }] };
    const local = [intro, question, streaming];
    expect(chat.setMessages.mock.calls[0]![1]).toEqual({ savedTranscript: saved });
    expect(update(local)).toEqual(saved);
    const followUp = { ...question, id: "follow-up" };
    expect(update([...local, followUp])).toEqual([...saved, followUp]);
  });

  it.each(["before", "after"])(
    "keeps a withdrawn question out when a pending transcript merges %s undo",
    async (order) => {
      const voice: UIMessage = { ...answer, id: "voice", metadata: { callId: "call-1", channel: "voice" } };
      const otherQuestion = { ...question, id: "other-tab" };
      const otherAnswer = { ...answer, metadata: { replyTo: otherQuestion.id } };
      const lateAnswer = { ...answer, id: "late", metadata: { replyTo: question.id } };
      // The other tab's answer arrives immediately after our withdrawn question.
      const saved = [intro, voice, otherQuestion, question, otherAnswer, lateAnswer];
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      getConversation.mockImplementation(async () => {
        await gate;
        return { conversation, serializedMessages: saved.map((message) => JSON.stringify(message)) };
      });
      const { rerender } = renderChat();
      await connect();
      fireEvent.click(screen.getByRole("button", { name: "End call" }));
      chat.messages = [intro, question];
      chat.status = "streaming";
      rerender();
      release();
      await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
      const [merge, options] = chat.setMessages.mock.calls[0]!;
      expect(options).toEqual({ savedTranscript: saved });
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await waitFor(() => expect(chat.setMessages).toHaveBeenCalledTimes(2));
      const undo = chat.setMessages.mock.calls[1]![0];
      const messages = order === "before" ? undo(merge(chat.messages)) : merge(undo(chat.messages));
      expect(messages).toEqual([intro, voice, otherQuestion, otherAnswer]);
      expect(screen.getByDisplayValue("What does he build?")).toBeTruthy();
    },
  );

  it("switches the chat to the call's conversation when it is a different one", async () => {
    const other = { ...conversation, id: "conv-2" };
    const said: UIMessage = {
      id: "voice-el-1-0",
      metadata: { callId: "call-1", channel: "voice" },
      parts: [{ text: "Hello", type: "text" }],
      role: "user",
    };
    const next = { conversation: other, serializedMessages: [JSON.stringify(said)] };
    startVoiceCall.mockResolvedValue({ ...granted, conversationId: "conv-2" });
    getConversation.mockResolvedValue(next);
    const { onConversationChange } = renderChat();
    await connect();

    fireEvent.click(screen.getByRole("button", { name: "End call" }));

    await waitFor(() => expect(onConversationChange).toHaveBeenCalledWith(next));
    expect(getConversation).toHaveBeenCalledWith({ data: { conversationId: "conv-2" } });
    expect(chat.setMessages).not.toHaveBeenCalled();
  });

  it("says so quietly when the transcript is slower than the wait", async () => {
    waitForVoiceTranscript.override = async () => ({ found: false, state: { conversation, serializedMessages: [] } });
    renderChat();
    await connect();

    fireEvent.click(screen.getByRole("button", { name: "End call" }));

    expect((await screen.findByText(/still saving/)).closest('[role="status"]')?.className).toContain("text-center");
    expect(screen.queryByText("Saving your call…")).toBeNull();
  });

  it("announces the connection, not every turn", async () => {
    renderChat();
    await startCall();
    const dialog = screen.getByRole("dialog", { name: "Voice call with Poof" });
    expect(within(dialog).getByRole("status").textContent).toContain("Connecting");

    await waitFor(() => expect(sdk.startSession).toHaveBeenCalled());
    act(() => sdk.props.onConnect?.({ conversationId: "el-1" }));
    expect(within(dialog).getByRole("status").textContent).toContain("Connected");
    expect(within(dialog).getByRole("status").textContent).not.toMatch(/Listening|Talking/);
  });
});
