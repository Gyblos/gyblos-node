import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const release = new URL('../docs/gateway-free-acceptance.md', import.meta.url);
const software = new URL('gateway-code-acceptance.md', release);
const cache = new URL('network-compatibility-cache.md', release);
const cases = /^- \[([ x])\] \*\*([^*]+)\*\*([^\n]*(?:\n {6}[^\n]+)*)/gm;
const tests = /\]\(\.\.\/((?:tests|tooling)\/[\w/-]+(?:\.test)?\.ts)\)/g;

function entries(text: string) {
  return [...text.matchAll(cases)].map(([, mark, title, body]) => ({
    checked: mark === 'x',
    id: title!.split(' · ')[0]!.replace(/\.$/, ''),
    instructions: body!,
    evidence: [...body!.matchAll(tests)].map((entry) => entry[1]!),
  }));
}

async function validate(local: string, rollout: string) {
  const reference = entries(rollout).map(({ id }) => id);
  assert.equal(
    new Set(reference).size,
    reference.length,
    'duplicate release case',
  );
  assert.ok(reference.length >= 42, 'missing release cases');
  const rows = entries(local);
  assert.deepEqual(
    rows.map(({ id }) => id),
    reference,
    'match release cases in order',
  );
  for (const { checked, id, evidence } of rows) {
    if (!checked) continue;
    assert.ok(evidence.length, id + ' needs executable evidence');
    for (const path of evidence) {
      const file = new URL('../' + path, software);
      const code = await readFile(file, 'utf8');
      assert.match(code, /\btest\s*\(/, id + ' must link a test file');
    }
  }
}

void test('each Gateway code check has its own executable evidence, independent of rollout approval', async () => {
  const local = await readFile(software, 'utf8');
  const rollout = await readFile(release, 'utf8');
  await validate(local, rollout);
});

void test('the Gateway release count matches the checked rows', async () => {
  const rollout = await readFile(release, 'utf8');
  const rows = entries(rollout);
  const completed = rows.filter((row) => row.checked).length;
  assert.equal(
    rollout.match(/^\*\*(\d+\/\d+) release checks complete\.\*\*/m)?.[1],
    completed + '/' + rows.length,
  );
});

void test('HOST07 checks seller costs independently of optional provider invoices', async () => {
  for (const guide of [release, software]) {
    const host = entries(await readFile(guide, 'utf8')).find(
      (entry) => entry.id === 'HOST07',
    );
    assert.ok(host);
    for (const proof of [
      'tests/seller-offer-cost.test.ts',
      'tests/offer-profit.test.ts',
      'tests/lab/gateway-hosted-reconciliation.ts',
    ])
      assert.ok(host.evidence.includes(proof), 'HOST07 needs ' + proof);
  }
  const rollout = await readFile(release, 'utf8');
  assert.match(rollout, /^### Optional internal invoice reconciliation$/m);
});

void test('CACHE07 identifies all four migration histories before the rollout', async () => {
  const rollout = entries(await readFile(release, 'utf8'));
  const cacheCheck = rollout.find((entry) => entry.id === 'CACHE07');
  assert.ok(cacheCheck);
  for (const app of [
    'gateway',
    'free-credits',
    'discovery-index',
    'metrics-collector',
  ])
    assert.ok(cacheCheck.instructions.includes('apps/' + app), app);
});

void test('CACHE07 keeps preproduction evidence separate from the priced installation decision', async () => {
  const rehearsal = 'tests/lab/managed-channel-rehearsal.ts';
  for (const guide of [software, release]) {
    const active = entries(await readFile(guide, 'utf8')).find(
      (entry) => entry.id === 'CACHE07',
    );
    assert.ok(
      active?.evidence.includes(rehearsal),
      'missing operator rehearsal',
    );
  }
  const rollout = await readFile(release, 'utf8');
  assert.ok(
    rollout.includes(
      '[priced production check](network-compatibility-cache.md#rollout)',
    ),
  );
  const network = await readFile(cache, 'utf8');
  assert.ok(
    /^- \[ \] \*\*Priced installation\.\*\*/m.test(network),
    'a local validator cannot authorize production',
  );
  const lab = await readFile(
    new URL('managed-channel-lab.md', release),
    'utf8',
  );
  assert.ok(lab.includes("gh api --hostname github.com user --jq '.id' |"));
  assert.ok(lab.includes('node --import tsx ' + rehearsal));
});

void test('a duplicate or an unevidenced Gateway case cannot stand in for a missing proof', async () => {
  const rollout = await readFile(release, 'utf8');
  const ids = entries(rollout).map(({ id }) => id);
  const local = ids.map((id) => '- [ ] **' + id + '** Pending.').join('\n');
  await validate(local, rollout);
  await assert.rejects(
    validate(local.replace('[ ]', '[x]'), rollout),
    /needs executable evidence/,
  );
  await assert.rejects(
    validate(local.replace(ids[0]!, ids[1]!), rollout),
    /match release cases/,
  );
});

void test('the isolated campaign lab preserves the requested browser and access modes', async () => {
  const guide = await readFile(
    new URL('managed-channel-lab.md', release),
    'utf8',
  );
  const environment = guide.match(
    /lab_test\(\) \{\s+env -i (.*?)node --import tsx/s,
  );
  assert.ok(environment);
  for (const name of [
    'GYBLOS_LAB_GATEWAY_BROWSER',
    'GYBLOS_LAB_GATEWAY_ACCESS',
  ]) {
    assert.ok(environment[1]!.includes(name + '="${' + name + ':-'), name);
  }
  assert.match(
    guide,
    /GYBLOS_LAB_GATEWAY_BROWSER=1 lab_test tests\/lab\/gateway-credits-local\.ts/,
  );
});
