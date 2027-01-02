import assert from 'node:assert/strict';
import test from 'node:test';

void test('agent preview selects a detected tool and only verifies a free model reply', async () => {
  const { detectedAgents, previewAgentReply } =
    await import('../../lab/tools/desktop-preview/agent-setup');
  assert.deepEqual(detectedAgents('codex,unknown,pi,codex'), ['codex', 'pi']);
  assert.deepEqual(detectedAgents(''), []);
  assert.ok(detectedAgents(null).includes('opencode'));
  assert.equal(previewAgentReply(null, false), null);
  assert.equal(previewAgentReply('paid', false), null);
  assert.equal(previewAgentReply('qwen3-0.6b', true), null);
  assert.equal(previewAgentReply('qwen3-0.6b', false), '4');
});
