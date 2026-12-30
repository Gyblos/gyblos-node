import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';

import { sellerDoctor } from '@gyblos/node/seller-doctor';

import {
  doctor,
  freeToml,
  line,
  scenario,
  withOllama,
  type Fixture,
} from './support/doctor-fixture';
import { FAKE_SECRET } from './support/node-config-fixtures';

const KEY = { ENGINE_API_KEY: `${FAKE_SECRET}-engine-key` };
const LOCAL = 'http://127.0.0.1:8000';
const REMOTE = 'https://api.example.com';
const CANARY = 'canary-engine-body';

const listen = (server: Server) =>
  new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

function origin(server: Server) {
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}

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

void test('doctor checks the effective limit of the individual offer', () =>
  scenario({}, async (run) => {
    for (const global of [undefined, 2, 6]) {
      const text = toml(global).replace(
        '[[offers]]',
        '[[offers]]\nmax_concurrent_requests = 4',
      );
      await writeFile(join(run.root, 'config.toml'), text);
      const engine = server({ '/props': { total_slots: 2 } });
      const result = await doctor(run, [], KEY, { fetch: engine.fetch });
      assert.equal(result.code, 0, result.output);
      assert.equal(result.output.includes('ENGINE_LIMIT_LOWER'), global !== 2);
      assert.match(
        result.output,
        new RegExp(
          'offer\\[1\\].*up to ' + (global === 2 ? 2 : 4) + ' answers',
        ),
      );
      assert.doesNotMatch(result.output, /1 answer per offer/);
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

void test('doctor: a refused, redirected, endless or oversized limit answer changes nothing and shows nothing', () =>
  scenario({}, async (run) => {
    let elsewhere = 0;
    const other = createServer((_request, response) => {
      elsewhere++;
      response.end(JSON.stringify({ total_slots: 1 }));
    });
    const answers: Record<string, (response: ServerResponse) => void> = {
      refused: (response) => response.writeHead(401).end(CANARY),
      invalid: (response) => response.end(CANARY),
      redirected: (response) =>
        response.writeHead(302, { location: `${origin(other)}/props` }).end(),
      endless: (response) => response.write(`{"note":"${CANARY}`),
      oversized: (response) =>
        response.end(
          JSON.stringify({ total_slots: 1, note: CANARY.repeat(100_000) }),
        ),
    };
    let answer = answers.refused!;
    const engine = createServer((request, response) => {
      if (request.url === '/v1/models')
        response.end(JSON.stringify({ data: [{ id: 'chat-small' }] }));
      else if (request.url === '/props') answer(response);
      else response.writeHead(404).end();
    });
    await Promise.all([listen(other), listen(engine)]);
    try {
      await writeFile(join(run.root, 'config.toml'), toml(5, origin(engine)));
      for (const [name, reply] of Object.entries(answers)) {
        answer = reply;
        const started = performance.now();
        const { code, output } = await doctor(run, [], KEY, {});
        assert.equal(code, 0, name);
        assert.ok(performance.now() - started < 5000, name);
        assert.doesNotMatch(output, /capacity|ENGINE_LIMIT_LOWER/, name);
        assert.ok(!output.includes(CANARY), name);
        assert.ok(!output.includes(KEY.ENGINE_API_KEY), name);
      }
      assert.equal(elsewhere, 0);
    } finally {
      for (const server of [other, engine]) {
        server.closeAllConnections();
        server.close();
      }
    }
  }));

void test('doctor: shows how many requests the seller answers at once, and that the engine must match', () =>
  scenario({}, async (run) => {
    await withOllama(run);
    await writeFile(
      join(run.root, 'config.toml'),
      `${freeToml(run)}\n[limits]\nmax_concurrent_requests = 5\n`,
    );
    const several = await doctor(run);
    assert.equal(several.code, 0, several.output);
    assert.match(several.output, /at once\s+5 answers in total; .*engine/);
    assert.match(several.output, /connections 20 total/);
    await writeFile(
      join(run.root, 'config.toml'),
      `${freeToml(run)}\n[limits]\nmax_concurrent_requests = 1\n`,
    );
    const one = await doctor(run);
    assert.match(one.output, /at once\s+1 answer in total$/m);
  }));

void test('doctor JSON omits the private promotion budget and engine key', () =>
  scenario({}, async (run) => {
    const text = toml(4).replace(
      'free = { daily_token_cap = 20000, per_buyer_cap = 2000 }',
      'price = { input_per_mtok = "1", output_per_mtok = "2", currency = "USDC" }\n' +
        '[offers.promotions]\naccepts_gyblos_credits = true\ndaily_budget_usd = "17.111111"',
    );
    await writeFile(join(run.root, 'config.toml'), text);
    const result = await doctor(run, ['--json'], KEY, {
      fetch: server({}).fetch,
    });
    assert.match(result.output, /acme\/chat-small/);
    const report = await sellerDoctor({
      cwd: run.root,
      environment: {
        GYBLOS_HOME: run.home,
        GYBLOS_RELAY_TOKEN: 'synthetic',
        ...KEY,
      },
      probes: { fetch: server({}).fetch },
    });
    assert.equal(report.offers?.[0]?.modelId, 'acme/chat-small');
    assert.doesNotMatch(
      result.output + JSON.stringify(report),
      /17111111|promotionBudgetUsdMicros|FAKE0SECRET/,
    );
  }));
