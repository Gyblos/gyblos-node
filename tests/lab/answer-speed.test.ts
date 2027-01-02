import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const SCRIPT = fileURLToPath(
  new URL('../../lab/tools/answer-speed/measure.py', import.meta.url),
);
const run = promisify(execFile);
const CHUNKS = [
  { choices: [{ delta: { content: 'Tides ' } }] },
  { choices: [{ delta: { content: 'rise.' }, finish_reason: 'length' }] },
  { choices: [], usage: { prompt_tokens: 50, completion_tokens: 2 } },
];

void test('the speed script asks in small groups, keeps the figures and never overwrites them', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'gyblos-answer-speed-'));
  const bodies: unknown[] = [];
  const server = createServer((request, response) => {
    void text(request).then((body) => {
      bodies.push(JSON.parse(body));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of CHUNKS)
        response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      response.end('data: [DONE]\n\n');
    });
  });
  context.after(async () => {
    server.close();
    await rm(folder, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const out = join(folder, 'group-1.csv');
  const ask = (...extra: string[]) =>
    run('python3', [
      SCRIPT,
      ...['--url', `http://127.0.0.1:${port}/v1`, '--model', 'test-model'],
      ...['--count', '2', '--out', out, ...extra],
    ]);

  const { stdout } = await ask();
  assert.match(stdout, /2 of 2 answers finished\./);
  const saved = await readFile(out, 'utf8');
  const [header, ...rows] = saved.trim().split(/\r?\n/);
  assert.match(header ?? '', /^n,ok,first_token_ms,.*output_tokens/);
  assert.equal(rows.length, 2);
  assert.ok(!saved.includes('Tides'));
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.partialDeepStrictEqual(body, {
      model: 'test-model',
      max_tokens: 512,
      stream: true,
      chat_template_kwargs: { enable_thinking: false },
    });
  }

  await assert.rejects(ask(), /FileExistsError/);
  assert.equal(await readFile(out, 'utf8'), saved);
  assert.equal(bodies.length, 2);

  await rm(out);
  await ask('--no-thinking-switch');
  assert.ok(!JSON.stringify(bodies.at(-1)).includes('chat_template_kwargs'));
});
