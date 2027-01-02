import { useContext, useEffect, useRef, useState } from 'react';

import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

import type { Counts } from '../usage';
import { WorkspaceContext } from './common';
import { errorText, type Catalog } from './data';
import { ACTION, useInteractions } from './interactions';
import {
  chatControls,
  observedChat,
  playgroundRequest,
  spendAllowed,
} from './view';

interface Message {
  role: typeof FREE_CHAT_ROLES.ASSISTANT | typeof FREE_CHAT_ROLES.USER;
  content: string;
}
export type Model = Catalog['data'][number];
export interface Exchange {
  messages: Message[];
  usage: string;
  error: string;
}
const empty: Exchange = { messages: [], usage: '', error: '' };
function summary(counts: Counts | null) {
  if (!counts) return 'Token count unavailable';
  const cached =
    counts.cachedInputTokens === undefined
      ? ''
      : ' (' + counts.cachedInputTokens + ' cached)';
  return (
    counts.input + ' input' + cached + ' · ' + counts.output + ' output tokens'
  );
}
function exchange(
  messages: Message[],
  response: string,
  error: string,
  usage: string,
): Exchange {
  return {
    messages: response
      ? [...messages, { role: FREE_CHAT_ROLES.ASSISTANT, content: response }]
      : messages,
    error,
    usage,
  };
}
function controls(
  model: Model | undefined,
  busy: boolean,
  draft: string,
  state: Exchange,
) {
  return chatControls({
    available: !!model,
    busy,
    draft,
    error: state.error,
    messageCount: state.messages.length,
  });
}
function nextMessages(previous: Message[], text: string): Message[] {
  return [...previous, { role: FREE_CHAT_ROLES.USER, content: text }];
}
export function useChat(model: Model | undefined, refresh: () => void) {
  const activity = useInteractions();
  const workspace = useContext(WorkspaceContext);
  const [state, set] = useState<Exchange>(empty);
  const [question, write] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, confirm] = useState<Model>();
  const request = useRef<AbortController>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  function reset() {
    request.current?.abort();
    request.current = undefined;
    set(empty);
    write('');
    setBusy(false);
    confirm(undefined);
  }
  async function submit(approved?: Model) {
    const text = question.trim();
    if (!text || busy || request.current || !model) return;
    if (!spendAllowed(model, approved)) {
      confirm(model);
      return;
    }
    confirm(undefined);
    activity?.action(ACTION.PLAY);
    const session = new AbortController();
    const { signal } = session;
    request.current = session;
    const messages = nextMessages(state.messages, text);
    let response = '';
    const update = (error = '', usage = '') => {
      if (request.current !== session) return;
      set(exchange(messages, response, error, usage));
    };
    setBusy(true);
    write('');
    update();
    try {
      const counts = await observedChat(
        () => playgroundRequest(workspace, messages, model, signal, approved),
        (delta) => {
          response += delta;
          update();
        },
        signal,
        activity?.timing,
      );
      update(response ? '' : 'The model returned no text.', summary(counts));
    } catch (problem) {
      if (signal.aborted) update('Stopped. This response may be incomplete.');
      else if (response) update(errorText(problem));
      else if (request.current === session) {
        set({ ...state, error: errorText(problem) });
        write(text);
      }
    } finally {
      if (request.current === session) {
        request.current = undefined;
        setBusy(false);
        refresh();
      }
    }
  }
  return {
    ...controls(model, busy, question, state),
    question,
    write,
    busy,
    review,
    confirm,
    state,
    reset,
    submit,
    stop: () => request.current?.abort(),
  };
}
