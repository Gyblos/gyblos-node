import assert from 'node:assert/strict';
import test from 'node:test';

import {
  daemonReady,
  installUnit,
  status,
  system,
  withHome,
} from './support/status-fixture';

void test('running seller reports each configured offer limit and ignores malformed status fields', () =>
  withHome(async (home) => {
    await installUnit(home);
    const offers = [
      {
        listed: true,
        modelId: 'first',
        engine: 'ollama',
        maxConcurrentRequests: 2,
      },
      {
        listed: false,
        modelId: 'second',
        engine: 'openai',
        maxConcurrentRequests: 'secret-canary',
      },
    ];
    await daemonReady(home, undefined, { offers, maxConcurrentRequests: 3 });
    const report = await status(home, system(home));
    assert.equal(report.code, 0, report.output);
    assert.match(report.stdout, /first via ollama.*up to 2 answers/);
    assert.match(report.stdout, /at once\s+up to 3 answers/);
    assert.doesNotMatch(report.stdout, /secret-canary/);
    const json = await status(home, system(home), ['--json']);
    assert.equal(json.code, 0, json.output);
    assert.match(json.stdout, /"maxConcurrentRequests"\s*:\s*2/);
    assert.doesNotMatch(json.stdout, /secret-canary/);
  }));
