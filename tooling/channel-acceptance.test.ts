import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { channelScope, evidence, findingIds } from './channel-evidence';

const path = 'docs/channel-acceptance.md';
const groups = { C: 7, F: 7, R: 5, G: 4, T: 3 };
const expected = Object.entries(groups).flatMap(([group, size]) =>
  Array.from({ length: size }, (_, i) => group + '0' + String(i + 1)),
);
const documentText = readFileSync(path, 'utf8');

void test('the shared validator workload passes the pinned model store into the isolated llama.cpp process', () => {
  const guide = readFileSync('docs/managed-channel-lab.md', 'utf8');
  const command =
    /shared_workload\(\) \{\s*env -i ([^}]+)tests\/lab\/gateway-scale\.ts/.exec(
      guide,
    );
  assert.ok(command);
  assert.ok(command[1]?.includes('OLLAMA_MODELS="$OLLAMA_MODELS"'));
  assert.ok(
    guide.includes(
      'shared_workload GYBLOS_LAB_SCALE_ENGINE=llama.cpp GYBLOS_LAB_SCALE_VALIDATOR=1',
    ),
  );
});

function cases(text: string) {
  const rows = new Map<string, string>();
  for (const match of text.matchAll(
    /^- \[([ x])\] \*\*([A-Z]\d{2})\*\* (\w+)\.[^\n]*(?:\n  [^\n]+)*/gm,
  )) {
    const [body, box, id, status] = match;
    assert.ok(body && id && status);
    assert.ok(!rows.has(id), 'Duplicate ' + id);
    assert.ok(['Verified', 'Partial', 'Open'].includes(status), id);
    assert.equal(
      box === 'x',
      status === 'Verified',
      id + ' status and checkbox disagree',
    );
    if (status !== 'Open')
      assert.ok(evidence(body).length, id + ' needs executable evidence');
    rows.set(id, body.replace(/\s+/g, ' '));
  }
  assert.deepEqual([...rows.keys()], expected);
  return rows;
}

function checkChanges(before: string, after: string, files: string[]) {
  const preserved = new Set(findingIds(after));
  for (const id of findingIds(before))
    assert.ok(preserved.has(id), 'Missing finding ' + id);
  const previous = cases(before);
  const current = cases(after);
  for (const file of files) {
    const linked = expected.filter(
      (id) =>
        evidence(previous.get(id)!).includes(file) ||
        evidence(current.get(id)!).includes(file),
    );
    const related = linked.length
      ? linked
      : expected.filter((id) => channelScope(file).includes(id.charAt(0)));
    if (related.length)
      assert.ok(
        related.some((id) => previous.get(id) !== current.get(id)),
        'Update ' + path + ' for ' + file + ' (' + related.join(', ') + ')',
      );
  }
}

function validateEvidence(text: string) {
  for (const [id, body] of cases(text)) {
    if (body.startsWith('- [x]'))
      assert.ok(
        evidence(body).some((file) =>
          new RegExp('test\\(\\s*[\'"]' + id + ' ').test(
            readFileSync(file, 'utf8'),
          ),
        ),
        id + ' needs a named acceptance test',
      );
    for (const file of evidence(body)) {
      assert.match(
        readFileSync(file, 'utf8'),
        /\btest\(/,
        id + ' needs a test in ' + file,
      );
    }
  }
}
void test('the repository tracks all 26 channel acceptance cases with executable evidence', () => {
  validateEvidence(documentText);
  const linked = evidence(cases(documentText).get('T01')!);
  for (const suffix of ['-answers', '-deposit', ''])
    assert.ok(linked.includes(`tests/lab/desktop-journey${suffix}.test.ts`));
});
void test('checking a case requires an explicitly named test', () => {
  const unproven = documentText.replace(
    /^- .*?\*\*F01\*\*[^\n]*(?:\n  [^\n]+)*/m,
    '- [x] **F01** Verified. [Unrelated](../tests/seller-capacity.test.ts)',
  );
  assert.throws(() => validateEvidence(unproven), /F01 needs a named/);
});
void test('covered changes update the acceptance record relative to the review base', () => {
  const base = process.env.CHANNEL_BASE_SHA || 'HEAD';
  assert.match(base, /^(?:HEAD|[a-f0-9]{40})$/);
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8' });
  const files = git('diff', '--no-renames', '--name-only', '-z', base, '--')
    .split('\0')
    .filter(Boolean);
  if (base === 'HEAD')
    files.push(
      ...git(
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        'packages',
        'apps',
        'tests',
      )
        .split('\0')
        .filter(Boolean),
    );
  if (!git('ls-tree', '--name-only', base, '--', path).trim()) return;
  checkChanges(git('show', base + ':' + path), documentText, files);
});
void test('a changed introduction or unrelated case cannot cover a financial change', () => {
  const before = documentText;
  const files = ['packages/payments-upto/src/batch-block-buyer.ts'];
  assert.throws(
    () => checkChanges(before, before + '\nMore context', files),
    /Update/,
  );
  const edit = (id: string) =>
    before.replace(/^- .*$/gm, (line) =>
      line.includes('**' + id + '**') ? line + ' More' : line,
    );
  assert.throws(() => checkChanges(before, edit('G01'), files), /Update/);
  checkChanges(before, edit('R01'), files);
  checkChanges(before, before, ['apps/explorer/src/index.ts']);
});
void test('changed evidence requires its own case and duplicate IDs cannot replace missing cases', () => {
  assert.throws(
    () =>
      checkChanges(documentText, documentText, [
        'tests/channel-acceptance.test.ts',
      ]),
    /Update/,
  );
  assert.throws(
    () => cases(documentText.replace('**F02**', '**F01**')),
    /Duplicate/,
  );
  assert.throws(
    () =>
      cases(
        documentText.replace(/^- \[([ x])\]/m, (_, box) =>
          box === 'x' ? '- [ ]' : '- [x]',
        ),
      ),
    /disagree/,
  );
});
const guardedEvidence = [
  'packages/payments-upto/src/constants.ts',
  'apps/gateway/src/merchant/batch.ts',
  'apps/gateway/src/merchant/batch-constants.ts',
  'apps/gateway/src/merchant/batch-manifest.ts',
  'apps/gateway/src/merchant/batch-operations.ts',
  'apps/gateway/src/merchant/purchase.ts',
  'apps/gateway/src/merchant/runtime-session.ts',
  'apps/gateway/src/merchant/settle.ts',
  'packages/node/src/merchant-backend.ts',
  'packages/protocol/src/sessions/merchant.ts',
  'packages/protocol/src/sessions/constants.ts',
  'packages/protocol/src/receipt-upload-parser.ts',
  'packages/protocol/src/receipt-upload-types.ts',
  'packages/protocol/src/receipt-upload/constants.ts',
  'packages/protocol/src/receipt-upload-v2.ts',
  'packages/protocol/src/control-requests.ts',
  'packages/protocol/src/session-blocks.ts',
  'packages/protocol/vectors/session-window-v7.json',
  'packages/protocol/src/receipt-v3.ts',
  'packages/protocol/src/receipt-v3/constants.ts',
  'packages/node/src/receipt-upload-window.ts',
  'tests/receipt-v3.test.ts',
  'tests/receipt-v3-delivery.test.ts',
  'tests/receipt-v3-intervals.test.ts',
  'tests/lab/gateway-scale.ts',
  'tests/lab/gateway-route-benchmark.ts',
  'tests/lab/gateway-route-sample.ts',
  'tests/gateway-analytics-funding.test.ts',
  'tests/analytics-cache-reconciliation.test.ts',
  'tests/analytics-interleaved.test.ts',
  'tests/gateway-native-release.test.ts',
  'tests/buyer-managed-release.test.ts',
  'tests/buyer-managed-undelivered.test.ts',
  'packages/node/src/managed-delivery.ts',
  'tests/lab/gateway-scale-metrics.ts',
  'tests/lab/gateway-scale-engine.ts',
  'tests/analytics-economy.test.ts',
  'tests/analytics-network-funding.test.ts',
  'apps/gateway/src/edge/economy.ts',
  'apps/gateway/src/edge/welcome.ts',
  'apps/gateway/src/merchant/receipt.ts',
  'apps/gateway/src/merchant/journal-store.ts',
  'tests/gateway-merchant-cache.test.ts',
  'tooling/analytics-reconciliation/evidence.ts',
  'apps/gateway/src/edge/settlement.ts',
  'packages/buyer/src/session-startup.ts',
  'packages/buyer/src/session-prepare.ts',
  'packages/buyer/src/paid-stop.ts',
  'packages/buyer/src/managed-chat.ts',
  'packages/buyer/src/api-key-execution.ts',
  'packages/node/src/managed-receipt.ts',
  'apps/gateway/src/edge/recheck.ts',
  'apps/gateway/src/edge/clients.ts',
  'apps/gateway/src/messages-input.ts',
  'apps/gateway/src/responses.ts',
  'apps/gateway/src/compat-sse.ts',
  'apps/gateway/src/host/catalog.ts',
  'apps/gateway/src/host/execute.ts',
  'tests/gateway-clients.test.ts',
  'tests/lab/gateway-coding-clients.ts',
  'tests/support/gateway-client-loopback.ts',
  'tests/support/gateway-coding-clients.ts',
  'tests/lab/gateway-agent-engine.ts',
  'packages/buyer/src/model-routes.ts',
  'packages/buyer/src/queued-cancellation.ts',
  'packages/node/src/buyer-routing-queue.ts',
  'packages/transport-iroh/src/peer-connections.ts',
  'lab/harness/src/acceptance/receipt-native.ts',
  'tests/gateway-buyer-transport.test.ts',
  'tests/gateway-free-transport.test.ts',
  'tests/lab/model-switch-session.ts',
  'packages/node/src/peer.ts',
  'packages/buyer/src/discovery-routes.ts',
  'packages/buyer/src/session-destination.ts',
  'packages/transport-https/src/stream.ts',
  'packages/protocol/src/https-route.ts',
  'tests/transport-auto-recovery.test.ts',
  'tests/https-payment-recovery.test.ts',
  'apps/gateway/src/edge/inference.ts',
  'apps/gateway/src/managed-pricing.ts',
  'apps/gateway/src/host/managed.ts',
  'tests/lab/channel-validator-ports.ts',
  'tests/lab/gateway-browser-fixture.ts',
  'tests/lab/managed-channel-session.ts',
  'tests/lab/gateway-managed-workerd.ts',
  'tests/lab/managed-channel-invoice.ts',
  'tests/lab/managed-channel-packaged.ts',
  'tests/lab/managed-channel-receipts.ts',
  'tests/support/free-receipts.ts',
  'tests/gateway-channel-routing.test.ts',
  'tests/session-blocks-cache.test.ts',
  'tests/lab/multiplychain-local.ts',
  'lab/tools/gyblos-benchmark-receipts.ts',
  'packages/protocol/src/batch-channel-request.ts',
  'packages/protocol/src/batch-channel-types.ts',
  'packages/protocol/src/payment-session.ts',
  'packages/node/src/buyer-api-key-state.ts',
  'packages/node/src/stopped-generation.ts',
  'packages/node/src/seller-channel-diagnostics.ts',
  'tests/seller-execution-phase.test.ts',
  'tests/seller-engine-failure-diagnostics.test.ts',
  'tests/lab/channel-pressure.ts',
  'tests/lab/channel-execution-failures.ts',
  'tests/batch-window-admission.test.ts',
  'packages/node/src/batch-block-writer.ts',
  'packages/core/src/session-input.ts',
  'tests/session-window-tools.test.ts',
  'tests/channel-folded-window.test.ts',
  'tests/support/batch-iroh-offer.ts',
  'tests/support/batch-session.ts',
  'tests/session-pool-burst.test.ts',
  'tests/lab/channel-resident-pool.ts',
  'tests/lab/channel-resident-proof.ts',
  'tests/support/recharging-pool.ts',
  'tests/support/cli-e2e-endpoint.ts',
  'tests/buyer-channel-recharge.test.ts',
  'tests/session-top-up-wire.test.ts',
  'packages/node/src/seller-long-requests.ts',
  'packages/transport-iroh/src/admission.ts',
  'packages/protocol/src/session-block-ports.ts',
  'apps/gateway/src/edge/holds.ts',
  'apps/gateway/src/edge/shared.ts',
  'packages/core/src/control-options.ts',
  'packages/buyer/src/session-requirements.ts',
  'packages/node/src/seller-offer.ts',
  'tests/lab/gateway-credits-local.ts',
  'tests/lab/gateway-workerd.ts',
  'tests/lab/gateway-workerd-client.ts',
  'tests/lab/gateway-workerd-runtime.ts',
  'tests/lab/gateway-workerd-pool.ts',
  'tests/lab/gateway-ollama-pool.ts',
  'tests/support/gateway-seller.ts',
  'tests/gateway-native.test.ts',
  'tests/gateway-native-capacity.test.ts',
  'tests/gateway-native-listing.test.ts',
  'tests/gateway-stream-disconnect.test.ts',
  'tests/lab/seller-session-profiles-native.test.ts',
  'packages/node/src/seller-sessions.ts',
  'tests/buyer-window-compatibility.test.ts',
  'tests/control-window-negotiation.test.ts',
  'tests/session-pool-handoff.test.ts',
  'tests/support/desktop-release-main.ts',
  'tests/support/channel-release-pool.ts',
  'tests/support/channel-reader-cli.ts',
  'tests/support/channel-reader-desktop.ts',
  'tests/lab/channel-cli-reader.ts',
  'tests/lab/channel-desktop-reader.ts',
  'tests/lab/gateway-engine-transports.ts',
  'tests/support/desktop-journey-screen.ts',
  'tests/support/desktop-journey-chat.ts',
  'tests/support/desktop-journey-main.ts',
  'tests/support/desktop-journey-constants.ts',
  'tests/support/desktop-journey-steps.ts',
  'packages/node/src/receipt-seller.ts',
];

void test('shared buyer, transport, protocol and managed ledger changes need channel evidence', () => {
  assert.equal(new Set(guardedEvidence).size, guardedEvidence.length);
  for (const file of guardedEvidence) {
    assert.throws(
      () => checkChanges(documentText, documentText, [file]),
      /Update/,
      file,
    );
  }
});

function phaseReview(text: string) {
  const findings = [
    ...text.matchAll(
      /^\|\s*(H\d{2,})\s*\|\s*([1-4])\s*\|\s*(Resolved|Open|Partial)\s*\|\s*([CFRTG]\d{2})\s*\|\s*([^|\n]+)\|$/gm,
    ),
  ];
  assert.ok(findings.length >= 87, 'Missing findings');
  const status = cases(text);
  for (const [index, entry] of findings.entries()) {
    const [, id, phase, state, proof, note] = entry;
    assert.equal(id, 'H' + String(index + 1).padStart(2, '0'));
    assert.ok(proof && status.has(proof) && note?.trim(), id);
    if (state !== 'Resolved')
      assert.ok(
        !text.includes('### Phase ' + phase + ' — Complete'),
        'Unresolved ' + id,
      );
  }
  const phases = [
    ...text.matchAll(/^### Phase ([1-4]) — (Active|Waiting|Complete)$/gm),
  ];
  assert.deepEqual(
    phases.map((p) => p[1]),
    ['1', '2', '3', '4'],
  );
  let active = false;
  for (const [, id, state] of phases) {
    assert.equal(
      state,
      active ? 'Waiting' : state === 'Complete' ? 'Complete' : 'Active',
    );
    if (state !== 'Complete') active = true;
    else
      for (const proof of [
        ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'F03', 'F04', 'F05'],
        ['F01', 'F02', 'F06', 'F07', 'R01', 'R02', 'R03', 'R04', 'R05'],
        ['T01', 'T02', 'T03'],
        ['G01', 'G02', 'G03', 'G04'],
      ][Number(id) - 1]!)
        assert.ok(status.get(proof)?.startsWith('- [x]'), proof);
  }
}
void test('removing the last finding still fails even when the remaining sequence has no gaps', () => {
  const last = [...documentText.matchAll(/^\| H\d+\s+\|.*$/gm)].at(-1)?.[0];
  assert.ok(last);
  assert.throws(
    () => checkChanges(documentText, documentText.replace(last, ''), []),
    /Missing finding/,
  );
});
void test('a phase cannot close over an unresolved finding or an incomplete prerequisite', () => {
  phaseReview(documentText);
  assert.throws(() => phaseReview(documentText.replace('H01', 'H02')));
  assert.throws(
    () => phaseReview(documentText.replace(/^\| H87 .*$/m, '')),
    /Missing findings|H87/,
  );
  const incomplete = documentText
    .replace('### Phase 1 — Active', '### Phase 1 — Complete')
    .replace(/H01\s*\|\s*1\s*\|\s*Resolved/, 'H01 | 1 | Open');
  assert.throws(() => phaseReview(incomplete));
});
