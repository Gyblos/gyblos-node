import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const path = 'docs/channel-acceptance.md';
const groups = { C: 7, F: 7, R: 5, G: 4, T: 3 };
const expected = Object.entries(groups).flatMap(([group, size]) =>
  Array.from({ length: size }, (_, i) => group + '0' + String(i + 1)),
);
const documentText = readFileSync(path, 'utf8');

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

function evidence(row: string) {
  return [...row.matchAll(/\]\(\.\.\/(tests\/[\w/-]+(?:\.test)?\.ts)\)/g)].map(
    (match) => match[1]!,
  );
}

function scope(file: string) {
  if (
    /^packages\/protocol\/src\/(?:receipt-v3|receipt-channel|paid-receipt-signatures)\b/.test(
      file,
    ) ||
    file === 'packages/node/src/receipt-upload-window.ts' ||
    /^tests\/receipt-v3\b/.test(file)
  )
    return 'F';
  if (
    /^tooling\/analytics-reconciliation\//.test(file) ||
    /^tests\/(?:lab\/gateway-(?:scale|route-)|analytics-(?:cache-reconciliation|interleaved|settlement|reconciliation)|gateway-analytics-)/.test(
      file,
    ) ||
    /^apps\/gateway\/src\/(?:edge\/(?:settlement|performance)|reconciliation)\.ts$/.test(
      file,
    )
  )
    return 'G';
  if (
    file === 'packages/node/src/receipt-seller.ts' ||
    /^apps\/gateway\/src\/(?:edge\/clients|host\/catalog|messages|responses|compat-sse)\b/.test(
      file,
    ) ||
    /^tests\/(?:lab\/gateway-(?:coding-clients|agent-engine|engine-transports)|support\/gateway-(?:coding-clients|client-loopback)|(?:support\/)?gateway-(?:clients|responses|messages|(?:buyer|free|seller|https)-transport|https-host))\b/.test(
      file,
    )
  )
    return 'G';
  if (
    file === 'lab/harness/src/acceptance/receipt-native.ts' ||
    file === 'packages/transport-iroh/src/peer-connections.ts' ||
    /^packages\/(?:transport-https\/src\/|(?:node\/src\/peer|buyer\/src\/(?:discovery-route|session-destination)|protocol\/src\/https-route))/.test(
      file,
    ) ||
    /^tests\/(?:support\/desktop-(?:release-main|journey-(?:screen|billing|endpoint|app))|(?:lab|support)\/(?:model-switch|peer-latency)|(?:support\/)?(?:https-|transport-auto-recovery))/.test(
      file,
    )
  )
    return 'T';
  if (
    file === 'tests/support/batch-iroh-offer.ts' ||
    file === 'packages/node/src/seller-channel-diagnostics.ts' ||
    file === 'tests/seller-execution-phase.test.ts' ||
    file === 'tests/seller-engine-failure-diagnostics.test.ts' ||
    file === 'tests/support/batch-session.ts' ||
    file === 'tests/session-pool-burst.test.ts'
  )
    return 'C';
  if (
    file === 'packages/node/src/receipt-seller.ts' ||
    /^apps\/gateway\/src\/(?:.*\/)?(?:holds|pool|shared|broker|receipts|buyer|channels?|inference|recheck|store|managed|usage)\b/.test(
      file,
    ) ||
    /^packages\/(?:buyer\/src\/(?:api-key-execution|managed-|paid-execution)|node\/src\/managed-receipt)/.test(
      file,
    ) ||
    /^tests\/(?:lab\/(?:managed-channel-|gateway-cache-view|gateway-credits-local|gateway-workerd)|support\/gateway-seller\.ts|gateway-(?:channel-|native\b|stream-disconnect\b|managed-|cache-)|buyer-managed-(?:receipt|release))/.test(
      file,
    )
  )
    return 'G';
  if (
    /^(?:(?:lab\/tools|tests\/lab)\/gyblos-benchmark-|tests\/lab\/(?:multiplychain-local|seller-session-profiles-native))/.test(
      file,
    )
  )
    return 'T';
  if (
    /^packages\/payments-upto\/src\/batch-(?:block|pool|session|seller|request-review)/.test(
      file,
    )
  )
    return 'FR';
  if (
    /^packages\/(?:protocol\/src\/(?:batch\/blocks|batch-channel-(?:request|response|types)|payment-session|session-block-|offer-v2-parser|control-types)|core\/src\/(?:control-quotes|control-options|session-input)|transport-(?:iroh|https)\/src\/(?:batch-|endpoint|iroh-server|admission|control-io|iroh-connection|limiter))/.test(
      file,
    )
  )
    return 'T';
  if (
    /^packages\/(?:buyer\/src\/(?:question-line|queued-cancellation|model-routes|paid-stop|free-(?:http|startup)|chat-route-input|channel-(?:eligibility|pool-request|recharge)|session-(?:routing|startup|requirements))|config\/src\/batch-session|node\/src\/(?:node-config-limits|session-backend|stopped-generation|batch-|buyer-(?:api-key|channel|pool|session|routing|declined-request)|control-startup|prepared-channel|seller(?:\.ts|-(?:transport|session|offer|long-requests))|session-pool))/.test(
      file,
    )
  )
    return 'CFRT';
  if (
    /^tests\/(?:lab\/channel-|support\/(?:channel-|cli-e2e-(?:setup|endpoint)|recharging-pool)|batch-.*window|batch-endpoint|buyer-channel-recharge|buyer-window-compatibility|control-window-negotiation|session-top-up-wire|session-pool-(?:window|handoff)|session-blocks-cache|session-window-tools|paid-session-receipts|channel-(?:writer-window|acceptance|pressure|cold|budget|folded-window|ownership|recovery|drain|completion|slow-receipt|recharge))/.test(
      file,
    )
  )
    return 'CFRT';
  return '';
}

function checkChanges(before: string, after: string, files: string[]) {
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
      : expected.filter((id) => scope(file).includes(id.charAt(0)));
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
  'tests/lab/gateway-scale-metrics.ts',
  'tooling/analytics-reconciliation/evidence.ts',
  'apps/gateway/src/edge/settlement.ts',
  'packages/buyer/src/session-startup.ts',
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
  'tests/lab/managed-channel-session.ts',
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
  'tests/support/gateway-seller.ts',
  'tests/gateway-native.test.ts',
  'tests/gateway-native-listing.test.ts',
  'tests/gateway-stream-disconnect.test.ts',
  'tests/lab/seller-session-profiles-native.test.ts',
  'packages/node/src/seller-sessions.ts',
  'tests/buyer-window-compatibility.test.ts',
  'tests/control-window-negotiation.test.ts',
  'tests/session-pool-handoff.test.ts',
  'tests/support/desktop-release-main.ts',
  'tests/support/channel-release-pool.ts',
  'tests/lab/channel-desktop-reader.ts',
  'tests/lab/gateway-engine-transports.ts',
  'tests/support/desktop-journey-screen.ts',
  'packages/node/src/receipt-seller.ts',
];

void test('shared buyer, transport, protocol and managed ledger changes need channel evidence', () => {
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
