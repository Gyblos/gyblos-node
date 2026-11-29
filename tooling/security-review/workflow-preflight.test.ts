import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import { REVIEW_FAILURE } from './constants';

const WORKFLOW = resolve('.github/workflows/ai-security-review.yml');

async function runPreflight(
  code: string,
  reply: { status: number; body: string } | 'network',
  env: Record<string, string> = {
    OPENAI_API_KEY: 'sk-synthetic',
    PI_MODEL: 'openai/synthetic-model',
  },
) {
  let output = '';
  let exit: number | undefined;
  const requests: { url: string; body: string }[] = [];
  const stopped = new Error('synthetic exit');
  try {
    await vm.runInNewContext('(async () => {\n' + code + '\n})()', {
      process: {
        env: { GITHUB_OUTPUT: 'out', ...env },
        exit: (value: number) => {
          exit = value;
          throw stopped;
        },
      },
      AbortSignal,
      JSON,
      fs: {
        appendFileSync: (_path: string, text: string) => {
          output += text;
        },
      },
      fetch: (url: string, init: { body: string }) => {
        requests.push({ url, body: init.body });
        if (reply === 'network') return Promise.reject(new Error('offline'));
        return Promise.resolve(
          new Response(reply.body, { status: reply.status }),
        );
      },
    });
  } catch (error: unknown) {
    if (error !== stopped) throw error;
  }
  return { output, exit, requests };
}
const preflight = async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  const blocks = [
    ...workflow.matchAll(
      /node --input-type=module <<'NODE'\n([\s\S]*?)\n\s*NODE/g,
    ),
  ];
  const code = blocks.find((block) =>
    block[1]?.includes('api.openai.com'),
  )?.[1];
  assert.ok(code);
  return code.replace(/^\s*import .+;\n/gm, '');
};

void test('preflight stops the review when OpenAI refuses quota, key or model', async () => {
  const code = await preflight();
  for (const [status, body, reason] of [
    [
      429,
      '{"error":{"code":"insufficient_quota","message":"canary"}}',
      REVIEW_FAILURE.QUOTA,
    ],
    [
      429,
      '{"error":{"code":"billing_hard_limit_reached"}}',
      REVIEW_FAILURE.QUOTA,
    ],
    [401, '{"error":{"code":"invalid_api_key"}}', REVIEW_FAILURE.KEY],
    [401, '{"error":{"code":null}}', REVIEW_FAILURE.KEY],
    [404, '{"error":{"code":"model_not_found"}}', REVIEW_FAILURE.MODEL],
  ] as const) {
    const result = await runPreflight(code, { status, body });
    assert.equal(result.exit, 1, reason);
    assert.equal(result.output, 'reason=' + reason + '\n');
    assert.doesNotMatch(result.output, /canary/);
  }
});

void test('preflight lets the review run on success or an unclassified failure', async () => {
  const code = await preflight();
  for (const reply of [
    { status: 200, body: '{}' },
    { status: 429, body: '{"error":{"code":"rate_limit_exceeded"}}' },
    { status: 500, body: 'not json' },
    'network',
  ] as const) {
    const result = await runPreflight(code, reply);
    assert.equal(result.output, '', JSON.stringify(reply));
    assert.notEqual(result.exit, 1, JSON.stringify(reply));
  }
  const sent = await runPreflight(code, { status: 200, body: '{}' });
  assert.equal(sent.requests.length, 1);
  assert.equal(sent.requests[0]?.url, 'https://api.openai.com/v1/responses');
  assert.deepEqual(JSON.parse(sent.requests[0]?.body ?? ''), {
    model: 'synthetic-model',
    input: 'ok',
    max_output_tokens: 16,
    store: false,
  });
  const partial: Record<string, string>[] = [
    {},
    { OPENAI_API_KEY: 'sk-synthetic' },
  ];
  for (const env of partial) {
    const empty = await runPreflight(code, { status: 200, body: '{}' }, env);
    assert.equal(empty.requests.length, 0);
    assert.equal(empty.output, '');
  }
});

void test('preflight runs before any checkout and its reason selects the failed step', async () => {
  const content = await readFile(WORKFLOW, 'utf8');
  const step = content.indexOf('id: preflight');
  assert.ok(step > 0);
  assert.ok(step < content.indexOf('Checkout trusted runner'));
  assert.match(
    content,
    /id: upload\n\s*if: always\(\) && steps\.context\.outputs\.pr && steps\.preflight\.outcome != 'failure'\n/,
  );
  assert.match(
    content,
    /steps\.preflight\.outputs\.reason \|\|\n\s*steps\.preflight\.outcome == 'failure' && 'preflight' \|\|\n\s*steps\.trusted/,
  );
});

void test('review passes the configured Pi thinking level only when it is set', async () => {
  const content = await readFile(WORKFLOW, 'utf8');
  assert.match(
    content,
    /PI_REVIEW_THINKING: \$\{\{ vars\.PI_REVIEW_THINKING \}\}/,
  );
  assert.match(
    content,
    /if \[ -n "\$PI_REVIEW_THINKING" \]; then export PI_THINKING="\$PI_REVIEW_THINKING"; fi/,
  );
});
