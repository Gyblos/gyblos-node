import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { benchmark } from '../../lab/tools/gyblos-benchmark-29';

const secret = 'synthetic-private-body';
const header =
  'sample,phase,path,first_text_ms,total_ms,input_tokens,output_tokens,end_to_end_output_tps,base_atomic,approved_atomic,cumulative_atomic,deposit_atomic,receipt_reference';

function answer(index = 1) {
  return {
    ok: true,
    version: 1,
    data: {
      text: secret,
      reasoningLevel: 'off',
      usage: { input: 20, output: 10 },
      payment: {
        verdict: 'approved',
        charged: null,
        refunded: null,
        session: {
          approvedAtomic: '8',
          cumulativeAtomic: String(index * 8),
          depositAtomic: '1000000',
        },
      },
      timing: { transport: 'iroh-direct', firstTextMs: 10, totalMs: 250 },
    },
  };
}

void test('standalone Node 24 benchmark reads paid chat data without leaking answers or emitting partial reports', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-standalone-bench-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const kit = join(home, 'gyblos-benchmark-29.mts');
  await copyFile(
    new URL('../../lab/tools/gyblos-benchmark-29.ts', import.meta.url),
    kit,
  );
  const run = (args: string[], input = '') =>
    spawnSync(process.execPath, [kit, ...args], {
      cwd: home,
      env: {
        HOME: home,
        GYBLOS_HOME: join(home, 'user'),
        GYBLOS_LAB_HOME: join(home, 'lab'),
      },
      encoding: 'utf8',
      input,
      timeout: 10000,
    });
  const paid = JSON.stringify(answer());
  const smoke = run(['report', '1', 'iroh'], paid);
  assert.equal(smoke.status, 0);
  assert.match(smoke.stderr, /All approvals received/);
  assert.ok(!smoke.stderr.includes(secret));
  const pair = run(
    ['report', '2', 'iroh'],
    paid + '\n' + JSON.stringify(answer(2)) + '\n',
  );
  assert.equal(pair.status, 0);
  assert.match(pair.stderr, /Approval 1 of 2/);
  assert.match(pair.stderr, /Approval 2 of 2/);
  assert.ok(!pair.stderr.includes(secret));
  assert.equal(
    smoke.stdout,
    header + '\n1,first,iroh-direct,10,250,20,10,40.00,0,8,8,1000000,\n',
  );
  for (const input of [
    paid + '\n' + secret,
    paid + '\n' + paid,
    JSON.stringify({ ...answer(), ok: false }),
  ]) {
    const rejected = run(['report', '1', 'iroh'], input);
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.ok(!rejected.stderr.includes(secret));
  }
});

void test('the paid report rejects a free response even if timing and token counts are present', () => {
  const { data } = answer();
  const result = spawnSync(
    process.execPath,
    ['lab/tools/gyblos-benchmark-29.ts', 'report', '1', 'auto'],
    {
      env: {},
      encoding: 'utf8',
      input: JSON.stringify({
        ok: true,
        version: 1,
        data: { ...data, payment: null },
      }),
      timeout: 10000,
    },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
});

async function* fragments(text: string) {
  const bytes = Buffer.from(text);
  for (let i = 0; i < bytes.length; i += 13) yield bytes.subarray(i, i + 13);
}

const offline: typeof fetch = async () => assert.fail('no network');
function report(values: unknown[], route = 'iroh', base = '0') {
  return benchmark(
    ['report', String(values.length), route, base],
    fragments(values.map((v) => JSON.stringify(v)).join('\r\n\r\n')),
    offline,
  );
}

void test('six approvals continue from a verified starting base, with individual receipt references and no conversation history', async () => {
  const single = await benchmark(['input', '1'], fragments(''), offline);
  const six = await benchmark(['input', '6'], fragments(''), offline);
  assert.deepEqual(six.split('\n/new\n'), Array<string>(6).fill(single));
  assert.equal(single.includes('\n'), false);
  const rows = Array.from({ length: 6 }, (_, i) => {
    const { data } = answer(i + 2);
    return {
      ...answer(),
      data: {
        ...data,
        receiptReference: (i + 1).toString(16).padStart(32, '0'),
        usage: { ...data.usage, cachedInputTokens: 20 },
      },
    };
  });
  const result = await report(rows, 'iroh', '8');
  assert.equal(result.split('\n').length, 7);
  assert.equal(
    result.split('\n').at(-1),
    '6,repeat,iroh-direct,10,250,20,10,40.00,48,8,56,1000000,' +
      '6'.padStart(32, '0'),
  );
  await assert.rejects(report(rows));
  rows[5]!.data.receiptReference = rows[0]!.data.receiptReference;
  await assert.rejects(report(rows, 'iroh', '8'));
  await assert.rejects(report([rows[0], answer(3)], 'iroh', '8'));
});

void test('reject changed deposits, noncontiguous approvals, continuations, overcharges and malformed atomic data', async () => {
  const { data } = answer(2);
  for (const values of [
    { depositAtomic: '17' },
    { depositAtomic: '8' },
    { continuation: {} },
    { cumulativeAtomic: '17' },
    { cumulativeAtomic: '15' },
    { cumulativeAtomic: '8' },
    { approvedAtomic: '9', cumulativeAtomic: '17' },
    { approvedAtomic: '08' },
    { approvedAtomic: 8 },
    { approvedAtomic: '8.0' },
    { approvedAtomic: '0' },
  ]) {
    const payment = {
      ...data.payment,
      session: { ...data.payment.session, ...values },
    };
    await assert.rejects(
      report([answer(), { ...answer(), data: { ...data, payment } }]),
    );
  }
  for (const deposit of ['18446744073709551616', '0', '7']) {
    const row = answer();
    row.data.payment.session.depositAtomic = deposit;
    await assert.rejects(report([row]));
  }
  const large = answer();
  large.data.payment.session.depositAtomic = '18446744073709551615';
  large.data.payment.session.cumulativeAtomic = '9007199254741001';
  assert.ok(
    (await report([large], 'auto', '9007199254740993')).includes(
      ',9007199254740993,8,9007199254741001,',
    ),
  );
});

void test('refuse uncertain payment, absent timing, invalid route, unsupported reasoning and inconsistent counts', async () => {
  const { data } = answer();
  for (const values of [
    { payment: { ...data.payment, verdict: 'unverified' } },
    { payment: { ...data.payment, charged: '8' } },
    { payment: { ...data.payment, refunded: '0' } },
    { payment: { ...data.payment, session: null } },
    { stopped: true },
    { text: '   ' },
    { reasoning: 'not requested' },
    { reasoningLevel: 'high' },
    { receiptReference: secret },
    { timing: null },
    { timing: { ...data.timing, transport: 'other' } },
    { timing: { ...data.timing, firstTextMs: 251 } },
    { timing: { ...data.timing, totalMs: 0 } },
    { usage: null },
    { usage: { ...data.usage, cachedInputTokens: 21 } },
    { usage: { input: 0, output: 10 } },
    { usage: { input: 20, output: 129 } },
  ])
    await assert.rejects(
      report([{ ...answer(), data: { ...data, ...values } }]),
    );
  await assert.rejects(report([answer()], 'https'));
  const relay = answer();
  relay.data.timing.transport = 'iroh-relay';
  assert.match(await report([relay]), /iroh-relay/);
  const https = answer();
  https.data.timing.transport = 'https';
  assert.match(await report([https], 'https'), /https/);
  await assert.rejects(report([https]));
  for (const args of [
    ['report', '2', 'auto'],
    ['report', '1', 'iroh', '08'],
    ['input', '7'],
    ['input', '2', 'extra'],
    ['local', '0'],
  ])
    await assert.rejects(
      benchmark(args, fragments(JSON.stringify(answer())), offline),
    );
});

const model = 'Qwen3.6-35B-A3B';
function stream(tools?: unknown, total = 30) {
  const frame = (value: Record<string, unknown>) =>
    'data: ' + JSON.stringify({ model, ...value }) + '\r\n\r\n';
  return (
    frame({
      choices: [
        {
          delta: { content: secret + '🙂', tool_calls: tools },
          finish_reason: null,
        },
      ],
    }) +
    frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }) +
    frame({
      choices: [],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: total },
    }) +
    'data: [DONE]\r\n\r\n'
  );
}
function provider(body: string, requests: unknown[] = []): typeof fetch {
  return async (url, init) => {
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    if (String(url) === 'http://127.0.0.1:8000/v1/models')
      return Response.json({ data: [{ id: model }] });
    assert.equal(String(url), 'http://127.0.0.1:8000/v1/chat/completions');
    assert.equal(init?.method, 'POST');
    requests.push(JSON.parse(String(init?.body)));
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          for await (const part of fragments(body)) controller.enqueue(part);
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
    );
  };
}

void test('local streaming uses the fixed vLLM model, same input and limit for six independent answers', async () => {
  const requests: unknown[] = [];
  const input = await benchmark(['input', '1'], fragments(''), offline);
  let clock = 0;
  const result = await benchmark(
    ['local', '6'],
    fragments(''),
    provider(stream([]), requests),
    () => (clock += 5),
  );
  assert.equal(requests.length, 6);
  for (const request of requests)
    assert.deepEqual(request, {
      model,
      messages: [{ role: 'user', content: input }],
      chat_template_kwargs: { enable_thinking: false },
      reasoning: { effort: 'none' },
      max_tokens: 128,
      stream: true,
      stream_options: { include_usage: true },
    });
  assert.equal(result.split('\n').length, 7);
  assert.equal(
    result.split('\n').at(-1),
    '6,repeat,vllm-local,5,10,20,10,1000.00',
  );
  assert.equal(result.includes(secret), false);
});

void test('reject incomplete or inconsistent vLLM streams without retrying', async () => {
  for (const source of [
    stream(undefined, 31),
    stream([{}]),
    stream().replace(model, 'other'),
    stream().replace('data: [DONE]', ''),
    stream().replace('stop', 'tool_calls'),
    stream().replace('content', 'reasoning_content'),
  ]) {
    const requests: unknown[] = [];
    let tick = 0;
    await assert.rejects(
      benchmark(
        ['local', '1'],
        fragments(''),
        provider(source, requests),
        () => ++tick,
      ),
    );
    assert.equal(requests.length, 1);
  }
});
