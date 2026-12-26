import {
  AiChat02Icon,
  ArrowUp02Icon,
  PlusSignIcon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';

import { FUNDING, PROVIDERS } from '../constants';
import { CodeExample } from './CodeExample';
import {
  Confirmation,
  Copy,
  Icon,
  Loading,
  Notice,
  PageHeader,
} from './common';
import { Badge } from './components/ui/badge';
import { Button } from './components/ui/button';
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from './components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './components/ui/empty';
import { Field, FieldGroup, FieldLabel } from './components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupTextarea,
} from './components/ui/input-group';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './components/ui/select';
import { BRAND_NAMES, UI } from './constants';
import { useChat, type Exchange, type Model } from './useChat';
import type { Props } from './Workspace';

function Transcript({
  state,
  model,
  busy,
}: {
  state: Exchange;
  model: string;
  busy: boolean;
}) {
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = pane.current.scrollHeight;
  }, [state, busy]);

  if (!state.messages.length)
    return (
      <Empty className="min-h-52">
        <EmptyHeader className="min-w-0">
          <EmptyMedia>
            <img src="/vortex.png" alt="" className="size-12" />
          </EmptyMedia>
          <EmptyTitle className="max-w-full wrap-anywhere">
            Try {model}
          </EmptyTitle>
          <EmptyDescription>
            Messages go to the selected provider. This chat stays in memory
            until you leave the page.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div
      ref={pane}
      aria-label="Conversation"
      role="log"
      aria-live="off"
      tabIndex={0}
      className="min-h-52 flex-1 overflow-y-auto overscroll-contain px-5 py-2"
    >
      <div className="mx-auto grid max-w-3xl gap-7 py-4">
        {state.messages.map((message, index) => (
          <article key={index} className="min-w-0">
            <div className="mb-1.5 flex min-h-7 items-center gap-2">
              <strong className="min-w-0">
                {message.role === 'user' ? 'You' : model}
              </strong>
              {message.role === 'assistant' && (
                <Copy compact label="Copy response" text={message.content} />
              )}
            </div>
            <div className="text-[15px] leading-7 whitespace-pre-wrap wrap-anywhere">
              {message.content}
            </div>
          </article>
        ))}
        {busy && state.messages.at(-1)?.role === 'user' && (
          <Loading label="Waiting for the first token" />
        )}
        {state.usage && (
          <span className="text-xs text-muted-foreground" role="status">
            {state.usage}
          </span>
        )}
      </div>
    </div>
  );
}
type ChatState = ReturnType<typeof useChat>;
function composerHint(chat: ChatState) {
  if (chat.busy) return 'Generating…';
  return chat.canSend ? 'Enter to send' : 'Model unavailable';
}

function Composer({ chat }: { chat: ChatState }) {
  const allow = chat.canSend;
  return (
    <form
      className="mx-auto flex w-full max-w-3xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (allow) void chat.submit();
      }}
    >
      <Notice text={chat.state.error} />
      <FieldGroup>
        <Field data-disabled={!allow}>
          <FieldLabel htmlFor="prompt" className="sr-only">
            Your message
          </FieldLabel>
          <InputGroup className="bg-card">
            <InputGroupTextarea
              id="prompt"
              rows={2}
              className="max-h-44 min-h-16"
              placeholder="Type a message…"
              readOnly={!allow}
              maxLength={UI.chatText}
              value={chat.question}
              onChange={(event) => chat.write(event.target.value)}
              onKeyDown={(event) => {
                if (
                  allow &&
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  void chat.submit();
                }
              }}
            />
            <InputGroupAddon align="block-end">
              <InputGroupText className="text-xs">
                {composerHint(chat)}
                {allow && (
                  <span className="hidden sm:inline">
                    · Shift + Enter for a new line
                  </span>
                )}
              </InputGroupText>
              {chat.busy ? (
                <InputGroupButton
                  key="stop"
                  size="icon-sm"
                  variant="default"
                  type="button"
                  className="ml-auto"
                  onClick={chat.stop}
                  aria-label="Stop response"
                >
                  <Icon icon={StopIcon} />
                </InputGroupButton>
              ) : (
                <InputGroupButton
                  key="send"
                  size="icon-sm"
                  variant="default"
                  type="submit"
                  className="ml-auto"
                  aria-label="Send message"
                  disabled={!allow || !chat.question.trim()}
                >
                  <Icon icon={ArrowUp02Icon} />
                </InputGroupButton>
              )}
            </InputGroupAddon>
          </InputGroup>
        </Field>
      </FieldGroup>
    </form>
  );
}
function Review({ model, chat }: { model?: Model; chat: ChatState }) {
  if (!chat.review || !model) return null;
  return (
    <Confirmation
      title={'Send to ' + BRAND_NAMES[model.owned_by] + '?'}
      dismiss={() => chat.confirm(false)}
      action="Send request"
      confirm={() => void chat.submit()}
    >
      The full conversation will be sent to <strong>{model.id}</strong> using
      your connected provider key. Your provider may charge you for this
      request.
    </Confirmation>
  );
}
function ModelState({ list }: { list?: Model[] }) {
  if (!list)
    return (
      <Empty>
        <Loading label="Checking available models" />
      </Empty>
    );
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon icon={AiChat02Icon} />
        </EmptyMedia>
        <EmptyTitle>
          {list.length ? 'Choose another model' : 'No models available'}
        </EmptyTitle>
        <EmptyDescription>
          {list.length
            ? 'Your selected model is unavailable. Choosing a different model clears this conversation.'
            : 'Refresh the catalog or connect your own provider to start a chat.'}
        </EmptyDescription>
      </EmptyHeader>
      {!list.length && (
        <EmptyContent>
          <a
            href="#providers"
            className="font-medium text-primary hover:underline"
          >
            View providers
          </a>
        </EmptyContent>
      )}
    </Empty>
  );
}
function Choose({
  model,
  list,
  chat,
  selectModel,
}: {
  model?: Model;
  list: Model[];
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

  const items = list.map((row) => ({ label: row.id, value: row.id }));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <Select
        items={items}
        value={model?.id ?? null}
        disabled={chat.busy}
        onValueChange={(value) => {
          if (value && value !== model?.id) selectModel(value);
        }}
      >
        <SelectTrigger aria-label="Model" className="w-full max-w-full sm:w-80">
          <SelectValue placeholder="Choose a model" />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} align="start">
          <SelectGroup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <span className="whitespace-normal wrap-anywhere">
                  {item.label}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {model && (
        <Badge
          variant={
            external
              ? 'warning'
              : model.funding === FUNDING.WELCOME
                ? 'accent'
                : 'success'
          }
        >
          {hint}
        </Badge>
      )}
      <a
        href="#providers"
        className="ml-auto text-[13px] text-primary hover:underline"
      >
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
  const { canReset } = chat;
  const conversationModel =
    model?.id ?? (chat.state.messages.length ? choice : undefined);
  function selectModel(id: string) {
    chat.reset();
    select(id);
  }

  return (
    <>
      <PageHeader
        title="Playground"
        description="Test a model here without creating an API key."
      >
        {(model || canReset) && (
          <div className="flex flex-wrap items-center gap-2">
            {model && <CodeExample model={model} origin={account.apiOrigin} />}
            {canReset && (
              <Button variant="outline" onClick={chat.reset}>
                <Icon icon={PlusSignIcon} data-icon="inline-start" />
                New chat
              </Button>
            )}
          </div>
        )}
      </PageHeader>
      <Card className="playground min-h-[30rem] flex-1 gap-0">
        {!!list?.length && (
          <CardHeader className="block border-b pb-4">
            <Choose
              model={model}
              list={list}
              chat={chat}
              selectModel={selectModel}
            />
          </CardHeader>
        )}
        <CardContent className="flex min-h-0 flex-1 flex-col overflow-y-auto px-0">
          {conversationModel ? (
            <Transcript
              model={conversationModel}
              state={chat.state}
              busy={chat.busy}
            />
          ) : (
            <ModelState list={list} />
          )}
        </CardContent>
        {chat.showComposer && (
          <CardFooter className="border-0 bg-transparent px-3 sm:px-5">
            <Composer chat={chat} />
          </CardFooter>
        )}
      </Card>
      <Review model={model} chat={chat} />
    </>
  );
}
