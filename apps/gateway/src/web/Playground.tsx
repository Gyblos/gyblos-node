import {
  AiChat02Icon,
  ArrowUp02Icon,
  PlusSignIcon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';

import { FUNDING, PATHS, PROVIDERS } from '../constants';
import { CodeExample } from './CodeExample';
import { Copy, Icon, Loading, Modal, Notice, useClient } from './common';
import { BRAND_NAMES, UI } from './constants';
import { errorText, type Catalog } from './data';
import { readChat } from './view';
import type { Props } from './Workspace';

interface Message {
  role: 'assistant' | 'user';
  content: string;
}
type Model = Catalog['data'][number];
interface Exchange {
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
function useChat(model: Model | undefined, refresh: () => void) {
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
      update(
        response ? '' : 'The model returned no text.',
        counts
          ? counts.input + ' input · ' + counts.output + ' output tokens'
          : 'Token count unavailable',
      );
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
function Transcript({
  state,
  model,
  busy,
}: {
  state: Exchange;
  model: Model;
  busy: boolean;
}) {
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = pane.current.scrollHeight;
  }, [state, busy]);
  if (!state.messages.length)
    return (
      <div className="empty chat-empty">
        <img src="/vortex.png" alt="" />
        <h2>Try {model.id}</h2>
        <p>
          Messages go to the selected provider. This chat stays in memory until
          you leave the page.
        </p>
      </div>
    );
  return (
    <div className="transcript" ref={pane} aria-label="Conversation">
      {state.messages.map((message, index) => (
        <article key={index}>
          <div className="speaker">
            <strong>{message.role === 'user' ? 'You' : model.id}</strong>
            {message.role === 'assistant' && (
              <Copy compact label="Copy response" text={message.content} />
            )}
          </div>
          <div className="message">{message.content}</div>
        </article>
      ))}
      {busy && state.messages.at(-1)?.role === 'user' && (
        <Loading label="Waiting for the first token" />
      )}
      {state.usage && <span className="usage-note">{state.usage}</span>}
    </div>
  );
}
type ChatState = ReturnType<typeof useChat>;
function Composer({ allow, chat }: { allow: boolean; chat: ChatState }) {
  return (
    <div className="composer-wrap">
      <Notice text={chat.state.error} />
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          void chat.submit();
        }}
      >
        <textarea
          rows={2}
          disabled={!allow}
          maxLength={UI.chatText}
          value={chat.question}
          onChange={(event) => chat.write(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void chat.submit();
            }
          }}
          aria-label="Your message"
          placeholder="Type a message…"
        />
        {chat.busy ? (
          <button
            key="stop"
            className="primary"
            type="button"
            onClick={chat.stop}
            aria-label="Stop response"
          >
            <Icon icon={StopIcon} />
          </button>
        ) : (
          <button
            key="send"
            type="submit"
            className="primary"
            aria-label="Send message"
            disabled={!allow || !chat.question.trim()}
          >
            <Icon icon={ArrowUp02Icon} />
          </button>
        )}
      </form>
      <small>Enter to send · Shift + Enter for a new line</small>
    </div>
  );
}
function Review({ model, chat }: { model?: Model; chat: ChatState }) {
  return (
    <>
      {chat.review && model && (
        <Modal
          title={'Send to ' + BRAND_NAMES[model.owned_by] + '?'}
          dismiss={() => chat.confirm(false)}
        >
          <p>
            The full conversation will be sent to <strong>{model.id}</strong>{' '}
            using your connected provider key. Your provider may charge you for
            this request.
          </p>
          <div className="actions">
            <button className="secondary" onClick={() => chat.confirm(false)}>
              Cancel
            </button>
            <button className="primary" onClick={() => void chat.submit()}>
              Send request
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
function Choose({
  model,
  list,
  chat,
  selectModel,
}: {
  model?: Model;
  list?: Model[];
  chat: ChatState;
  selectModel: (id: string) => void;
}) {
  const external = model && model.owned_by !== PROVIDERS.GYBLOS;
  const hint = !model
    ? 'Choose a model'
    : external
      ? 'Billed by ' + BRAND_NAMES[model.owned_by]
      : model.funding === FUNDING.WELCOME
        ? 'Uses your welcome credit'
        : 'Free model';
  return (
    <div className="model-bar">
      <select
        aria-label="Model"
        value={model?.id ?? ''}
        disabled={!list?.length || chat.busy}
        onChange={(event) => selectModel(event.target.value)}
      >
        {!model && (
          <option value="" disabled>
            {!list ? 'Loading models…' : 'Choose a model'}
          </option>
        )}
        {list?.map((row) => (
          <option key={row.id} value={row.id}>
            {row.id}
          </option>
        ))}
      </select>
      <span className={'pill ' + (external ? 'bill' : '')}>{hint}</span>
      <a className="text" href="#providers">
        Providers
      </a>
    </div>
  );
}
export function Playground({ models, refresh, account }: Props) {
  const [choice, select] = useState<string>();
  const list = models?.data;
  const model =
    choice === undefined
      ? (list?.find((row) => row.owned_by === PROVIDERS.GYBLOS) ?? list?.[0])
      : list?.find((row) => row.id === choice);
  useEffect(() => {
    if (choice === undefined && model) select(model.id);
  }, [choice, model]);
  const chat = useChat(model, refresh);
  const allow = !!model && !chat.busy;
  function selectModel(id: string) {
    chat.reset();
    select(id);
  }
  return (
    <>
      <div className="title-row">
        <div>
          <h1>Playground</h1>
          <p>Test a model here without creating an API key.</p>
        </div>
        <div className="chat-actions">
          {model && <CodeExample model={model} origin={account.apiOrigin} />}
          <button className="secondary" onClick={chat.reset}>
            <Icon icon={PlusSignIcon} />
            New chat
          </button>
        </div>
      </div>
      <section className="panel playground">
        <Choose
          model={model}
          list={list}
          chat={chat}
          selectModel={selectModel}
        />
        {model ? (
          <Transcript model={model} state={chat.state} busy={chat.busy} />
        ) : (
          <div className="empty chat-empty">
            <Icon icon={AiChat02Icon} size={UI.large} />
            <p>
              {!list
                ? 'Checking available models…'
                : 'Choose an available model or connect a provider.'}
            </p>
            <button type="button" className="secondary" onClick={refresh}>
              Refresh models
            </button>
          </div>
        )}
        <Composer allow={allow} chat={chat} />
      </section>
      <Review model={model} chat={chat} />
    </>
  );
}
