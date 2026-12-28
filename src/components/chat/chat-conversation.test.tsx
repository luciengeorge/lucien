import type { UIMessage } from "ai";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatConversation } from "./chat-conversation";

const capture = vi.fn();
vi.mock("#/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("#/lib/analytics")>()),
  useAnalytics: () => ({ capture }),
}));

const engine = { ready: true, start: vi.fn(), send: vi.fn() };
const chat: {
  messages: UIMessage[];
  setMessages: ReturnType<typeof vi.fn>;
  status: "ready" | "streaming" | "submitted";
  stop: ReturnType<typeof vi.fn>;
} = { messages: [], setMessages: vi.fn(), status: "ready", stop: vi.fn() };
vi.mock("./use-chat-engine", () => ({
  warmChatEngine: vi.fn(),
  useChatEngine: () => ({
    ...chat,
    clearError: vi.fn(),
    regenerate: vi.fn(),
    start: engine.start,
    sendMessage: engine.ready ? engine.send : undefined,
  }),
}));

const resumeOrStartConversation = vi.fn();
vi.mock("#/lib/functions/start-new-conversation", () => ({
  resumeOrStartConversation: () => resumeOrStartConversation(),
  startNewConversation: vi.fn(),
}));
// The voice server functions import the Convex auth client, which needs env CI doesn't have.
vi.mock("#/lib/functions/get-conversation", () => ({ getConversation: vi.fn() }));
vi.mock("#/lib/functions/release-voice-call", () => ({ releaseVoiceCall: vi.fn() }));
vi.mock("#/lib/functions/start-voice-call", () => ({ startVoiceCall: vi.fn() }));

afterEach(() => {
  cleanup();
  capture.mockClear();
  engine.ready = true;
  engine.start.mockClear();
  engine.send.mockClear();
  chat.setMessages.mockReset();
  resumeOrStartConversation.mockReset();
});

const user: UIMessage = { id: "u1", parts: [{ text: "What does he build?", type: "text" }], role: "user" };
const partialReply: UIMessage = { id: "a1", parts: [{ text: "He builds", type: "text" }], role: "assistant" };

function renderConversation() {
  const queryClient = new QueryClient();
  const ui = () => (
    <QueryClientProvider client={queryClient}>
      <ChatConversation
        chatState={{
          conversation: { id: "conv-1", sessionId: "s", createdAt: 0, updatedAt: 0 },
          serializedMessages: [],
        }}
        onConversationChange={vi.fn()}
      />
    </QueryClientProvider>
  );
  const result = render(ui());
  return { container: result.container, rerender: () => result.rerender(ui()) };
}

const capturedEvents = () => capture.mock.calls.map(([event]) => event);

function sendWhileLoading() {
  chat.messages = [];
  chat.status = "ready";
  engine.ready = false;
  const { rerender } = renderConversation();
  const composer = screen.getByRole("textbox");
  fireEvent.change(composer, { target: { value: "First question" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(engine.start).toHaveBeenCalledOnce();
  expect(engine.send).not.toHaveBeenCalled();
  return { composer, rerender };
}

it("sends a queued question exactly once when the engine arrives", () => {
  const { rerender } = sendWhileLoading();
  engine.ready = true;
  rerender();
  rerender();
  expect(engine.send).toHaveBeenCalledExactlyOnceWith({ text: "First question" });
});

it("restores a stopped question ahead of the next draft and never sends it", () => {
  const { composer, rerender } = sendWhileLoading();
  fireEvent.change(composer, { target: { value: "Second draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  engine.ready = true;
  rerender();
  expect(screen.getByDisplayValue(/First question\s+Second draft/)).toBe(composer);
  expect(engine.send).not.toHaveBeenCalled();
});

describe("ChatConversation reply analytics", () => {
  it("ignores the static intro, saved intro and resumed replies", () => {
    chat.status = "ready";
    chat.messages = [{ ...partialReply, id: "static" }];
    const { rerender } = renderConversation();
    chat.messages = [{ ...partialReply, id: "saved" }];
    rerender();
    chat.messages = [user, partialReply];
    rerender();
    expect(capturedEvents()).not.toContain("chat_response_completed");
  });

  it("records a reply that finishes as completed", () => {
    chat.messages = [user, partialReply];
    chat.status = "streaming";
    const { rerender } = renderConversation();

    chat.status = "ready";
    rerender();

    expect(capturedEvents()).toContain("chat_response_completed");
  });

  /* A stopped reply is partial: counting it as completed would inflate the completion metrics. */
  it("records a reply the visitor stopped as stopped, not completed", () => {
    chat.messages = [user, partialReply];
    chat.status = "streaming";
    const { rerender } = renderConversation();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    chat.status = "ready";
    rerender();

    expect(chat.stop).toHaveBeenCalled();
    expect(capturedEvents()).toContain("chat_response_stopped");
    expect(capturedEvents()).not.toContain("chat_response_completed");
  });

  it("reports zero received text after undo removes the question and reveals an older answer", async () => {
    chat.messages = [partialReply, user];
    chat.status = "submitted";
    const { rerender } = renderConversation();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(chat.setMessages).toHaveBeenCalledOnce());
    chat.messages = [partialReply];
    chat.status = "ready";
    rerender();
    expect(capture).toHaveBeenCalledWith("chat_response_stopped", { response_length: 0, visible_message_count: 1 });
    expect(capturedEvents()).not.toContain("chat_response_completed");
  });

  /* The common case: the visitor stops while "Thinking…" shows, before any text. */
  it("records a stop before the first word, with nothing received", () => {
    chat.messages = [user];
    chat.status = "submitted";
    const { rerender } = renderConversation();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    chat.status = "ready";
    rerender();

    expect(capture).toHaveBeenCalledWith("chat_response_stopped", { response_length: 0, visible_message_count: 1 });
  });
});

describe("ChatConversation resume analytics", () => {
  const intro: UIMessage = { id: "intro", parts: [{ text: "Hi, I'm Poof", type: "text" }], role: "assistant" };
  const conversation = { createdAt: 0, id: "conv-9", sessionId: "s", updatedAt: 0 };

  function renderWithoutConversation() {
    chat.messages = [];
    chat.status = "ready";
    const onConversationChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatConversation
          chatState={{ conversation: null, serializedMessages: [] }}
          onConversationChange={onConversationChange}
        />
      </QueryClientProvider>,
    );
    return { onConversationChange };
  }

  it("records a conversation the visitor comes back to", async () => {
    resumeOrStartConversation.mockResolvedValue({
      conversation,
      serializedMessages: [intro, user].map((message) => JSON.stringify(message)),
    });
    renderWithoutConversation();

    await waitFor(() => expect(capture).toHaveBeenCalledWith("conversation_resumed", { message_count: 2 }));
  });

  /* Every new conversation already holds the intro, so "has messages" is not "resumed". */
  it("does not count a brand new conversation as resumed", async () => {
    resumeOrStartConversation.mockResolvedValue({ conversation, serializedMessages: [JSON.stringify(intro)] });
    const { onConversationChange } = renderWithoutConversation();

    // onSuccess decides on the event before it hands the conversation over.
    await waitFor(() => expect(onConversationChange).toHaveBeenCalled());
    expect(capturedEvents()).not.toContain("conversation_resumed");
  });
});

describe("ChatConversation and Poof", () => {
  const poofMood = (container: HTMLElement) =>
    container.querySelector('[data-slot="poof-mark"]')?.getAttribute("data-mood") ?? null;

  it("celebrates a reply that finishes", () => {
    chat.messages = [user, partialReply];
    chat.status = "streaming";
    const { container, rerender } = renderConversation();

    chat.status = "ready";
    rerender();

    expect(poofMood(container)).toBe("happy");
  });

  it("does not celebrate a reply the visitor stopped", () => {
    chat.messages = [user, partialReply];
    chat.status = "streaming";
    const { container, rerender } = renderConversation();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    chat.status = "ready";
    rerender();

    expect(poofMood(container)).toBe("surprised");
  });
});

describe("ChatConversation stopping a reply", () => {
  it("shows one reply generating after a stopped one, and marks the stopped one", () => {
    const emptyReply: UIMessage = { id: "a1", parts: [], role: "assistant" };
    chat.messages = [user, emptyReply];
    chat.status = "streaming";
    const { rerender } = renderConversation();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    chat.status = "ready";
    rerender();

    chat.messages = [
      user,
      emptyReply,
      { id: "u2", parts: [{ text: "Can I see Lucien's resume?", type: "text" }], role: "user" },
      { id: "a2", parts: [], role: "assistant" },
    ];
    chat.status = "streaming";
    rerender();

    expect(screen.getAllByText("Thinking…")).toHaveLength(1);
    expect(screen.getByText("Stopped")).not.toBeNull();
  });
});

describe("ChatConversation undo send", () => {
  const composer = () => screen.getByLabelText<HTMLTextAreaElement>("Ask Poof about Lucien");
  const remainingAfter = (call: unknown) => {
    if (typeof call !== "function") throw new Error("setMessages was not given an updater");
    return call(chat.messages).map((message: UIMessage) => message.id);
  };

  it("takes the question back into the composer when stopped before any answer", async () => {
    const intro: UIMessage = { id: "intro", parts: [{ text: "Hi, I'm Poof.", type: "text" }], role: "assistant" };
    chat.messages = [intro, user];
    chat.status = "submitted";
    renderConversation();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await waitFor(() => expect(composer().value).toBe("What does he build?"));
    expect(remainingAfter(chat.setMessages.mock.calls[0]?.[0])).toEqual(["intro"]);
  });

  it("also drops the empty reply when one had started", async () => {
    chat.messages = [user, { id: "a1", parts: [], role: "assistant" }];
    chat.status = "streaming";
    renderConversation();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await waitFor(() => expect(composer().value).toBe("What does he build?"));
    expect(remainingAfter(chat.setMessages.mock.calls[0]?.[0])).toEqual([]);
  });

  it("keeps a draft typed while the reply ran, after the restored question", async () => {
    chat.messages = [user];
    chat.status = "submitted";
    renderConversation();

    fireEvent.change(composer(), { target: { value: "and his side projects?" } });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));

    await waitFor(() => expect(composer().value).toBe("What does he build?\nand his side projects?"));
  });

  it("keeps a partly written answer and leaves the composer empty", async () => {
    chat.messages = [user, partialReply];
    chat.status = "streaming";
    renderConversation();

    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await Promise.resolve();

    expect(chat.setMessages).not.toHaveBeenCalled();
    expect(composer().value).toBe("");
  });
});
