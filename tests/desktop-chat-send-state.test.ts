import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chatSendState } from '@gyblos/desktop/chat-send-state';

type Props = Parameters<typeof chatSendState>[0];

function cast<T>(value: unknown): T {
  return value as T;
}

void test('a paid chat with no seller picked asks for a seller before sending', () => {
  const model = cast<Props['model']>({
    id: 'synthetic-model',
    name: 'Synthetic model',
    free: false,
    input: 0,
    output: 0,
  });
  const x402 = cast<NonNullable<Props['x402']>>({
    state: {
      policy: {
        policyId: 'synthetic-policy',
        model: 'synthetic-model',
        maxAtomic: '100',
      },
      channels: [],
      summary: { active: false },
    },
  });
  const state = chatSendState({
    x402,
    model,
    models: [model],
    confirmedPolicy: undefined,
    funding: null,
    loading: false,
    reasoning: null,
  });
  assert.equal(
    state.limitNotice,
    'Choose a seller in the model menu before sending.',
  );
});
