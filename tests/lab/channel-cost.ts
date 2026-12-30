import { registerHooks } from 'node:module';

import ts from 'typescript';

import { costs } from './channel-cost-samples';

type Sync = Parameters<typeof costs.sync>[0];
type Async = Parameters<typeof costs.async>[0];
type Target = [Sync] | [Async, Async | undefined];

function targets(
  path: string,
  source: string,
): Record<string, Target> | undefined {
  if (path.endsWith('/packages/payments-upto/src/batch-session-store.ts'))
    return {
      structuredClone: ['clone'],
      parseRecord: ['validate'],
      serializeJournal: ['serialize'],
      preparePublication: ['prepare'],
      writePrivateFile: ['publish', undefined],
      'lock.verify': ['lock', undefined],
    };
  if (path.endsWith('/packages/payments-upto/src/batch-block-operations.ts'))
    return { structuredClone: ['clone'] };
  if (
    path.endsWith('/packages/payments-upto/src/batch-session-reservations.ts')
  )
    return { 'store.commitHolds': ['holdPublish', undefined] };
  if (path.endsWith('/packages/payments-upto/src/batch-session-common.ts'))
    return { windowJournalBytes: ['budget'] };
  if (path.endsWith('/packages/payments-upto/src/batch-block-buyer.ts'))
    return { signBatchVoucher: ['sign', undefined] };
  if (path.endsWith('/packages/payments-upto/src/batch-block-seller.ts'))
    return { 'context.facilitator.verify': ['verify', undefined] };
  if (path.endsWith('/packages/runtime/src/private-file.ts'))
    return {
      'file.writeFile': ['write', 'publish'],
      'file.sync': ['fileSync', 'publish'],
      rename: ['rename', 'publish'],
      'parent.sync': ['dirSync', 'publish'],
    };
  if (path.endsWith('/@solana/keys/dist/index.node.mjs'))
    return { 'crypto.subtle.sign': ['edSign', 'sign'] };
  if (
    path.includes('/@x402/svm/dist/esm/') &&
    source.includes('function verifyVoucherSignature(')
  )
    return { 'crypto.subtle.verify': ['edVerify', 'verify'] };
  if (
    path.endsWith('/@x402/svm/dist/esm/batch-settlement/facilitator/index.mjs')
  )
    return { 'this.signer.getAccountInfo': ['channel', 'verify'] };
}

costs.enabled = true;
const samples = new URL('./channel-cost-samples.ts', import.meta.url).href;
const hooks = registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (result.format !== 'module' || !result.source) return result;
    const source = String(result.source);
    const match = targets(new URL(url).pathname, source);
    if (!match) return result;
    const file = ts.createSourceFile(
      url,
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    const edits: { start: number; end: number; text: string }[] = [];
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = callee.getText(file);
        const target = Object.hasOwn(match!, name) ? match![name] : undefined;
        if (target) {
          const bound = ts.isPropertyAccessExpression(callee)
            ? name + '.bind(' + callee.expression.getText(file) + ')'
            : name;
          const phase =
            target[0] === 'channel' &&
            node.arguments[0]?.getText(file) === 'requirements.asset'
              ? 'mint'
              : target[0];
          const mode = target.length === 1 ? 'sync' : 'async';
          const parent = target[1] ? ', ' + JSON.stringify(target[1]) : '';
          edits.push({
            start: callee.getStart(file),
            end: callee.end,
            text:
              '__channelCosts.' +
              mode +
              '(' +
              JSON.stringify(phase) +
              ',' +
              bound +
              parent +
              ')',
          });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    let code = source;
    for (const { start, end, text } of edits.reverse())
      code = code.slice(0, start) + text + code.slice(end);
    return {
      ...result,
      source:
        'import { costs as __channelCosts } from ' +
        JSON.stringify(samples) +
        ';' +
        code,
    };
  },
});
try {
  await import('./channel-benchmark');
} finally {
  hooks.deregister();
}
