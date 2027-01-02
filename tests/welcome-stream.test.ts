import assert from 'node:assert/strict';
import test from 'node:test';

import { executeWelcome } from '@gyblos/buyer/welcome-execution';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { FREE_CREDIT, FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { encodeFreeExecutionRequest } from '@gyblos/protocol/free-execution-framing';
import {
  decodeFreeStreamEvent,
  type FreeStreamEvent,
} from '@gyblos/protocol/free-stream';
import { serveFreeExecutionStream } from '@gyblos/transport-iroh/free-server';

import { buyer } from './support/free-credits-fixture';
import {
  BUDGET,
  remaining,
  reserveBody,
} from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

async function setup(reasoning = false) {
  const f = await welcomeFixture(false, false, reasoning);
  const { request, peer, live, calls, credit } = f;
  const { offer } = request.quote;
  const controller = new AbortController();
  const { signal } = controller;
  const generate = live.engine.generate.bind(live.engine);
  live.engine.generate = async (input) => {
    const result = await generate(input);
    await input.onText?.('ans');
    await input.onText?.('wer');
    return result;
  };
  const route = {
    signal,
    input: {
      messages: request.input.messages,
      maxTokens: request.input.maxTokens,
    },
    sign: buyer.signer,
    nodeId: offer.nodeId,
    modelId: offer.selection.modelId,
    select: async () => ({ nodeId: offer.nodeId, quote: request.quote }),
    balance: async () => ({
      grant: request.credit!.grant,
      valueUsdMicros: remaining(credit),
    }),
    beforeExecute() {},
    turn: async () => false,
  };
  const stream = (onDelta: (text: string) => Promise<void>) =>
    executeWelcome({
      ...route,
      onDelta,
      async execute(_winner, body, current, emit) {
        const service = f.serve();
        const response = emit
          ? await service.stream(body, peer, current, emit)
          : await service.respond(body, peer, current);
        assert.ok(response.result);
        return response.result;
      },
    });
  return { ...f, controller, stream, calls };
}

void test('credit delivers the first text after reservation and before the report', async () => {
  const { stream, calls, credit } = await setup();
  const answer = await stream(async (text) => {
    calls.push(text);
  });
  assert.equal(answer.text, 'answer');
  assert.deepEqual(calls, [
    FREE_CREDIT.reservePath,
    'generate',
    'ans',
    'wer',
    FREE_CREDIT.reportPath,
  ]);
  assert.equal(remaining(credit), BUDGET - 18);
});

for (const cut of ['abort', 'write'] as const) {
  void test('credit settles the generated prefix on ' + cut, async () => {
    const { serve, peer, request, controller, credit, calls } = await setup();
    const result = await serve().stream(
      request,
      peer,
      controller.signal,
      async (text) => {
        calls.push(text);
        if (cut === 'abort') controller.abort();
        else throw new Error('synthetic disconnected writer');
      },
    );
    assert.ok(result.error);
    assert.deepEqual(calls, [
      FREE_CREDIT.reservePath,
      'generate',
      'ans',
      FREE_CREDIT.reportPath,
    ]);
    assert.equal(remaining(credit), BUDGET - 12);
    assert.equal(
      credit.dump('credit_reservations')[0]?.reserved_usd_micros,
      1000,
    );
    assert.equal(credit.dump('credit_reservations')[0]?.state, 'reported');
  });
}

void test('report outage preserves the streamed answer and leaves a bounded reservation', async () => {
  const { stream, calls, credit, dropReports, diagnostics } = await setup();
  dropReports();
  const answer = await stream(async (text) => {
    calls.push(text);
  });
  assert.equal(answer.text, 'answer');
  assert.deepEqual(calls, [
    FREE_CREDIT.reservePath,
    'generate',
    'ans',
    'wer',
    FREE_CREDIT.reportPath,
    FREE_CREDIT.reportPath,
  ]);
  assert.equal(remaining(credit), BUDGET - 1000);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reserved');
  assert.match(JSON.stringify(diagnostics), /CREDIT_REPORT_FAILED/u);
  assert.doesNotMatch(
    JSON.stringify(diagnostics),
    /synthetic-secret|hello|ans|grant|signature/iu,
  );
});

void test('an exhausted balance blocks streaming before dispatch', async () => {
  const { stream, calls, credit, request, serve, peer, controller } =
    await setup();
  await credit.post(
    FREE_CREDIT.reservePath,
    await reserveBody(request.credit!.grant, { maxUsdMicros: BUDGET }),
  );
  assert.equal(remaining(credit), 0);
  await assert.rejects(
    stream(async (text) => {
      calls.push(text);
    }),
  );
  assert.equal(calls.length, 0);
  const response = await serve().stream(
    request,
    peer,
    controller.signal,
    async (text) => {
      calls.push(text);
    },
  );
  assert.ok(response.error);
  assert.deepEqual(calls, [FREE_CREDIT.reservePath]);
});

void test('engine failure without a delta refunds the whole reservation', async () => {
  const { serve, request, peer, live, credit, calls, controller } =
    await setup();
  live.engine.generate = async () => {
    throw new Error('engine');
  };
  const response = await serve().stream(
    request,
    peer,
    controller.signal,
    async (text) => {
      calls.push(text);
    },
  );
  assert.ok(response.error);
  assert.deepEqual(calls, [FREE_CREDIT.reservePath, FREE_CREDIT.reportPath]);
  assert.equal(remaining(credit), BUDGET);
});

void test('disconnect before any text refunds the whole reservation', async () => {
  const { serve, request, peer, live, credit, controller } = await setup();
  live.engine.generate = async () => {
    controller.abort();
    throw new Error('disconnected');
  };
  const response = await serve().stream(
    request,
    peer,
    controller.signal,
    async () => {},
  );
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.CANCELLED);
  assert.equal(remaining(credit), BUDGET);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reported');
});

void test('a disconnect without a provider total reports the text delivered', async () => {
  const { serve, request, peer, live, credit, controller, diagnostics, calls } =
    await setup();
  live.meter = DECLARED_METER;
  const response = await serve().stream(
    request,
    peer,
    controller.signal,
    async (text) => {
      calls.push(text);
      controller.abort();
    },
  );
  assert.ok(response.error);
  assert.deepEqual(calls, [
    FREE_CREDIT.reservePath,
    'generate',
    'ans',
    FREE_CREDIT.reportPath,
  ]);
  assert.equal(remaining(credit), BUDGET - 4);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reported');
  assert.doesNotMatch(JSON.stringify(diagnostics), /CREDIT_REPORT_FAILED/u);
});

void test('a short stream budget leaves time to refund without generating', async () => {
  const { serve, request, peer, credit, controller, calls } = await setup();
  const response = await serve().stream(
    request,
    peer,
    controller.signal,
    async () => {},
    undefined,
    () => 19000,
  );
  assert.equal(response.error?.code, FREE_EXECUTION_CODES.TIMEOUT);
  assert.deepEqual(calls, [FREE_CREDIT.reservePath, FREE_CREDIT.reportPath]);
  assert.equal(remaining(credit), BUDGET);
});

void test('v4 transmits credit deltas during generation and a matching terminal after reporting', async () => {
  const { serve, request, peer, calls, controller } = await setup();
  const bytes = encodeFreeExecutionRequest(request);
  let offset = 0;
  const events: FreeStreamEvent[] = [];
  await serveFreeExecutionStream(
    {
      recv: {
        async readExact(n) {
          const part = bytes.slice(offset, offset + n);
          offset += n;
          return [...part];
        },
        async read() {
          return [];
        },
      },
      send: {
        async writeAll(frame) {
          const event = decodeFreeStreamEvent(Uint8Array.from(frame));
          events.push(event);
          calls.push('text' in event ? event.text : event.type);
        },
        async finish() {},
      },
    },
    serve(),
    peer,
    () => assert.fail('unexpected close'),
    controller.signal,
    () => () => {},
    () => true,
    {},
    true,
  );
  assert.equal(events.length, 3);
  assert.deepEqual(calls, [
    FREE_CREDIT.reservePath,
    'generate',
    'ans',
    'wer',
    FREE_CREDIT.reportPath,
    'terminal',
  ]);
  const last = events.at(-1);
  assert.ok(last && 'response' in last);
  assert.equal(last.response.result?.text, 'answer');
});

const CUT_COST = {
  final: 18,
  running: 4,
  missing: 10,
  oversize: 4,
  overbudget: 85,
  reasoning: 4,
} as const;
for (const scenario of [
  'final',
  'running',
  'missing',
  'oversize',
  'overbudget',
  'reasoning',
] as const) {
  void test(
    'streaming credit settles a cut OpenAI answer on ' + scenario,
    async () => {
      const {
        serve,
        request,
        peer,
        live,
        credit,
        controller,
        calls,
        diagnostics,
      } = await setup(scenario === 'reasoning');
      live.meter = DECLARED_METER;
      const ending =
        scenario === 'missing'
          ? 'data: ' +
            JSON.stringify({
              choices: [{ delta: { content: '!' }, finish_reason: 'stop' }],
            }) +
            '\n\n'
          : '';
      const event = {
        choices: [
          {
            delta: {
              content: 'answer',
              ...(scenario === 'reasoning'
                ? { reasoning_content: 'private'.repeat(32) }
                : {}),
            },
            finish_reason:
              scenario === 'running' || scenario === 'missing' ? null : 'stop',
          },
        ],
        usage: {
          prompt_tokens: scenario === 'overbudget' ? 1000 : 5,
          completion_tokens: scenario === 'oversize' ? 11 : 6,
        },
      };
      live.engine = createOpenAiEngine(
        {
          base: 'http://127.0.0.1:9999/v1',
          model: live.model.name,
          contextTokens: live.model.contextTokens,
          recountable: false,
        },
        async () =>
          new Response(
            'data: ' +
              JSON.stringify(event) +
              '\n\n' +
              ending +
              'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          ),
      );
      const result = await serve().stream(
        request,
        peer,
        controller.signal,
        async (text) => {
          calls.push(text);
          if (scenario !== 'missing' && scenario !== 'reasoning')
            throw new Error('disconnected');
        },
      );
      assert.equal(calls[1], 'answer');
      if (scenario === 'missing') assert.equal(calls[2], '!');
      assert.doesNotMatch(JSON.stringify(diagnostics), /privateprivate/u);
      assert.doesNotMatch(JSON.stringify(diagnostics), /CREDIT_REPORT_FAILED/u);
      assert.equal(remaining(credit), BUDGET - CUT_COST[scenario]);
      assert.equal(credit.dump('credit_reservations')[0]?.state, 'reported');
      assert.ok(result.error);
    },
  );
}
