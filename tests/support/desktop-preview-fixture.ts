import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

export function object(input: unknown): Record<string, unknown> {
  assert.ok(input && typeof input === 'object');
  return Object.fromEntries(Object.entries(input));
}

export async function previewFixture(
  bridge: string,
  search = '?state=ready&connection-state=ready',
) {
  const clipboardWrites: string[] = [];
  const observations: boolean[] = [];
  const window: Record<string, unknown> = { setTimeout, clearTimeout };
  runInNewContext(await readFile(bridge, 'utf8'), {
    window,
    document: {
      title: '',
      documentElement: { dataset: {} },
      querySelectorAll: () => [],
    },
    MutationObserver: class {
      observe() {
        observations.push(true);
      }
    },
    location: { search },
    localStorage: {
      setItem: () => undefined,
      removeItem: () => undefined,
    },
    crypto: webcrypto,
    navigator: {
      clipboard: {
        writeText: async (text: string) => {
          clipboardWrites.push(text);
        },
      },
    },
    structuredClone,
    performance,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    console,
  });
  const call = async (
    name: string,
    method: string,
    input?: unknown,
  ): Promise<unknown> => {
    const target = object(window[name]);
    const action = target[method];
    assert.equal(typeof action, 'function');
    if (typeof action !== 'function') throw new Error('Missing preview bridge');
    const value: unknown = await action(input);
    return value;
  };
  return Object.assign(call, { clipboardWrites, observations });
}
