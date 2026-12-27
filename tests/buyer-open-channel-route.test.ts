import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { before } from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import { ENGINE_DONE_REASONS, P2P_ROLES } from '@gyblos/protocol/constants';

import { answers } from './support/buyer-init';
import { freeSellerFixture } from './support/free-seller';

async function freeRoutes(): Promise<readonly unknown[]> {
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
    const program = `import {registerHooks} from 'node:module';
      const {FreeBuyerError}=await import(new URL('./free-chat-error.ts',${JSON.stringify(target)}).href);
      globalThis.select=(options,request,route)=>{
        globalThis.probe.selections.push({request,route});
        if (globalThis.probe.gap && globalThis.probe.selections.length===1) {
          options.renewal.reading().unlisted();
          throw new FreeBuyerError('${FREE_BUYER_CODES.UNAVAILABLE}');
        }
        return globalThis.winner;
      };
      const sources={
        './free-selection': "export async function selectWinner(prepared,options,excluded,signal,request,route){return globalThis.select(options,request,route)}",
        './free-execution': "export async function executeSelectedBuyerFree(){globalThis.probe.executions++;return {text:'synthetic',usage:{inputTokens:1,outputTokens:1},finishReason:'${ENGINE_DONE_REASONS.STOP}'}}",
        './session-requirements': "export function endpointToken(){return undefined} export function checkDesktopPool(){throw Error('unexpected channel check')} export function checkPaidSellerRequest(){throw Error('unexpected paid check')} export function payments(){globalThis.probe.payments++;throw Error('unexpected payments')} export function tokenizer(){throw Error('unexpected tokenizer')}",
        '@gyblos/node/buyer-chain': "export async function buyerPaymentsUnresolved(){return false} export function buyerChainPayments(){globalThis.probe.payments++;throw Error('unexpected chain')}"
      };
      registerHooks({resolve(name,context,next){
        const source=[${JSON.stringify(target)},new URL('./session-startup.ts',${JSON.stringify(target)}).href,new URL('./session-startup-ports.ts',${JSON.stringify(target)}).href,new URL('./session-seller-choice.ts',${JSON.stringify(target)}).href,new URL('./session-free.ts',${JSON.stringify(target)}).href].includes(context.parentURL)?sources[name]:undefined;
        return source?{url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true}:next(name,context);
      }});
      const {quoteBuyerExecution}=await import('@gyblos/buyer/quote-startup');
      async function route(session,gap) {
        const probe=globalThis.probe={gap,selections:[],executions:0,payments:0,events:[]};
        globalThis.winner=${JSON.stringify({ nodeId: request.quote.offer.nodeId, quote: request.quote })};
        const config=${JSON.stringify(config)};
        if (!session) delete config.session;
        const runtime=await quoteBuyerExecution({})({
          prepared:{config,identity:{},stats:{}},role:${JSON.stringify(role)},
          dependencies:{telemetry:{
            sink:{emit(event){globalThis.probe.events.push(event.type)}},
            buyerNodeId:${JSON.stringify(request.quote.offer.buyerNodeId)},
            selection:${JSON.stringify(request.input.selection)},
          }},endpoint:{},relayOnly:false,
        });
        try {
          const result=await runtime.execute(${JSON.stringify(request.input)},new AbortController().signal);
          const selected=probe.selections.at(-1);
          return {
            text:result.text,execution:result.execution,
            open:selected?.route?.open,maxAtomic:selected?.request.maxAtomic,
            selections:probe.selections.length,executions:probe.executions,
            payments:probe.payments,events:probe.events,
          };
        } finally {await runtime.close()}
      }
      console.log(JSON.stringify([
        await route(true,false),await route(true,true),await route(false,true),
      ]));`;
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', program],
      {
        cwd: new URL('..', import.meta.url),
        encoding: 'utf8',
        timeout: 45_000,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          GYBLOS_HOME: join(root, 'home'),
        },
      },
    );
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const results: unknown = JSON.parse(child.stdout);
    assert.ok(Array.isArray(results));
    assert.equal(results.length, 3);
    return results;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

let routes: readonly unknown[];
before(async () => {
  routes = await freeRoutes();
});

function assertFree(route: unknown, selections: number) {
  assert.deepEqual(route, {
    text: 'synthetic',
    execution: 'free',
    open: true,
    maxAtomic: '0',
    selections,
    executions: 1,
    payments: 0,
    events: [],
  });
}

void test('a free candidate on the default channel-policy runtime selects on the open route', () => {
  assertFree(routes[0], 1);
});

for (const session of [true, false])
  void test(`a request refused while its seller is unlisted selects once more ${session ? 'with' : 'without'} a channel policy`, () => {
    assertFree(routes[session ? 1 : 2], 2);
  });
