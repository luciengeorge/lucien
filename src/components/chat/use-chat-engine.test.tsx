import type { UIMessage } from "ai";

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useChatEngine } from "./use-chat-engine";

const intro: UIMessage = { id: "intro", role: "assistant", parts: [{ type: "text", text: "Hello" }] };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the transcript readable and waits for both the SDK and the session before sending", async () => {
  const request = vi.fn(async (_url: unknown, _options: RequestInit) => new Response("rate limit", { status: 429 }));
  vi.stubGlobal("fetch", request);
  const rateLimited = vi.fn();
  const initialProps: { id?: string } = {};
  const { result, rerender } = renderHook(({ id }: { id?: string }) => useChatEngine(id, [intro], rateLimited), {
    initialProps,
  });
  expect(result.current.messages).toEqual([intro]);
  expect(result.current.sendMessage).toBeUndefined();
  act(() => result.current.start());
  expect(request).not.toHaveBeenCalled();
  rerender({ id: "existing" });
  const delayedUpdate = result.current.setMessages;
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  expect(request).toHaveBeenCalledTimes(1);
  const body = JSON.parse(String(request.mock.calls[0]![1].body));
  expect(body).toMatchObject({
    id: "existing",
    message: { role: "user", parts: [{ type: "text", text: "question" }] },
  });
  expect(rateLimited).toHaveBeenCalledOnce();
  expect(result.current.status).toBe("error");
  expect(result.current.messages).toHaveLength(2);
  const merge = vi.fn((messages: UIMessage[]) => messages);
  act(() => delayedUpdate(merge, { savedTranscript: [intro] }));
  expect(merge).toHaveBeenCalledWith(result.current.messages);
  expect(result.current.status).toBe("error");
  act(() => result.current.clearError?.());
  expect(result.current.status).toBe("ready");
});

it("preserves voice updates made before a text engine exists", async () => {
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  const voice: UIMessage = { id: "voice", role: "user", parts: [{ type: "text", text: "hello" }] };
  act(() => result.current.setMessages([intro, voice]));
  expect(result.current.messages).toEqual([intro, voice]);
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  expect(result.current.messages).toEqual([intro, voice]);
  act(() => result.current.setMessages((messages) => messages.slice(0, 1)));
  expect(result.current.messages).toEqual([intro]);
});

it("routes a late transcript update to the live engine for the original conversation only", async () => {
  const { result, rerender } = renderHook((id: string) => useChatEngine(id, [intro], vi.fn()), {
    initialProps: "voice",
  });
  const delayedUpdate = result.current.setMessages;
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  const question: UIMessage = { id: "typed", role: "user", parts: [{ type: "text", text: "hello" }] };
  const voice: UIMessage = { ...intro, id: "voice" };
  act(() => result.current.setMessages([intro, question]));
  act(() => delayedUpdate((current) => [intro, voice, ...current.slice(1)]));
  expect(result.current.messages).toEqual([intro, voice, question]);
  rerender("other");
  act(() => delayedUpdate([voice]));
  expect(result.current.messages).toEqual([intro]);
});

it.each([
  { complete: true, previous: false },
  { complete: false, previous: false },
  { complete: undefined, previous: false },
  { complete: true, previous: true },
  { complete: false, previous: true },
  { complete: undefined, previous: true },
])(
  "recovers a disconnected stream with a completed answer (complete: $complete, prior answer: $previous)",
  async ({ complete, previous }) => {
    let disconnect = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (part: object) =>
          controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(part) + "\n\n"));
        send({ type: "start", messageId: "answer" });
        send({ type: "text-start", id: "t" });
        send({ type: "text-delta", id: "t", delta: "Partial" });
        disconnect = () => controller.error(new Error("connection lost"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream, { headers: { "Content-Type": "text/event-stream" } })),
    );
    const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
    const delayedUpdate = result.current.setMessages;
    act(() => result.current.start());
    await waitFor(() => expect(result.current.sendMessage).toBeDefined());
    let sent: Promise<void> | undefined;
    act(() => {
      sent = result.current.sendMessage!({ text: "question" });
    });
    await waitFor(() => expect(result.current.messages.at(-1)?.parts[0]).toMatchObject({ text: "Partial" }));
    const saved: UIMessage = {
      id: "answer",
      metadata: { complete },
      role: "assistant",
      parts: [{ type: "text", text: "Partial reply completed" }],
    };
    const question = result.current.messages.at(-2)!;
    const prior = { ...intro, id: "prior", metadata: { replyTo: question.id, complete: true } };
    // A snapshot can include the first answer before the retry is saved, or
    // both attempts in either order. The exact completed response wins.
    const transcript = [intro, question, ...(complete !== undefined ? [saved] : []), ...(previous ? [prior] : [])];
    const merge = vi.fn((messages: UIMessage[]) => {
      const byId = new Map(messages.map((message) => [message.id, message]));
      for (const message of transcript) byId.set(message.id, message);
      return [...byId.values()];
    });
    act(() => delayedUpdate(merge, { savedTranscript: transcript }));
    expect(merge).not.toHaveBeenCalled();
    await act(async () => {
      disconnect();
      await sent;
    });
    expect(result.current.status).toBe(complete || previous ? "ready" : "error");
    expect(merge).toHaveBeenCalledOnce();
    if (complete || previous) expect(result.current.messages).toEqual([intro, question, complete ? saved : prior]);
    else if (complete === false) expect(result.current.messages.at(-1)).toEqual(saved);
    else expect(result.current.messages.at(-1)?.parts[0]).toMatchObject({ text: "Partial" });
  },
);

it.each([true, false])("only clears a failed send if the saved reply belongs to it (matches: %s)", async (matches) => {
  const request = vi.fn(async (_url: unknown, _options: RequestInit) => new Response("offline", { status: 503 }));
  vi.stubGlobal("fetch", request);
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  expect(result.current.status).toBe("error");
  const question = result.current.messages.at(-1)!;
  const answer = { ...intro, id: "saved", metadata: { complete: true, replyTo: matches ? question.id : "other-tab" } };
  const saved = [intro, question, answer];
  // The raw snapshot alone cannot resolve a failed send if the merge
  // excluded the answer. Wait until the answer is actually in history.
  act(() => result.current.setMessages([intro, question], { savedTranscript: saved }));
  expect(result.current.status).toBe("error");
  expect(result.current.messages).toEqual([intro, question]);
  act(() => result.current.setMessages(saved, { savedTranscript: saved }));
  if (matches) {
    expect(result.current.status).toBe("ready");
    expect(result.current.messages).toEqual(saved);
    expect(request).toHaveBeenCalledOnce();
  } else {
    expect(result.current.status).toBe("error");
    await act(async () => {
      result.current.clearError?.();
      await result.current.regenerate?.();
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(request.mock.calls[1]![1].body)).message).toEqual(question);
    expect(result.current.messages).toEqual([intro, answer, question]);
  }
});

it("clears a failed turn withdrawn by a stopped retry without restoring its stale partial reply", async () => {
  const request = vi.fn(async () => new Response("offline", { status: 503 }));
  vi.stubGlobal("fetch", request);
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  const question = result.current.messages.at(-1)!;
  const partial: UIMessage = { ...intro, id: "partial", metadata: { replyTo: question.id, complete: false } };
  act(() => result.current.setMessages([intro, question, partial]));
  expect(result.current.status).toBe("error");

  const voice: UIMessage = {
    id: "voice",
    role: "user",
    metadata: { channel: "voice" },
    parts: [{ type: "text", text: "Next topic" }],
  };
  const saved: UIMessage[] = [intro, { ...partial, parts: [{ type: "text", text: "Hello there" }] }, voice];
  // The voice merge discarded the orphaned partial, but it remains in the raw snapshot.
  act(() => result.current.setMessages([intro, voice], { savedTranscript: saved }));
  expect(result.current.messages).toEqual([intro, voice]);
  expect(result.current.status).toBe("ready");
  expect(request).toHaveBeenCalledOnce();
});

it.each(["partial", "sent", "complete"])(
  "reconciles an unsaved %s reply when a later snapshot withdraws its question",
  async (status) => {
    const request = vi.fn(async () => new Response("offline", { status: 503 }));
    vi.stubGlobal("fetch", request);
    const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.sendMessage).toBeDefined());
    await act(async () => {
      await result.current.sendMessage!({ text: "question" });
    });
    const question = result.current.messages.at(-1)!;
    // A disconnected stream has no final replyTo metadata.
    const reply: UIMessage = {
      ...intro,
      id: "local-only",
      ...(status === "complete" ? { metadata: { replyTo: question.id, complete: true } } : {}),
      parts:
        status === "sent"
          ? [
              {
                type: "tool-contact_lucien",
                toolCallId: "c",
                input: {},
                state: "output-available",
                output: { status },
              },
            ]
          : intro.parts,
    };
    act(() => result.current.setMessages([intro, question, reply]));
    const voice: UIMessage = {
      id: "voice",
      role: "user",
      metadata: { channel: "voice" },
      parts: [{ type: "text", text: "Next topic" }],
    };
    if (status === "complete") act(() => result.current.clearError?.());
    const first = [intro, question, voice];
    const merge = (snapshot: UIMessage[]) => (current: UIMessage[]) => [
      ...snapshot,
      ...current.filter(({ id }) => id === reply.id),
    ];
    act(() => result.current.setMessages(merge(first), { savedTranscript: first }));
    expect(result.current.status).toBe(status === "partial" ? "error" : "ready");
    expect(result.current.messages.map((m) => m.id)).toEqual(
      status === "partial" ? [intro.id, voice.id, question.id, reply.id] : [intro.id, question.id, voice.id, reply.id],
    );

    const second = [intro, voice];
    // Neither snapshot stores the reply. Its new neighbor is a voice turn.
    act(() => result.current.setMessages(merge(second), { savedTranscript: second }));
    expect(result.current.messages.map((m) => m.id)).toEqual(
      status === "partial" ? [intro.id, voice.id] : [intro.id, voice.id, question.id, reply.id],
    );
    if (status !== "partial") {
      expect(result.current.messages.at(-2)).toEqual(question);
      expect(result.current.messages.at(-1)?.parts).toEqual(reply.parts);
    }
    expect(result.current.status).toBe("ready");
    expect(request).toHaveBeenCalledOnce();
  },
);

it("drops a disconnected partial after another send moves it away from the failed tail", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("offline", { status: 503 })),
  );
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  const question = result.current.messages.at(-1)!;
  const partial: UIMessage = { ...intro, id: "partial", parts: [{ type: "text", text: "Unfinished" }] };
  act(() => result.current.setMessages([intro, question, partial]));
  const voice: UIMessage = {
    id: "voice",
    role: "user",
    metadata: { channel: "voice" },
    parts: [{ type: "text", text: "Next topic" }],
  };
  const first = [intro, question, voice];
  act(() => result.current.setMessages([...first, partial], { savedTranscript: first }));
  expect(result.current.status).toBe("error");
  await act(async () => {
    result.current.clearError?.();
    await result.current.sendMessage!({ text: "another question" });
  });
  const next = result.current.messages.at(-1)!;
  expect(next.id).not.toBe(question.id);
  const second = [intro, voice];
  act(() =>
    result.current.setMessages(
      (current) => [...second, ...current.filter((m) => m.id === partial.id || m.id === next.id)],
      { savedTranscript: second },
    ),
  );
  expect(result.current.messages).toEqual([...second, next]);
  expect(result.current.status).toBe("error");
});

it("retries a server-only partial answer without orphaning it or dropping another tab's reply", async () => {
  const request = vi.fn(async (_url: unknown, _options: RequestInit) => new Response("offline", { status: 503 }));
  vi.stubGlobal("fetch", request);
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  expect(result.current.status).toBe("error");
  const question = result.current.messages.at(-1)!;
  const partial: UIMessage = { ...intro, id: "partial", metadata: { replyTo: question.id, complete: false } };
  const earlier = { ...partial, id: "previous-attempt" };
  const other = { ...intro, id: "other", metadata: { replyTo: "other-tab", complete: true } };
  const saved = [intro, question, earlier, partial, other];
  act(() => result.current.setMessages(saved, { savedTranscript: saved }));
  expect(result.current.status).toBe("error");
  expect(result.current.messages).toEqual([intro, other, question, partial]);
  await act(async () => {
    result.current.clearError?.();
    await result.current.regenerate?.();
  });
  expect(JSON.parse(String(request.mock.calls[1]![1].body)).message).toEqual(question);
  expect(result.current.messages).toEqual([intro, other, question]);
});

it("removes superseded answers when a voice snapshot arrives during a successful retry", async () => {
  let finish = () => {};
  const request = vi.fn(async () => new Response("offline", { status: 503 }));
  vi.stubGlobal("fetch", request);
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  const question = result.current.messages.at(-1)!;
  const previous = { ...intro, id: "partial", metadata: { replyTo: question.id, complete: false } };
  const other = { ...intro, id: "another", metadata: { replyTo: "another-tab", complete: false } };
  const saved = [intro, question, previous, other];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (part: object) =>
        controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(part) + "\n\n"));
      send({ type: "start", messageId: "retry" });
      send({ type: "text-start", id: "t" });
      send({ type: "text-delta", id: "t", delta: "Done" });
      finish = () => {
        send({ type: "text-end", id: "t" });
        send({ type: "finish", finishReason: "stop", messageMetadata: { replyTo: question.id, complete: true } });
        controller.close();
      };
    },
  });
  request.mockResolvedValueOnce(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
  let retry: Promise<void> | undefined;
  act(() => {
    result.current.clearError?.();
    retry = result.current.regenerate?.();
  });
  await waitFor(() => expect(result.current.messages.at(-1)?.id).toBe("retry"));
  const merge = (current: UIMessage[]) => [...saved, ...current.filter(({ id }) => id === "retry")];
  act(() => result.current.setMessages(merge, { savedTranscript: saved }));
  await act(async () => {
    finish();
    await retry;
  });
  expect(result.current.status).toBe("ready");
  expect(result.current.messages.map(({ id }) => id)).toEqual([intro.id, question.id, other.id, "retry"]);
  act(() => result.current.setMessages(merge, { savedTranscript: saved }));
  expect(result.current.messages.map(({ id }) => id)).toEqual([intro.id, question.id, other.id, "retry"]);
});

it.each(["sent", "failed"])("keeps a saved contact result with unchanged reply text (%s)", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("offline", { status: 503 })),
  );
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  const question = result.current.messages.at(-1)!;
  const pending: UIMessage = {
    ...intro,
    id: "reply",
    parts: [...intro.parts, { type: "tool-contact_lucien", toolCallId: "c1", input: {}, state: "input-available" }],
  };
  const saved: UIMessage = {
    ...pending,
    metadata: { replyTo: question.id, complete: false },
    parts: [
      ...intro.parts,
      { type: "tool-contact_lucien", toolCallId: "c1", input: {}, state: "output-available", output: { status } },
    ],
  };
  act(() => result.current.setMessages([intro, question, pending]));
  const transcript = [intro, question, saved];
  act(() => result.current.setMessages(transcript, { savedTranscript: transcript }));
  expect(result.current.messages.at(-1)?.parts).toEqual(saved.parts);
  expect(result.current.status).toBe(status === "sent" ? "ready" : "error");
});

it.each([true, false])("scopes earlier delivery confirmations to the retried question (same: %s)", async (same) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("offline", { status: 503 })),
  );
  const { result } = renderHook(() => useChatEngine("voice", [intro], vi.fn()));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.sendMessage).toBeDefined());
  await act(async () => {
    await result.current.sendMessage!({ text: "question" });
  });
  const question = result.current.messages.at(-1)!;
  const delivery: UIMessage = {
    id: "first",
    role: "assistant",
    metadata: { replyTo: same ? question.id : "other", complete: false },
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
  const retry = { ...intro, id: "retry", metadata: { replyTo: question.id, complete: false } };
  act(() => result.current.setMessages([intro, question, retry]));
  const transcript = [intro, question, delivery, retry];
  act(() => result.current.setMessages(transcript, { savedTranscript: transcript }));
  expect(result.current.status).toBe(same ? "ready" : "error");
  expect(result.current.messages).toEqual(same ? [intro, question, delivery] : [intro, delivery, question, retry]);
  act(() => result.current.setMessages(transcript, { savedTranscript: transcript }));
  expect(result.current.messages).toEqual(same ? [intro, question, delivery] : [intro, delivery, question, retry]);
});
