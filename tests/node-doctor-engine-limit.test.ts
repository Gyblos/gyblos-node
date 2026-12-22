import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { doctor, line, scenario, type Fixture } from './support/doctor-fixture';
import { FAKE_SECRET } from './support/node-config-fixtures';

const KEY = { ENGINE_API_KEY: `${FAKE_SECRET}-engine-key` };
const LOCAL = 'http://127.0.0.1:8000';
const REMOTE = 'https://api.example.com';

function toml(requests: number | undefined, origin = LOCAL) {
  return [
    'version = 1',
    '[node]',
    'network = "devnet"',
    ...(requests === undefined
      ? []
      : ['[limits]', `max_concurrent_requests = ${requests}`]),
    '[[offers]]',
    'model = "acme/chat-small"',
    'custom = true',
    'reasoning = ["off"]',
    `engine = { kind = "openai", url = "${origin}/v1", api_key_env = "ENGINE_API_KEY", upstream_model = "chat-small", context_tokens = 8192 }`,
    'free = { daily_token_cap = 20000, per_buyer_cap = 2000 }',
    '',
  ].join('\n');
}

function server(routes: Record<string, unknown>) {
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (input) => {
    const { pathname } = new URL(String(input));
    requests.push(pathname);
    if (pathname === '/v1/models')
      return Response.json({ data: [{ id: 'chat-small' }] });
    return pathname in routes
      ? Response.json(routes[pathname])
      : new Response('not found', { status: 404 });
  };
  return { fetch, requests };
}

async function check(
  run: Fixture,
  routes: Record<string, unknown>,
  requests: number | undefined,
  origin?: string,
) {
  await writeFile(join(run.root, 'config.toml'), toml(requests, origin));
  const engine = server(routes);
  const result = await doctor(run, origin ? ['--online'] : [], KEY, {
    fetch: engine.fetch,
  });
  assert.equal(result.code, 0, result.output);
  return { output: result.output, requests: engine.requests };
}

void test('doctor: warns when the engine runs fewer requests at once than the seller allows', () =>
  scenario({}, async (run) => {
    for (const routes of [
      { '/props': { total_slots: 4 } },
      { '/server_info': { max_running_requests: 4 } },
    ]) {
      const low = await check(run, routes, 5);
      assert.match(
        line(low.output, 'capacity[1]'),
        /WARN\s+capacity\[1\]\s+ENGINE_LIMIT_LOWER\s+.*max_concurrent_requests/,
      );
      const enough = await check(run, routes, 4);
      assert.match(line(enough.output, 'capacity[1]'), /^\s*OK\s/);
    }
  }));

void test('doctor: says nothing about an engine that does not report its limit', () =>
  scenario({}, async (run) => {
    for (const routes of [
      {},
      { '/props': { total_slots: 'many' } },
      { '/props': { total_slots: 0 } },
      { '/props': [], '/server_info': { max_running_requests: null } },
    ]) {
      const { output } = await check(run, routes, 5);
      assert.doesNotMatch(output, /capacity|ENGINE_LIMIT_LOWER/);
    }
  }));

void test('doctor: asks for the engine limit only on this machine and only when several requests are allowed', () =>
  scenario({}, async (run) => {
    const routes = { '/props': { total_slots: 1 } };
    for (const requests of [undefined, 1])
      assert.deepEqual((await check(run, routes, requests)).requests, [
        '/v1/models',
      ]);
    const remote = await check(run, routes, 5, REMOTE);
    assert.deepEqual(remote.requests, ['/v1/models']);
    assert.doesNotMatch(remote.output, /capacity/);
  }));
