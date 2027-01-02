import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';

import { agentVersion } from '../support/coding-agents/tools';
import { asMap, sampleChat } from '../support/gateway';
import { throughGateway } from '../support/gateway-client-loopback';
import { clients } from '../support/gateway-coding-clients';
import { openGateway } from '../support/gateway-open';

const question = 'Reply in plain text. Do not run tools or commands.';
const answer = 'gateway-cli-ok';
const usage = {
  prompt_tokens: 11,
  completion_tokens: 2,
  total_tokens: 13,
  prompt_tokens_details: { cached_tokens: 4 },
};
const { model } = sampleChat;

function stream() {
  const header = {
    id: 'chatcmpl-local',
    object: 'chat.completion.chunk',
    model,
    created: Math.floor(Date.now() / 1000),
  };
  const frame = (delta: unknown, stop: boolean) =>
    'data: ' +
    JSON.stringify({
      ...header,
      choices: [{ index: 0, delta, finish_reason: stop ? 'stop' : null }],
      ...(stop && { usage }),
    }) +
    '\n\n';
  return new Response(
    frame({ role: 'assistant', content: answer }, false) +
      frame({}, true) +
      'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

for (const { agent, binary } of clients()) {
  const { tool } = agent;
  void test(
    'Gateway with ' + tool + ' ' + agentVersion(agent),
    { timeout: 65_000 },
    async (t) => {
      const counts: number[] = [];
      const f = await openGateway(t, async (account, command, body) => {
        assert.equal(account.id, 'free-a');
        assert.equal(command, 'chat');
        assert.ok(record(body) && Array.isArray(body.messages));
        assert.equal(body.stream, true);
        assert.equal(body.model, model);
        assert.ok(JSON.stringify(body.messages).includes(question));
        counts.push(Array.isArray(body.tools) ? body.tools.length : 0);
        return stream();
      });
      const actor = await f.join(790);
      const { result, statuses, endpoint } = await throughGateway(
        { agent, binary, key: actor.secret, model, question, signal: t.signal },
        (path, init) => f.app.request(f.env.API_ORIGIN + path, init, f.env),
      );
      t.diagnostic(JSON.stringify({ endpoint, statuses, toolCounts: counts }));
      assert.equal(result.code, 0);
      assert.ok(result.stdout.includes(answer));
      assert.ok(!result.stdout.includes(actor.secret));
      if (tool === 'codex') {
        assert.ok(result.stdout.includes('turn.completed'));
        assert.ok(result.stdout.includes('"cached_input_tokens":4'));
      }
      assert.deepEqual(statuses, [200]);
      assert.equal(counts.length, 1);
      assert.equal(counts[0] === 0, tool === 'pi' || tool === 'claude');
      const summary = await asMap(await actor.consoleCall('summary'));
      assert.ok(Array.isArray(summary.recent));
      assert.equal(summary.recent.length, counts.length);
      for (const row of summary.recent) {
        assert.equal(row.status, 'ok');
        assert.equal(row.keyId, actor.keyId);
        assert.equal(row.input, usage.prompt_tokens);
        assert.equal(row.output, usage.completion_tokens);
        assert.equal(
          row.cachedInputTokens,
          usage.prompt_tokens_details.cached_tokens,
        );
        assert.equal(row.heldMicros, 0);
        assert.equal(row.costMicros, null);
      }
      const encoded = JSON.stringify(summary);
      for (const value of [question, answer, actor.secret])
        assert.ok(!encoded.includes(value));
      assert.equal(
        (await actor.consoleCall('keys/revoke', { id: actor.keyId })).status,
        200,
      );
      assert.equal(
        (await actor.api(endpoint.slice('/v1/'.length), {})).status,
        401,
      );
    },
  );
}
