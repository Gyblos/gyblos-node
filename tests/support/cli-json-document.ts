import assert from 'node:assert/strict';

export function documentOf(output: string) {
  const parsed: unknown = JSON.parse(output);
  assert.ok(parsed !== null && typeof parsed === 'object');
  assert.ok(!Array.isArray(parsed));
  const document = parsed as Record<string, unknown>;
  assert.equal(document.version, 1, output);
  return document;
}

export const payloadOf = (output: string) =>
  documentOf(output).data as Record<string, unknown>;

export const detailOf = (output: string) =>
  documentOf(output).detail as Record<string, unknown>;
