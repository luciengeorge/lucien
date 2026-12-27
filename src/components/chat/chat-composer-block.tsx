import { useImperativeHandle, useRef, useState } from "react";

import { ChatComposer } from "./chat-composer";

export type ChatComposerHandle = {
  /** Back to the voice button, once a call it opened has closed. */
  focusVoice: () => void;
  /** Puts text back in the composer (ahead of any draft), focused with the caret at the end. */
  restore: (text: string) => void;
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
  const [message, setMessage] = useState("");

  useImperativeHandle(
    ref,
    () => ({
      focusVoice() {
        voiceButtonRef.current?.focus();
      },
      restore(text) {
        // A draft typed while the reply ran is kept after the restored question, never overwritten.
        setMessage((current) => {
          const draft = current.trim();
          return draft ? `${text}\n${draft}` : text;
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
    setMessage("");
    void onSend(message);
  };

  return (
    <ChatComposer
      isStreaming={isStreaming}
      message={message}
      onChange={setMessage}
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
