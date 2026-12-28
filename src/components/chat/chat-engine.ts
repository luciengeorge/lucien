import type { UIMessage } from "ai";

import { Chat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";

import { createRateLimitAwareFetch } from "./chat.utils";

export function createChat(id: string, messages: UIMessage[], onRateLimit: () => void) {
  return new Chat<UIMessage>({
    id,
    messages,
    transport: new DefaultChatTransport({
      api: "/api/chat",
      fetch: createRateLimitAwareFetch(fetch, onRateLimit),
      prepareSendMessagesRequest: ({ id, messages }) => ({
        body: { id, message: messages[messages.length - 1] },
      }),
    }),
  });
}
