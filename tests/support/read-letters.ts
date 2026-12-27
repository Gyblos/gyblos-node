import type { TestContext } from 'node:test';

export function readLetters(
  t: TestContext,
  method: 'matchAll' | 'normalize',
  run: () => void,
) {
  const { mock } = t.mock.method(String.prototype, method);
  try {
    run();
    return mock.calls.map((call) => String(call.this).length);
  } finally {
    mock.restore();
  }
}
