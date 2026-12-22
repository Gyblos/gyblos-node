import { setTimeout as delay } from 'node:timers/promises';

import { isJsonFields } from '@gyblos/core/engine-provider';

import {
  chunk,
  DONE,
  finish,
  listing,
  startFakeOpenAi,
  usage,
} from '../fake-openai';
import { LOAD } from './constants';

const PROMPT_TOKENS = 12;

function asked(body = '{}') {
  const request: unknown = JSON.parse(body);
  const tag = LOAD.tag.exec(body);
  return {
    tokens:
      isJsonFields(request) && typeof request.max_tokens === 'number'
        ? request.max_tokens
        : 1,
    text: tag?.[0] ?? '',
    promptTokens: PROMPT_TOKENS + Number(tag?.[1] ?? 0),
  };
}

export async function startPacedEngine(everyMs: number) {
  const engine = await startFakeOpenAi(
    (response) => {
      const { tokens, text, promptTokens } = asked(engine.seen.at(-1)?.body);
      void (async () => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        for (let index = 0; index < tokens && !response.destroyed; index++) {
          await delay(everyMs);
          response.write(chunk(` ${text}w${index}`));
        }
        response.end(finish('length') + usage(promptTokens, tokens) + DONE);
      })();
    },
    listing([LOAD.pacedModel]),
  );
  return engine;
}
