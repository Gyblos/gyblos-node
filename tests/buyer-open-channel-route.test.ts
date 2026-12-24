import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import { ENGINE_DONE_REASONS, P2P_ROLES } from '@gyblos/protocol/constants';

import { answers } from './support/buyer-init';
import { freeSellerFixture } from './support/free-seller';

async function freeRoute({ session = true, gap = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'gyb-open-channel-'));
  try {
    const fixture = await freeSellerFixture();
    const request = await fixture.request();
    const config = buildBuyerInit({
      ...answers(),
      sellerNodeId: '',
      sellerOwner: '',
    });
    const target = import.meta.resolve('@gyblos/buyer/quote-startup');
    const role = {
      role: P2P_ROLES.BUYER,
      buyer: request.quote.offer.buyer,
      mint: config.request.asset,
    };
    const program = `import assert from 'node:assert/strict';
      import {registerHooks} from 'node:module';
      globalThis.probe={selections:[],executions:0,payments:0,events:[]};
      globalThis.winner=${JSON.stringify({ nodeId: request.quote.offer.nodeId, quote: request.quote })};
      const {FreeBuyerError}=await import(new URL('./free-chat-error.ts',${JSON.stringify(target)}).href);
      globalThis.select=(options,request,route)=>{
        globalThis.probe.selections.push({request,route});
        if (${gap} && globalThis.probe.selections.length===1) {
          options.renewal.reading().unlisted();
          throw new FreeBuyerError('${FREE_BUYER_CODES.UNAVAILABLE}');
        }
        return globalThis.winner;
      };
      const sources={
        './free-selection': "export async function selectWinner(prepared,options,excluded,signal,request,route){return globalThis.select(options,request,route)}",
        './free-execution': "export function unfitOutcome(error){return error} export async function executeSelectedBuyerFree(){globalThis.probe.executions++;return {text:'synthetic',usage:{inputTokens:1,outputTokens:1},finishReason:'${ENGINE_DONE_REASONS.STOP}'}}",
        './session-requirements': "export function endpointToken(){return undefined} export function checkDesktopPool(){throw Error('unexpected channel check')} export function checkPaidSellerRequest(){throw Error('unexpected paid check')} export function payments(){globalThis.probe.payments++;throw Error('unexpected payments')} export function tokenizer(){throw Error('unexpected tokenizer')}",
        '@gyblos/node/buyer-chain': "export async function buyerPaymentsUnresolved(){return false} export function buyerChainPayments(){globalThis.probe.payments++;throw Error('unexpected chain')}"
      };
      registerHooks({resolve(name,context,next){
        const source=[${JSON.stringify(target)},new URL('./session-startup.ts',${JSON.stringify(target)}).href,new URL('./session-startup-ports.ts',${JSON.stringify(target)}).href,new URL('./session-seller-choice.ts',${JSON.stringify(target)}).href,new URL('./session-free.ts',${JSON.stringify(target)}).href].includes(context.parentURL)?sources[name]:undefined;
        return source?{url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true}:next(name,context);
      }});
      const {quoteBuyerExecution}=await import('@gyblos/buyer/quote-startup');
      const runtime=await quoteBuyerExecution({})({
        prepared:{config:${JSON.stringify(session ? config : { ...config, session: undefined })},identity:{}},role:${JSON.stringify(role)},
        dependencies:{telemetry:{
          sink:{emit(event){globalThis.probe.events.push(event.type)}},
          buyerNodeId:${JSON.stringify(request.quote.offer.buyerNodeId)},
          selection:${JSON.stringify(request.input.selection)},
        }},endpoint:{},relayOnly:false,
      });
      try {
        const result=await runtime.execute(${JSON.stringify(request.input)},new AbortController().signal);
        assert.equal(result.text,'synthetic');
        assert.equal(result.execution,'free');
        const selected=globalThis.probe.selections.at(-1);
        assert.equal(selected.route?.open,true);
        assert.equal(selected.request.maxAtomic,'0');
        assert.equal(globalThis.probe.executions,1);
        assert.equal(globalThis.probe.payments,0);
        assert.deepEqual(globalThis.probe.events,[]);
      } finally {await runtime.close()}
      console.log(JSON.stringify({selections:globalThis.probe.selections.length,executions:globalThis.probe.executions,payments:globalThis.probe.payments}));`;
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', program],
      {
        cwd: new URL('..', import.meta.url),
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          GYBLOS_HOME: join(root, 'home'),
        },
      },
    );
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout) as unknown;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void test('a free candidate on the default channel-policy runtime selects on the open route', async () => {
  assert.deepEqual(await freeRoute(), {
    selections: 1,
    executions: 1,
    payments: 0,
  });
});

for (const session of [true, false])
  void test(`a request refused while its seller is unlisted selects once more ${session ? 'with' : 'without'} a channel policy`, async () => {
    assert.deepEqual(await freeRoute({ session, gap: true }), {
      selections: 2,
      executions: 1,
      payments: 0,
    });
  });
