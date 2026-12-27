import assert from 'node:assert/strict';

import type { CliE2eOutcome } from './cli-e2e-process';

const DOCUMENT_VERSION = 1;

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value
    ? Object.entries(value).find(([name]) => name === key)?.[1]
    : undefined;
}

export function cliE2eDocument(outcome: CliE2eOutcome) {
  const document: unknown = JSON.parse(outcome.stdout);
  assert.equal(outcome.stderr, '');
  assert.equal(field(document, 'version'), DOCUMENT_VERSION);
  const ok = field(document, 'ok');
  assert.equal(typeof ok, 'boolean');
  return {
    ok,
    code: field(document, 'code'),
    message: field(document, 'message'),
    remediation: field(document, 'remediation'),
    detail: field(document, 'detail'),
    data: field(document, 'data'),
  };
}

export function cliE2eAccepted(outcome: CliE2eOutcome) {
  const document = cliE2eDocument(outcome);
  assert.equal(document.ok, true, outcome.stdout);
  assert.equal(outcome.code, 0, outcome.stdout);
  return document.data;
}

export function cliE2eRefused(
  outcome: CliE2eOutcome,
  expected: { code: string; detail?: string },
) {
  const document = cliE2eDocument(outcome);
  assert.equal(document.ok, false, outcome.stdout);
  assert.equal(outcome.code, 1, outcome.stdout);
  assert.equal(document.code, expected.code);
  assert.equal(field(document.detail, 'code'), expected.detail);
  assert.equal(typeof document.remediation, 'string');
  assert.ok(document.message);
  return document;
}

export function cliE2eOneLine(
  outcome: CliE2eOutcome,
  expected: RegExp | string,
) {
  assert.equal(outcome.code, 1, outcome.stderr);
  assert.equal(outcome.stderr.trimEnd().split('\n').length, 1, outcome.stderr);
  if (typeof expected === 'string')
    assert.equal(outcome.stderr, `${expected}\n`);
  else assert.match(outcome.stderr, expected);
}
