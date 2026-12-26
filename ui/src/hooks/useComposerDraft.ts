import { useEffect, useRef, useState } from 'react';
import { createSendLock, type SendLock } from '../lib/composer-drafts';

export interface UseComposerDraftOptions {
  chatId?: string;
  initialDraft?: string;
  sendLock?: SendLock;
  onDraftChange?: (chatId: string, text: string) => void;
}

export function useComposerDraft({
  chatId,
  initialDraft = '',
  sendLock,
  onDraftChange,
}: UseComposerDraftOptions) {
  const [inputText, setInputTextState] = useState(initialDraft);
  const [sending, setSending] = useState(false);
  const [localLock] = useState(createSendLock);
  const lock = sendLock ?? localLock;
  const textRef = useRef(initialDraft);
  const sendMutationId = useRef(crypto.randomUUID());
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const mountedRef = useRef(true);
  const onDraftChangeRef = useRef(onDraftChange);

  useEffect(() => {
    onDraftChangeRef.current = onDraftChange;
  }, [onDraftChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (chatId) onDraftChangeRef.current?.(chatId, textRef.current);
    };
  }, [chatId]);

  const setInputText = (next: string) => {
    textRef.current = next;
    setInputTextState(next);
    sendMutationId.current = crypto.randomUUID();
    if (chatId) onDraftChangeRef.current?.(chatId, next);
  };

  const lockKey = chatId ?? '__default__';

  const runSend = async (
    send: (text: string, clientMutationId: string) => Promise<void>,
    onSuccess: () => void,
    onError: () => void,
  ): Promise<boolean> => {
    const trimmed = textRef.current.trim();
    if (!trimmed || !lock.tryAcquire(lockKey)) return false;
    setSending(true);
    try {
      await send(trimmed, sendMutationId.current);
      sendMutationId.current = crypto.randomUUID();
      if (mountedRef.current) {
        textRef.current = '';
        setInputTextState('');
        if (chatId) onDraftChangeRef.current?.(chatId, '');
        onSuccess();
      }
      return true;
    } catch {
      if (mountedRef.current) onError();
      return false;
    } finally {
      lock.release(lockKey);
      if (mountedRef.current) setSending(false);
    }
  };

  return {
    inputText,
    setInputText,
    sending,
    composerInputRef,
    runSend,
    isSendLocked: () => lock.isLocked(lockKey),
  };
}
