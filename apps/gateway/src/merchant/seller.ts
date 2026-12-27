import { canonicalJson } from '@gyblos/protocol';
import { controlHex, controlObject } from '@gyblos/protocol/control-validation';
import {
  PAYMENT_SESSION,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { DIAGNOSTICS, ERRORS, JSON_TYPE, STATUS } from '../constants';
import { limitedText, parseJson, record } from '../contract';
import { fault } from '../native-log';
import {
  acceptBatch,
  batchRequest,
  finishBatch,
  parseBatch,
  reserveBatch,
  type BatchManifest,
} from './batch';
import { MERCHANT_BATCH } from './batch-constants';
import { unsentLines, verifiedInvoice } from './batch-manifest';
import { Delivery } from './delivery';
import type { createMerchantEngine } from './engine';
import {
  journalCharges,
  journalManifest,
  JOURNAL_PHASE as PHASE,
} from './journal';
import { measure } from './measure';
import {
  merchantOffer,
  merchantPurchase,
  refusal,
  type Purchase,
  type Service,
} from './purchase';
import type { createMerchantSeller } from './runtime-session';
import {
  contentType,
  MERCHANT_PATHS as PATH,
  REQUEST_BYTES,
} from './transport-constants';

interface Seller extends Service {
  runtime: Awaited<ReturnType<typeof createMerchantSeller>>;
  engine: ReturnType<typeof createMerchantEngine>;
}
function boundBatch(service: Seller, value: unknown) {
  const batchId = controlHex(value, PAYMENT_SESSION.requestIdBytes);
  const entry = service.journal.get(batchId);
  if (
    !entry ||
    entry.channelId !== service.runtime.active().snapshot().channelId
  )
    throw Error(ERRORS.REVIEW);
  return entry;
}
async function reserve(service: Seller, manifest: BatchManifest) {
  const { runtime, offer, journal } = service;
  const session = runtime.active();
  const snapshot = session.snapshot();
  const request = batchRequest(manifest);
  if (
    snapshot.state !== SESSION_STATES.OPEN ||
    snapshot.channelId !== manifest.channelId ||
    snapshot.cumulativeAtomic !== manifest.baseAtomic ||
    manifest.lines.length > offer.capacity ||
    BigInt(request.maxAtomic) > BigInt(offer.maxBatchAtomic) ||
    BigInt(manifest.baseAtomic) + BigInt(request.maxAtomic) >
      BigInt(runtime.terms.depositAtomic)
  )
    throw Error(ERRORS.BAD);
  const existing = journal.get(request.requestId);
  if (!existing) {
    if (snapshot.reservedAtomic !== '0' || !journal.begin(manifest))
      throw Error(ERRORS.REVIEW);
  } else if (
    existing.phase !== PHASE.INTENT ||
    canonicalJson(journalManifest(existing)) !== canonicalJson(manifest)
  )
    throw Error(ERRORS.REVIEW);
  if (snapshot.reservedAtomic === '0')
    await reserveBatch(session, manifest, runtime.terms.buyerNodeId);
  else if (snapshot.reservedAtomic !== request.maxAtomic)
    throw Error(ERRORS.REVIEW);
  journal.reserve(request.requestId);
  return { batchId: request.requestId, snapshot: session.snapshot() };
}
async function finish(service: Seller, value: unknown) {
  const untouched = record(value) && Object.hasOwn(value, 'untouched');
  const row = controlObject(
    value,
    untouched ? ['batchId', 'untouched'] : ['batchId'],
  );
  const batchId = controlHex(row.batchId, PAYMENT_SESSION.requestIdBytes);
  if (untouched) {
    const manifest = parseBatch(row.untouched);
    if (batchRequest(manifest).requestId !== batchId)
      throw Error(ERRORS.REVIEW);
    const local = service.journal.get(batchId);
    if (!local || local.phase === PHASE.INTENT)
      await reserve(service, manifest);
    const entry = boundBatch(service, batchId);
    if (
      entry.started.length ||
      entry.results.some((result) => !result.unsent) ||
      canonicalJson(manifest) !== canonicalJson(journalManifest(entry))
    )
      throw Error(ERRORS.REVIEW);
    if (entry.phase === PHASE.RESERVED)
      service.journal.recordMany(batchId, unsentLines(manifest));
  }
  const entry = boundBatch(service, batchId);
  const manifest = journalManifest(entry);
  const charges = journalCharges(entry);
  if (entry.phase === PHASE.APPROVED || entry.phase === PHASE.ACKNOWLEDGED)
    return verifiedInvoice(manifest, charges);
  if (entry.phase !== PHASE.READY) throw Error(ERRORS.REVIEW);
  return finishBatch(service.runtime.active(), manifest, charges);
}
async function approve(service: Seller, value: unknown) {
  const { batchId, approval } = controlObject(value, ['batchId', 'approval']);
  const entry = boundBatch(service, batchId);
  const manifest = journalManifest(entry);
  const invoice = verifiedInvoice(manifest, journalCharges(entry));
  const { runtime, journal } = service;
  const ack = await acceptBatch(
    runtime.active(),
    manifest,
    invoice,
    approval,
    runtime.terms.buyerNodeId,
  );
  journal.approve(entry.batchId, ack.cumulativeAtomic);
  journal.acknowledge(entry.batchId);
  return ack;
}
async function control(service: Seller, path: string, value: unknown) {
  const { runtime, journal, offer } = service;
  switch (path) {
    case PATH.SNAPSHOT: {
      const row = controlObject(value, ['terms', 'offer']);
      if (
        canonicalJson(runtime.terms) !== canonicalJson(row.terms) ||
        canonicalJson(offer) !== canonicalJson(row.offer)
      )
        throw Error(ERRORS.CONFIG);
      return { snapshot: runtime.snapshot() ?? null };
    }
    case PATH.OPEN: {
      const { payload } = controlObject(value, ['payload']);
      if (typeof payload !== 'string' || !payload) throw Error(ERRORS.BAD);
      return runtime.open(payload);
    }
    case PATH.RESERVE: {
      if (runtime.remainingMs() <= MERCHANT_BATCH.executionMs)
        throw Error(ERRORS.REVIEW);
      const { manifest } = controlObject(value, ['manifest']);
      return reserve(service, parseBatch(manifest));
    }
    case PATH.FINISH:
      return finish(service, value);
    case PATH.APPROVE:
      return approve(service, value);
    case PATH.CLOSE: {
      const { channelId } = controlObject(value, ['channelId']);
      if (
        typeof channelId !== 'string' ||
        !channelId ||
        channelId !== runtime.active().snapshot().channelId ||
        journal.active(channelId)
      )
        throw Error(ERRORS.REVIEW);
      return runtime.close();
    }
    default:
      throw Error(ERRORS.BAD);
  }
}

function indexLines(service: Seller, batchId: string) {
  const entry = boundBatch(service, batchId);
  if (entry.phase !== PHASE.RESERVED) throw Error(ERRORS.REVIEW);
  const { maxAtomic } = batchRequest(journalManifest(entry));
  const lines = new Map(entry.lines.map((line) => [line.requestId, line]));
  return {
    batchId,
    channelId: entry.channelId,
    base: entry.baseAtomic,
    lines,
    maxAtomic,
  };
}
function admissions(service: Seller) {
  let current: ReturnType<typeof indexLines> | undefined;
  return (body: unknown) => {
    const row = controlObject(body, ['batchId', 'purchase']);
    const batchId = controlHex(row.batchId, PAYMENT_SESSION.requestIdBytes);
    const { purchase, line } = merchantPurchase(service, row.purchase);
    if (current?.batchId !== batchId) current = indexLines(service, batchId);
    const member = current.lines.get(line.requestId);
    const snapshot = service.runtime.active().snapshot();
    if (
      snapshot.state !== SESSION_STATES.OPEN ||
      current.channelId !== snapshot.channelId ||
      current.maxAtomic !== snapshot.reservedAtomic ||
      current.base !== snapshot.cumulativeAtomic ||
      !member ||
      member.requestDigest !== line.requestDigest ||
      member.maxAtomic !== line.maxAtomic
    )
      throw Error(ERRORS.REVIEW);
    return { batchId, purchase };
  };
}
async function execute(
  service: Seller,
  { batchId, purchase }: { batchId: string; purchase: Purchase },
  signal: AbortSignal,
  delivery: Delivery,
) {
  const { requestId, chat } = purchase;
  const { engine, journal, offer } = service;
  if (!(await journal.startAsync(batchId, requestId)))
    throw Error(ERRORS.REVIEW);
  if (
    signal.aborted ||
    service.runtime.remainingMs() <= MERCHANT_BATCH.executionMs
  ) {
    await journal.unsentAsync(batchId, requestId);
    return delivery.fail(refusal(STATUS.UNPROCESSABLE, true, requestId));
  }
  const response = await engine.execute(requestId, chat, signal);
  const { result, terminal } = await measure(
    response,
    purchase,
    offer,
    delivery,
    false,
  );
  if (!terminal) {
    await journal.unsentAsync(batchId, requestId);
    return delivery.fail(refusal(STATUS.UNPROCESSABLE, true, requestId));
  }
  await journal.recordAsync(batchId, result);
  delivery.answer(terminal);
}
export function merchantHandler(options: Seller) {
  const service = { ...options, offer: merchantOffer(options.offer) };
  const admit = admissions(service);
  const active = new Set<Promise<void>>();
  let serialized = Promise.resolve();
  async function handle(request: Request): Promise<Response> {
    try {
      if (
        request.method !== 'POST' ||
        contentType(request.headers.get('content-type')) !== JSON_TYPE
      )
        throw Error(ERRORS.BAD);
      const path = new URL(request.url).pathname;
      const body = parseJson(await limitedText(request, REQUEST_BYTES));
      if (path === PATH.EXECUTE) {
        const order = admit(body);
        const delivery = new Delivery(order.purchase.chat.stream === true);
        const pending = execute(service, order, request.signal, delivery)
          .catch(() => {
            fault(DIAGNOSTICS.phase.REQUEST);
            delivery.fail();
          })
          .finally(() => active.delete(pending));
        active.add(pending);
        return delivery.reply;
      }
      const reply = serialized.then(() => control(service, path, body));
      serialized = reply.then(
        () => {},
        () => {},
      );
      return Response.json(await reply);
    } catch {
      fault(DIAGNOSTICS.phase.REQUEST);
      return refusal();
    }
  }
  return Object.assign(handle, {
    async drain() {
      await serialized;
      await Promise.all(active);
    },
  });
}
