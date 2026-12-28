import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { ChatComposerHandle } from "./chat-composer-block";

import { ChatComposerBlock } from "./chat-composer-block";

afterEach(cleanup);

it("clears sends immediately and restores failures ahead of a newer draft", () => {
  const ref = createRef<ChatComposerHandle>();
  const onSend = vi.fn(() => Promise.resolve());
  const view = render(
    <ChatComposerBlock isStreaming={false} onResumeRequest={vi.fn()} onSend={onSend} onStop={vi.fn()} ref={ref} />,
  );
  const field = view.getByRole("textbox");
  if (!(field instanceof HTMLTextAreaElement)) throw new Error("Missing textarea");
  const form = field.closest("form");
  if (!form) throw new Error("Missing composer form");
  fireEvent.change(field, { target: { value: "  " } });
  fireEvent.submit(form);
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: "Hello" } });
  fireEvent.submit(form);
  expect(onSend).toHaveBeenCalledWith("Hello");
  expect(field.value).toBe("");
  fireEvent.change(field, { target: { value: "Next" } });
  act(() => ref.current?.restore("Hello"));
  expect(field.value).toBe("Hello\nNext");
});

it("never clears manual edits when a late delivery is confirmed", () => {
  const ref = createRef<ChatComposerHandle>();
  const view = render(
    <ChatComposerBlock isStreaming={false} onResumeRequest={vi.fn()} onSend={vi.fn()} onStop={vi.fn()} ref={ref} />,
  );
  act(() => ref.current?.restore("Original", "q1"));
  fireEvent.change(view.getByRole("textbox"), { target: { value: "Edited draft" } });
  act(() => ref.current?.confirmDelivery("q1"));
  expect(view.getByDisplayValue("Edited draft")).toBeTruthy();
});
