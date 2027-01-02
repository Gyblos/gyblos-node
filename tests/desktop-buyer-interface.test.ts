// Guards the buyer's no-accordion interaction rule without launching payment services.
import assert from 'node:assert/strict';
import { test } from 'node:test';

void test('Markdown export keeps a leading code fence on its own line', async () => {
  const { conversationMarkdown } = await import('@gyblos/desktop/chat-history');
  const fence = ['```ts', 'const value = 1;', '```'].join('\n');
  assert.equal(
    conversationMarkdown('Example', [{ role: 'assistant', text: fence }]),
    '# Example\n\n**Gyblos:**\n\n' + fence,
  );
  for (const opener of ['```ts', '~~~~js', '````']) {
    const stopped = opener + '\ncode';
    const closing = opener.replace(/[a-z]+$/, '');
    assert.equal(
      conversationMarkdown('Example', [
        { role: 'assistant', text: stopped },
        { role: 'user', text: 'Next?' },
      ]),
      '# Example\n\n**Gyblos:**\n\n' +
        stopped +
        '\n' +
        closing +
        '\n\n**You:**\n\nNext?',
    );
  }
});
