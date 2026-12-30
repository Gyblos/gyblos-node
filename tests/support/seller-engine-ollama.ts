import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';

import { ROUTES } from '@gyblos/config';
import { MODEL } from '@gyblos/engine-ollama/model';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

import { batchDeferred } from './batch-deferred';
import type { SeenRequest } from './fake-openai';

const terminal = (response: string) =>
  JSON.stringify({
    model: MODEL.name,
    response,
    done: true,
    done_reason: ENGINE_DONE_REASONS.STOP,
    prompt_eval_count: 3,
    eval_count: 1,
    total_duration: 1,
    load_duration: 0,
    prompt_eval_duration: 0,
    eval_duration: 1,
  }) + '\n';

export async function ollamaServer(question: string) {
  const seen: SeenRequest[] = [];
  const release = batchDeferred<void>();
  const server = createServer(async (request, response) => {
    const url = request.url ?? '';
    const body = await text(request);
    seen.push({
      url,
      body,
      method: request.method ?? '',
      authorization: request.headers.authorization,
    });
    if (url === ROUTES.ollamaTags) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          models: [{ name: MODEL.name, digest: MODEL.digest }],
        }),
      );
      return;
    }
    if (url !== ROUTES.ollamaGenerate) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/x-ndjson' });
    if (!body.includes(question)) {
      response.end(terminal('OK'));
      return;
    }
    response.write(
      JSON.stringify({ model: MODEL.name, response: 'first ', done: false }) +
        '\n',
    );
    await release.promise;
    response.end(terminal('second'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    base: 'http://127.0.0.1:' + address.port,
    seen,
    release: release.resolve,
    questions: () => seen.filter((request) => request.body.includes(question)),
    close: async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
