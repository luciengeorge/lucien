import { useImperativeHandle, useRef, useState } from "react";

import { ChatComposer } from "./chat-composer";

export type ChatComposerHandle = {
  /** Back to the voice button, once a call it opened has closed. */
  focusVoice: () => void;
  /** Puts text back in the composer (ahead of any draft), focused with the caret at the end. */
  restore: (text: string, questionId?: string) => void;
  /** Undo an automatic restoration only while the visitor hasn't edited it. */
  confirmDelivery: (questionId: string) => void;
};

export function ChatComposerBlock({
  isStreaming,
  onResumeRequest,
  onSend,
  onStop,
  onVoice,
  onVoiceIntent,
  ref,
  voiceDisabled,
  voiceResting,
}: {
  isStreaming: boolean;
  onResumeRequest: () => void;
  onSend: (message: string) => Promise<void>;
  onStop: () => void;
  onVoice?: () => void;
  onVoiceIntent?: () => void;
  ref?: React.Ref<ChatComposerHandle>;
  voiceDisabled?: boolean;
  voiceResting?: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const voiceButtonRef = useRef<HTMLButtonElement>(null);
  // Keep the one-field draft local so opening the chat doesn't load the form engine.
  const [{ text: message }, setDraft] = useState<{ text: string; restored?: { id: string; previous: string } }>({
    text: "",
  });

  useImperativeHandle(
    ref,
    () => ({
      focusVoice() {
        voiceButtonRef.current?.focus();
      },
      confirmDelivery(questionId) {
        setDraft((draft) => (draft.restored?.id === questionId ? { text: draft.restored.previous } : draft));
      },
      restore(text, questionId) {
        // A draft typed while the reply ran is kept after the restored question, never overwritten.
        setDraft((current) => {
          const draft = current.text.trim();
          return {
            text: draft ? `${text}\n${draft}` : text,
            restored: questionId ? { id: questionId, previous: current.text } : undefined,
          };
        });
        // After the value has rendered, so the caret lands at the end of the restored text.
        requestAnimationFrame(() => {
          const textarea = textareaRef.current;
          if (!textarea) return;
          textarea.focus();
          textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        });
      },
    }),
    [],
  );

  const onSubmit: React.SubmitEventHandler<HTMLFormElement> = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (isStreaming || !message.trim()) return;
    // The response streams asynchronously. New keystrokes belong to the next draft.
    setDraft({ text: "" });
    void onSend(message);
  };

  return (
    <ChatComposer
      isStreaming={isStreaming}
      message={message}
      onChange={(text) => setDraft({ text })}
      onResumeRequest={onResumeRequest}
      onStop={onStop}
      onSubmit={onSubmit}
      onVoice={onVoice}
      onVoiceIntent={onVoiceIntent}
      textareaRef={textareaRef}
      voiceButtonRef={voiceButtonRef}
      voiceDisabled={voiceDisabled}
      voiceResting={voiceResting}
    />
  );
}
