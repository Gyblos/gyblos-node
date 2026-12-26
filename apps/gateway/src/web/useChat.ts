import { useEffect, useRef, useState } from 'react';

import { PATHS, PROVIDERS } from '../constants';
import type { Counts } from '../usage';
import { useClient } from './common';
import { UI } from './constants';
import { errorText, type Catalog } from './data';
import { chatControls, readChat } from './view';

interface Message {
  role: 'assistant' | 'user';
  content: string;
}
export type Model = Catalog['data'][number];
export interface Exchange {
  messages: Message[];
  usage: string;
  error: string;
}
const empty: Exchange = { messages: [], usage: '', error: '' };
function promptStream(
  send: ReturnType<typeof useClient>['send'],
  messages: Message[],
  model: Model,
  signal: AbortSignal,
) {
  return send(
    PATHS.play,
    {
      messages,
      model: model.id,
      stream: true,
      max_tokens: UI.responseLimit,
    },
    signal,
  );
}
function summary(counts: Counts | null) {
  return counts
    ? counts.input + ' input · ' + counts.output + ' output tokens'
    : 'Token count unavailable';
}
function exchange(
  messages: Message[],
  response: string,
  error: string,
  usage: string,
): Exchange {
  return {
    messages: response
      ? [...messages, { role: 'assistant', content: response }]
      : messages,
    error,
    usage,
  };
}
export function useChat(model: Model | undefined, refresh: () => void) {
  const { send } = useClient();
  const [state, set] = useState<Exchange>(empty);
  const [question, write] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, confirm] = useState(false);
  const request = useRef<AbortController>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  function reset() {
    request.current?.abort();
    request.current = undefined;
    set(empty);
    write('');
    setBusy(false);
    confirm(false);
  }
  async function submit() {
    const text = question.trim();
    if (!text || busy || !model) return;
    if (model.owned_by !== PROVIDERS.GYBLOS && !review) {
      confirm(true);
      return;
    }
    confirm(false);
    const session = new AbortController();
    request.current = session;
    const messages: Message[] = [
      ...state.messages,
      { role: 'user', content: text },
    ];
    let response = '';
    const update = (error = '', usage = '') => {
      if (request.current !== session) return;
      set(exchange(messages, response, error, usage));
    };
    setBusy(true);
    write('');
    update();
    try {
      const stream = await promptStream(send, messages, model, session.signal);
      const counts = await readChat(stream, (delta) => {
        response += delta;
        update();
      });
      update(response ? '' : 'The model returned no text.', summary(counts));
    } catch (problem) {
      if (session.signal.aborted)
        update('Stopped. This response may be incomplete.');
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
    ...chatControls({
      available: !!model,
      busy,
      draft: question,
      error: state.error,
      messageCount: state.messages.length,
    }),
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
