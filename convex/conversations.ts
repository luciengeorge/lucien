import { v } from "convex/values";
import { z } from "zod";

import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

import { MAX_HISTORY_MESSAGES } from "../src/lib/chat-types";
import { mutation, query } from "./_generated/server";

const SerializableValueSchema: z.ZodTypeAny = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(SerializableValueSchema),
    z.record(z.string(), SerializableValueSchema),
  ]),
);
const MessagePartShapeSchema = z
  .object({
    type: z.string(),
  })
  .catchall(SerializableValueSchema);
type MessagePart = z.infer<typeof MessagePartShapeSchema>;
const PersistedMessageSchema = z.object({
  createdAt: z.number().optional(),
  id: z.string().optional(),
  metadata: z.record(z.string(), SerializableValueSchema).nullable().optional(),
  modelId: z.string().optional(),
  parts: z.array(MessagePartShapeSchema).optional(),
  provider: z.string().optional(),
  role: z.enum(["assistant", "system", "user"]),
});
const ConversationIdSchema = z.custom<Id<"conversations">>((value) => typeof value === "string" && value.length > 0);

export type PersistedMessage = z.infer<typeof PersistedMessageSchema>;

function serializeJson(value: unknown) {
  return JSON.stringify(value ?? null);
}

function deserializeJson(value?: string): unknown {
  if (!value) return undefined;

  return JSON.parse(value);
}

function getPartText(part: Record<string, unknown>) {
  if (!("text" in part)) return undefined;
  return typeof part.text === "string" ? part.text : undefined;
}

function getPartToolCallId(part: Record<string, unknown>) {
  if (!("toolCallId" in part)) return undefined;
  return typeof part.toolCallId === "string" ? part.toolCallId : undefined;
}

function getPartToolName(part: Record<string, unknown>) {
  if (!("toolName" in part)) return undefined;
  return typeof part.toolName === "string" ? part.toolName : undefined;
}

function getPartState(part: Record<string, unknown>) {
  if (!("state" in part)) return undefined;
  return typeof part.state === "string" ? part.state : undefined;
}

function isLegacyIntroBootstrapMessage(role: string, parts: MessagePart[] | undefined) {
  if (role !== "user") return false;
  const firstText = parts?.find((part) => part.type === "text");
  const text = firstText ? getPartText(firstText) : undefined;
  return typeof text === "string" && text.startsWith("Introduce yourself first as Poof");
}

export function deriveConversationTitle(messages: PersistedMessage[]) {
  const firstUserText = messages
    .filter((message) => message.role === "user")
    .map((message) => message.parts?.find((part) => part.type === "text"))
    .map((part) => (part ? getPartText(part) : undefined))
    .find((text) => typeof text === "string" && !text.startsWith("Introduce yourself first as Poof"));

  if (typeof firstUserText !== "string") {
    return undefined;
  }

  return firstUserText.slice(0, 120);
}

function deriveConversationTitleFromMessage(message: PersistedMessage) {
  return deriveConversationTitle([message]);
}

/** Inserts the message, or replaces it and its parts when one with the same id is already stored. */
export async function storeMessage(ctx: MutationCtx, conversation: Doc<"conversations">, message: PersistedMessage) {
  const uiMessageId = message.id ?? crypto.randomUUID();
  const existingMessage = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_ui_message_id", (q) =>
      q.eq("conversationId", conversation._id).eq("uiMessageId", uiMessageId),
    )
    .unique();

  const fields = {
    createdAt: message.createdAt ?? Date.now(),
    metadataJson: message.metadata ? serializeJson(message.metadata) : undefined,
    modelId: message.modelId,
    provider: message.provider,
    role: message.role,
  };

  let messageId: Id<"messages">;
  if (existingMessage) {
    messageId = existingMessage._id;
    await ctx.db.patch(messageId, fields);

    const existingParts = await ctx.db
      .query("messageParts")
      .withIndex("by_message_id", (q) => q.eq("messageId", messageId))
      .collect();
    for (const part of existingParts) {
      await ctx.db.delete(part._id);
    }
  } else {
    messageId = await ctx.db.insert("messages", { ...fields, conversationId: conversation._id, uiMessageId });
  }

  for (const [order, part] of (message.parts ?? []).entries()) {
    const parsedPart = MessagePartShapeSchema.parse(part);
    const textValue = getPartText(parsedPart);

    await ctx.db.insert("messageParts", {
      conversationId: conversation._id,
      messageId,
      order,
      partJson: serializeJson(parsedPart),
      textPreview: textValue?.slice(0, 160),
      toolCallId: getPartToolCallId(parsedPart),
      toolName: getPartToolName(parsedPart),
      toolState: getPartState(parsedPart),
      type: parsedPart.type,
    });
  }
}

export const createConversation = mutation({
  args: { sessionId: v.string() },
  handler: async (ctx, { sessionId }) => {
    const now = Date.now();

    return await ctx.db.insert("conversations", {
      createdAt: now,
      sessionId,
      updatedAt: now,
    });
  },
});

function hydrateMessage(message: Doc<"messages">, rawParts: Doc<"messageParts">[]) {
  const parsedParts = rawParts
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((part) => MessagePartShapeSchema.safeParse(deserializeJson(part.partJson)).data)
    .filter((part): part is MessagePart => part !== undefined);

  if (isLegacyIntroBootstrapMessage(message.role, parsedParts)) {
    return null;
  }

  return serializeJson({
    id: message.uiMessageId,
    metadata: deserializeJson(message.metadataJson),
    parts: parsedParts,
    role: message.role,
  });
}

// The incoming user message occupies the final slot. Skip legacy bootstrap
// messages before counting, and keep the full transcript query for the UI.
async function generationHistory(ctx: QueryCtx, conversationId: Id<"conversations">) {
  const recent: string[] = [];
  const newest = ctx.db
    .query("messages")
    .withIndex("by_conversation_id", (q) => q.eq("conversationId", conversationId))
    .order("desc");
  for await (const message of newest) {
    const parts = await ctx.db
      .query("messageParts")
      .withIndex("by_message_id", (q) => q.eq("messageId", message._id))
      .collect();
    const serialized = hydrateMessage(message, parts);
    if (serialized !== null) recent.push(serialized);
    if (recent.length >= MAX_HISTORY_MESSAGES - 1) break;
  }
  return recent.reverse();
}

async function fullHistory(ctx: QueryCtx, conversationId: Id<"conversations">) {
  const messages = await ctx.db
    .query("messages")
    .withIndex("by_conversation_id", (q) => q.eq("conversationId", conversationId))
    .collect();

  const allParts = await ctx.db
    .query("messageParts")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .collect();

  const partsByMessageId = new Map<string, typeof allParts>();
  for (const part of allParts) {
    const existing = partsByMessageId.get(part.messageId);
    if (existing) {
      existing.push(part);
    } else {
      partsByMessageId.set(part.messageId, [part]);
    }
  }

  return messages
    .map((message) => hydrateMessage(message, partsByMessageId.get(message._id) ?? []))
    .filter((value): value is string => value !== null);
}

export const getConversationById = query({
  args: { conversationId: v.id("conversations"), sessionId: v.string(), forGeneration: v.optional(v.boolean()) },
  handler: async (ctx, { conversationId, sessionId, forGeneration }) => {
    const conversation = await ctx.db.get(conversationId);
    if (!conversation) return null;
    if (conversation.sessionId !== sessionId) return null;

    const hydratedMessages = forGeneration
      ? await generationHistory(ctx, conversationId)
      : await fullHistory(ctx, conversationId);

    return {
      conversation: {
        createdAt: conversation.createdAt,
        id: conversation._id,
        sessionId: conversation.sessionId,
        title: conversation.title,
        updatedAt: conversation.updatedAt,
      },
      serializedMessages: hydratedMessages,
    };
  },
});

export const upsertConversationMessage = mutation({
  args: {
    conversationId: v.id("conversations"),
    messageJson: v.string(),
    sessionId: v.string(),
  },
  handler: async (ctx, { conversationId, messageJson, sessionId }) => {
    const conversationRecord = await ctx.db.get(ConversationIdSchema.parse(conversationId));
    if (!conversationRecord) {
      throw new Error("Conversation not found");
    }
    if (conversationRecord.sessionId !== sessionId) {
      throw new Error("Conversation access denied");
    }

    const message = PersistedMessageSchema.parse(JSON.parse(messageJson));
    await storeMessage(ctx, conversationRecord, message);

    const nextTitle = conversationRecord.title ?? deriveConversationTitleFromMessage(message);
    await ctx.db.patch(conversationRecord._id, {
      title: nextTitle,
      updatedAt: Date.now(),
    });
  },
});

/** Undo send: a question the visitor stopped before any answer arrived goes back to their composer. */
export const deleteConversationMessage = mutation({
  args: {
    conversationId: v.id("conversations"),
    sessionId: v.string(),
    uiMessageId: v.string(),
  },
  handler: async (ctx, { conversationId, sessionId, uiMessageId }) => {
    const conversationRecord = await ctx.db.get(ConversationIdSchema.parse(conversationId));
    if (!conversationRecord) {
      throw new Error("Conversation not found");
    }
    if (conversationRecord.sessionId !== sessionId) {
      throw new Error("Conversation access denied");
    }

    const message = await ctx.db
      .query("messages")
      .withIndex("by_conversation_and_ui_message_id", (q) =>
        q.eq("conversationId", conversationRecord._id).eq("uiMessageId", uiMessageId),
      )
      .unique();
    if (!message) return null;

    const parts = await ctx.db
      .query("messageParts")
      .withIndex("by_message_id", (q) => q.eq("messageId", message._id))
      .collect();
    for (const part of parts) {
      await ctx.db.delete(part._id);
    }
    await ctx.db.delete(message._id);
    return null;
  },
});
