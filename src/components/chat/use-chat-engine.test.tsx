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
  act(() => delayedUpdate(merge));
  expect(merge).toHaveBeenCalledWith(result.current.messages, "error");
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
