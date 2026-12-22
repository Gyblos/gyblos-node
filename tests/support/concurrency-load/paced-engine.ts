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

function requestedTokens(body: string | undefined) {
  const request: unknown = JSON.parse(body ?? '{}');
  return isJsonFields(request) && typeof request.max_tokens === 'number'
    ? request.max_tokens
    : 1;
}

export async function startPacedEngine(everyMs: number) {
  const engine = await startFakeOpenAi(
    (response) => {
      const tokens = requestedTokens(engine.seen.at(-1)?.body);
      void (async () => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        for (let index = 0; index < tokens && !response.destroyed; index++) {
          await delay(everyMs);
          response.write(chunk(` w${index}`));
        }
        response.end(finish('length') + usage(PROMPT_TOKENS, tokens) + DONE);
      })();
    },
    listing([LOAD.pacedModel]),
  );
  return engine;
}
