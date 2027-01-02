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
const KEY = 'synthetic-key';
const ANSWER = [
  { choices: [{ delta: { content: 'Tides ' } }] },
  { choices: [{ delta: { content: 'rise.' }, finish_reason: 'length' }] },
];
const USAGE = {
  choices: [],
  usage: { prompt_tokens: 50, completion_tokens: 2 },
};

void test('the speed script asks in small groups, keeps only the figures and never overwrites them', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'gyblos-answer-speed-'));
  const bodies: unknown[] = [];
  const keys: unknown[] = [];
  let chunks: object[] = [...ANSWER, USAGE];
  const server = createServer((request, response) => {
    void text(request).then((body) => {
      bodies.push(JSON.parse(body));
      keys.push(request.headers.authorization);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of chunks)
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
    run(
      'python3',
      [
        SCRIPT,
        ...['--url', `http://127.0.0.1:${port}/v1`, '--model', 'test-model'],
        ...['--count', '2', '--out', out, ...extra],
      ],
      { env: { ...process.env, MEASURE_API_KEY: `${KEY}\r\n` } },
    );

  const { stdout } = await ask();
  assert.match(stdout, /2 of 2 answers finished\./);
  const saved = await readFile(out, 'utf8');
  const [header, ...rows] = saved.trim().split(/\r?\n/);
  assert.equal(
    header,
    'n,ok,first_token_ms,total_ms,input_tokens,output_tokens,tokens_per_second,finish,error',
  );
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const [, ok, first, total, input, output, speed, finish] = row.split(',');
    assert.deepEqual([ok, input, output], ['True', '50', '2']);
    assert.equal(finish, 'length');
    assert.ok(Number(first) > 0 && Number(total) >= Number(first));
    assert.ok(Number(speed) > 0);
  }
  assert.ok(!saved.includes('Tides') && !saved.includes(KEY));
  assert.deepEqual(keys, [`Bearer ${KEY}`, `Bearer ${KEY}`]);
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

  await rm(out);
  chunks = ANSWER;
  await assert.rejects(ask(), { stdout: /0 of 2 answers finished\./ });
  assert.match(await readFile(out, 'utf8'), /without token counts/);
});
