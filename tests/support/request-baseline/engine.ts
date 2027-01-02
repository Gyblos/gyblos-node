import { setTimeout as delay } from 'node:timers/promises';

import {
  chunk,
  DONE,
  finish,
  listing,
  startFakeOpenAi,
  usage,
} from '../fake-openai';
import { BASELINE } from './constants';
import type { EngineMarks } from './report';

export interface EnginePace {
  engineFirstMs: number;
  engineEveryMs: number;
  tokens: number;
}

export async function startBaselineEngine(pace: EnginePace) {
  const calls: EngineMarks[] = [];
  const engine = await startFakeOpenAi((response) => {
    const tag = BASELINE.tag.exec(engine.seen.at(-1)?.body ?? '')?.[0];
    const call: EngineMarks = {
      tag: tag ?? '',
      receivedMs: performance.now(),
      firstTextMs: null,
    };
    calls.push(call);
    void (async () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      await delay(pace.engineFirstMs);
      for (let index = 0; index < pace.tokens; index++) {
        if (index > 0) await delay(pace.engineEveryMs);
        if (response.destroyed) return;
        call.firstTextMs ??= performance.now();
        response.write(chunk(index === 0 ? BASELINE.firstWord : ` w${index}`));
      }
      response.end(finish() + usage(BASELINE.promptTokens, pace.tokens) + DONE);
    })();
  }, listing());
  return {
    ...engine,
    total: () => calls.length,
    callsFor: (tag: string) => calls.filter((call) => call.tag === tag),
  };
}
