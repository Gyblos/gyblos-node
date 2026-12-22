import assert from 'node:assert/strict';
import { open, rename, writeFile } from 'node:fs/promises';

import { FILE_MODES } from '@gyblos/config';

export async function replaceDuringReads(
  path: string,
  text: string,
  replacements = Infinity,
  spoil?: (next: string) => Promise<unknown>,
) {
  const probe = await open(path);
  const prototype: unknown = Object.getPrototypeOf(probe);
  await probe.close();
  assert.ok(typeof prototype === 'object' && prototype !== null);
  const original = Object.getOwnPropertyDescriptor(prototype, 'stat');
  assert.ok(original && typeof original.value === 'function');
  const inspect: (...input: unknown[]) => unknown = original.value;
  let left = replacements;
  Object.defineProperty(prototype, 'stat', {
    ...original,
    value: async function replaced(this: unknown, ...input: unknown[]) {
      if (left > 0) {
        left -= 1;
        const next = path + '.next';
        await writeFile(next, text, { mode: FILE_MODES.privateFile });
        await spoil?.(next);
        await rename(next, path);
      }
      return Reflect.apply(inspect, this, input);
    },
  });
  return () => Object.defineProperty(prototype, 'stat', original);
}
