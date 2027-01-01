export function evidence(row: string) {
  return [...row.matchAll(/\]\(\.\.\/(tests\/[\w/-]+(?:\.test)?\.ts)\)/g)].map(
    (match) => match[1]!,
  );
}

export function findingIds(text: string) {
  return [...text.matchAll(/^\|\s*(H\d{2,})\s*\|/gm)].map((entry) => entry[1]!);
}

const checks = [
  [
    'F',
    /^packages\/protocol\/src\/(?:receipt-v3|receipt-channel|receipt-upload|paid-receipt-signatures)\b/,
    'packages/node/src/receipt-upload-window.ts',
    /^tests\/receipt-v3\b/,
  ],
  [
    'G',
    /^tooling\/analytics-reconciliation\//,
    'packages/node/src/merchant-backend.ts',
    'packages/protocol/src/sessions/merchant.ts',
    /^apps\/gateway\/src\/merchant\//,
    /^tests\/(?:lab\/gateway-(?:scale|route-)|analytics-(?:cache-reconciliation|economy|interleaved|network-funding|settlement|reconciliation)|gateway-(?:analytics|merchant)-)/,
    /^apps\/gateway\/src\/(?:edge\/(?:settlement|performance|economy|welcome)|reconciliation)\.ts$/,
  ],
  [
    'G',
    'packages/node/src/receipt-seller.ts',
    /^apps\/gateway\/src\/(?:edge\/clients|host\/(?:catalog|execute)|messages|responses|compat-sse)\b/,
    /^tests\/(?:lab\/gateway-(?:coding-clients|agent-engine|engine-transports)|support\/gateway-(?:coding-clients|client-loopback)|(?:support\/)?gateway-(?:clients|responses|messages|(?:buyer|free|seller|https)-transport|https-host))\b/,
  ],
  [
    'T',
    'lab/harness/src/acceptance/receipt-native.ts',
    'tests/support/desktop-journey-steps.ts',
    'packages/transport-iroh/src/peer-connections.ts',
    /^packages\/(?:transport-https\/src\/|(?:node\/src\/peer|buyer\/src\/(?:discovery-route|session-destination)|protocol\/src\/https-route))/,
    /^tests\/(?:support\/desktop-(?:release-main|journey-(?:screen|billing|endpoint|app|chat|main|constants|unintended|report))|(?:lab|support)\/(?:model-switch|peer-latency)|(?:support\/)?(?:https-|transport-auto-recovery))/,
  ],
  [
    'C',
    'tests/support/batch-iroh-offer.ts',
    'packages/node/src/seller-channel-diagnostics.ts',
    'tests/seller-execution-phase.test.ts',
    'tests/seller-engine-failure-diagnostics.test.ts',
    'tests/support/batch-session.ts',
    'tests/session-pool-burst.test.ts',
  ],
  [
    'G',
    'tests/support/free-receipts.ts',
    /^apps\/gateway\/src\/(?:.*\/)?(?:holds|pool|shared|broker|receipts|buyer|channels?|inference|recheck|store|managed|usage)\b/,
    /^packages\/(?:buyer\/src\/(?:api-key-execution|managed-|paid-execution)|node\/src\/managed-(?:receipt|delivery))/,
    /^tests\/(?:lab\/(?:managed-channel-|gateway-(?:browser-fixture|public-browser|managed-workerd|cache-view|credits-local|workerd))|support\/gateway-seller\.ts|gateway-(?:channel-|native\b|stream-disconnect\b|managed-|cache-)|buyer-managed-(?:receipt|release|undelivered))/,
  ],
  [
    'T',
    /^(?:(?:lab\/tools|tests\/lab)\/gyblos-benchmark-|tests\/lab\/(?:multiplychain-local|seller-session-profiles-native))/,
  ],
  [
    'FR',
    'packages/payments-upto/src/constants.ts',
    'packages/protocol/src/sessions/constants.ts',
    /^packages\/payments-upto\/src\/batch-(?:block|pool|session|seller|request-review)/,
  ],
  [
    'T',
    'packages/protocol/vectors/session-window-v7.json',
    /^packages\/(?:protocol\/src\/(?:control-requests|session-blocks|batch\/blocks|batch-channel-(?:request|response|types)|payment-session|session-block-|offer-v2-parser|control-types)|core\/src\/(?:control-quotes|control-options|session-input)|transport-(?:iroh|https)\/src\/(?:batch-|endpoint|iroh-server|admission|control-io|iroh-connection|limiter))/,
  ],
  [
    'CFRT',
    'packages/buyer/src/session-prepare.ts',
    /^packages\/(?:buyer\/src\/(?:question-line|queued-cancellation|model-routes|paid-stop|free-(?:http|startup)|chat-route-input|channel-(?:eligibility|pool-request|recharge)|session-(?:routing|startup|requirements))|config\/src\/batch-session|node\/src\/(?:node-config-limits|session-backend|stopped-generation|batch-|buyer-(?:api-key|channel|pool|session|routing|declined-request)|control-startup|prepared-channel|seller(?:\.ts|-(?:transport|session|offer|long-requests))|session-pool))/,
  ],
  [
    'CFRT',
    /^tests\/(?:lab\/channel-|support\/(?:channel-|cli-e2e-(?:setup|endpoint)|recharging-pool)|batch-.*window|batch-endpoint|buyer-channel-recharge|buyer-window-compatibility|control-window-negotiation|session-top-up-wire|session-pool-(?:window|handoff)|session-blocks-cache|session-window-tools|paid-session-receipts|channel-(?:writer-window|acceptance|pressure|cold|budget|folded-window|ownership|recovery|drain|completion|slow-receipt|recharge))/,
  ],
] as const;

export function channelScope(file: string) {
  for (const [cases, ...paths] of checks)
    if (
      paths.some((path) =>
        typeof path === 'string' ? path === file : path.test(file),
      )
    )
      return cases;
  return '';
}
