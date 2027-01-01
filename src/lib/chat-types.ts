import type { UIMessage } from "ai";

import { z } from "zod/mini";

export type { ChatConversationState } from "./chat-request";

export const MAX_MESSAGE_CHARS = 8000;
export const MAX_MESSAGE_PARTS = 20;
export const MAX_HISTORY_MESSAGES = 20;

export const UIMessagePartSchema = z.catchall(z.object({ type: z.string() }), z.any());

const StoredUIMessageShapeSchema = z.object({
  id: z.string().check(z.minLength(1)),
  parts: z.array(UIMessagePartSchema),
  role: z.enum(["assistant", "system", "user"]),
});

export const StoredUIMessageSchema = z.custom<UIMessage>(
  (value) => StoredUIMessageShapeSchema.safeParse(value).success,
);

export const StoredUIMessagesSchema = z.array(StoredUIMessageSchema);

export function parseSerializedMessages(serializedMessages: string[]): UIMessage[] {
  return StoredUIMessagesSchema.parse(serializedMessages.map((message) => JSON.parse(message)));
}

export function getTextFromMessage(message: UIMessage | undefined): string {
  if (!message) return "";

  return message.parts.reduce<string>((text, part) => {
    if (part.type !== "text") return text;
    if (typeof part.text !== "string") return text;
    return `${text} ${part.text}`.trim();
  }, "");
}

/**
 * True when a message has anything worth persisting or showing: non-empty text,
 * or a tool part (any state, since a pending/in-flight tool call is still content).
 */
export function hasRenderableMessageContent(message: UIMessage): boolean {
  return getTextFromMessage(message).length > 0 || message.parts.some((part) => part.type.startsWith("tool-"));
}
