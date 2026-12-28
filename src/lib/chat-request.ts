import type { UIMessage } from "ai";

import { z } from "zod";

import type { Id } from "../../convex/_generated/dataModel";

import { MAX_MESSAGE_CHARS, MAX_MESSAGE_PARTS } from "./chat-types";

export const ChatConversationStateSchema = z.object({
  conversation: z
    .object({
      createdAt: z.number(),
      id: z.string(),
      sessionId: z.string().optional(),
      title: z.string().optional(),
      updatedAt: z.number(),
    })
    .nullable(),
  serializedMessages: z.array(z.string()),
  /** Voice calls are paused (ElevenLabs refused our account), so the page greys out the voice button. */
  voiceResting: z.boolean().optional(),
});

export type ChatConversationState = z.infer<typeof ChatConversationStateSchema>;

const BasicUIMessageSchema = z
  .object({
    id: z.string().min(1),
    parts: z.array(z.record(z.string(), z.unknown())).max(MAX_MESSAGE_PARTS),
    role: z.literal("user"),
  })
  .superRefine((value, ctx) => {
    const totalChars = value.parts.reduce((sum, part) => {
      const text = part.text;
      return typeof text === "string" ? sum + text.length : sum;
    }, 0);
    if (totalChars > MAX_MESSAGE_CHARS) {
      ctx.addIssue({
        code: "custom",
        message: `combined message text exceeds ${MAX_MESSAGE_CHARS} characters`,
      });
    }
  });

export const ConversationIdSchema = z.custom<Id<"conversations">>(
  (value) => typeof value === "string" && value.length > 0,
);

export const ChatRequestSchema = z.object({
  id: ConversationIdSchema,
  message: z.custom<UIMessage>((value) => BasicUIMessageSchema.safeParse(value).success),
});
