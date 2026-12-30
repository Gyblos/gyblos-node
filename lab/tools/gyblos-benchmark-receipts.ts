import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';

import { FILE_MODES, PROTOCOL_FEE, RECEIPT_FILES } from '@gyblos/config';
import { parseReceiptJournal } from '@gyblos/node/receipts';
import {
  CONTROL_LIMITS,
  CONTROL_METERING_MODES,
  ENGINE_KINDS,
  MODEL_IDS,
  P2P_ROLES,
  REASONING_LEVELS,
  RECEIPT_OUTCOMES,
  RECEIPT_VERDICTS,
} from '@gyblos/protocol/constants';
import {
  controlAddress,
  controlAtomic,
  controlHex,
  controlInteger,
  controlNetwork,
} from '@gyblos/protocol/control-validation';
import { weightedChargeV2 } from '@gyblos/protocol/pricing-v2';
import { RECEIPT_V2, type SellerReceiptV2 } from '@gyblos/protocol/receipt-v2';

const HEADER =
  'sample,phase,path,first_text_ms,total_ms,input_tokens,output_tokens,end_to_end_output_tps,base_atomic,approved_atomic,cumulative_atomic,deposit_atomic,receipt_reference';
const PRICES = { inputAtomicPerMtok: '62400', outputAtomicPerMtok: '624000' };
const MAX_BYTES = 131072;
const MAX_CSV = 4096;
const MAX_SAMPLES = 6;
const PROGRESS_ARGUMENTS = 7;
const OUTPUT_LIMIT = 128;
const MS_PER_SECOND = 1000;
const MODE = 0o400;
const MASK =
  process.platform === 'win32'
    ? FILE_MODES.privateFile
    : FILE_MODES.permissionMask;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unverified sample');
}

async function readCopy(path: string, journal = false) {
  const name = resolve(path);
  check(
    !name.split(sep).includes('.local') &&
      basename(name) !== RECEIPT_FILES.state &&
      (await realpath(name)) === name,
  );
  const named = await lstat(name, { bigint: true });
  check(
    named.isFile() &&
      named.nlink === 1n &&
      named.size > 0n &&
      named.size <= BigInt(journal ? MAX_BYTES : MAX_CSV),
  );
  if (journal) check((Number(named.mode) & MASK) === MODE);
  const handle = await open(
    name,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const bytes = Buffer.alloc(Number(named.size) + 1);
    const size = (await handle.read(bytes, 0, bytes.length, 0)).bytesRead;
    const info = await handle.stat({ bigint: true });
    check(
      named.ino === info.ino &&
        named.dev === info.dev &&
        named.ctimeNs === info.ctimeNs &&
        named.mtimeNs === info.mtimeNs &&
        BigInt(size) === named.size,
    );
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes.subarray(0, size));
    check(text.endsWith('\n'));
    return text;
  } finally {
    await handle.close();
  }
}

function count(value: unknown, min = 1, max = Number.MAX_SAFE_INTEGER) {
  return controlInteger(Number(controlAtomic(value)), min, max);
}

function samples(csv: string, smoke = false) {
  const [header, ...lines] = csv.slice(0, -1).split('\n');
  check(
    header === HEADER &&
      lines.length >= 1 &&
      lines.length <= MAX_SAMPLES &&
      (!smoke || lines.length === 1),
  );
  const rows = lines.map((line, i) => {
    const [
      number,
      phase,
      path,
      first,
      total,
      inputs,
      outputs,
      tps,
      base,
      approved,
      cumulative,
      deposit,
      reference,
      ...extra
    ] = line.split(',');
    const sample = i + 1;
    check(
      !extra.length &&
        reference !== undefined &&
        number === String(sample) &&
        phase === (i ? 'repeat' : 'first'),
    );
    check(path === 'iroh-direct' || path === 'iroh-relay' || path === 'https');
    const inputTokens = count(inputs);
    const outputTokens = count(outputs, 1, OUTPUT_LIMIT);
    const duration = count(total);
    check(
      count(first, 0) <= duration &&
        tps === ((MS_PER_SECOND * outputTokens) / duration).toFixed(2),
    );
    const approvedAtomic = controlAtomic(approved);
    const baseAtomic = controlAtomic(base);
    const cumulativeAtomic = controlAtomic(cumulative);
    const depositAtomic = controlAtomic(deposit);
    check(
      BigInt(approvedAtomic) ===
        weightedChargeV2({ input: inputTokens, output: outputTokens }, PRICES),
    );
    check(
      BigInt(baseAtomic) + BigInt(approvedAtomic) ===
        BigInt(cumulativeAtomic) &&
        BigInt(cumulativeAtomic) <= BigInt(depositAtomic),
    );
    if (reference) controlHex(reference, CONTROL_LIMITS.requestIdBytes);
    return {
      reference,
      depositAtomic,
      phase: smoke ? 'smoke' : phase,
      sample,
      inputTokens,
      outputTokens,
      baseAtomic,
      approvedAtomic,
      cumulativeAtomic,
    };
  });
  check(
    rows.every((row) => Boolean(row.reference) === Boolean(rows[0]?.reference)),
  );
  return rows;
}

function pins(args: readonly string[]) {
  const [csv, copy, buyer, seller, channel, network, asset, ...extra] = args;
  check(csv && copy);
  const base = controlAtomic(
    extra[0] === '--smoke' ? '0' : (extra.shift() ?? '0'),
  );
  check(
    !extra.length || (extra.length === 2 && extra[0] === '--smoke' && extra[1]),
  );
  check(buyer !== seller);
  return {
    csv,
    copy,
    buyer: controlHex(buyer),
    seller: controlHex(seller),
    channel: controlAddress(channel),
    network: controlNetwork(network),
    asset: controlAddress(asset),
    base,
    smoke: extra[1],
  };
}

function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function noDiscardedEntries(text: string) {
  const [header, ...updates] = text.slice(0, -1).split('\n');
  check(header && updates.length <= 2 * (MAX_SAMPLES + 1));
  const entries = object(JSON.parse(header)).entries;
  check(Array.isArray(entries) && entries.length <= MAX_SAMPLES + 1);
  const uploaded = new Map<string, boolean>();
  function add(item: unknown) {
    const row = object(item);
    const receipt = object(row.receipt);
    check(receipt.buyer);
    const id = controlHex(
      object(object(receipt.seller).record).requestId,
      CONTROL_LIMITS.requestIdBytes,
    );
    const acked = row.uploadedAt != null;
    check(!uploaded.has(id) || (!uploaded.get(id) && acked));
    uploaded.set(id, acked);
  }
  for (const item of entries) add(item);
  for (const line of updates) {
    const update = object(JSON.parse(line));
    check(Array.isArray(update.evicted) && !update.evicted.length);
    add(update.entry);
  }
  return uploaded.size;
}

async function attestations(pin: ReturnType<typeof pins>) {
  const text = await readCopy(pin.copy, true);
  const uniqueIds = noDiscardedEntries(text);
  const { state } = await parseReceiptJournal(
    text,
    P2P_ROLES.BUYER,
    pin.buyer,
    0,
  );
  check(state.rejectedWrites === 0 && state.entries.size === uniqueIds);
  const digests = new Set<string>();
  let payer: string | undefined;
  let owner: string | undefined;
  const byBase = new Map<string, SellerReceiptV2>();
  for (const { receipt } of state.entries.values()) {
    const seller = receipt.seller.record;
    const buyer = receipt.buyer?.record;
    check(
      seller.version === RECEIPT_V2.version &&
        buyer?.version === RECEIPT_V2.version &&
        buyer.verdict === RECEIPT_VERDICTS.AGREED &&
        !buyer.disputed.length,
    );
    const { pricing, channel, usage, selection } = seller;
    check(
      seller.sellerNodeId === pin.seller &&
        seller.buyerNodeId === pin.buyer &&
        channel.channelId === pin.channel &&
        pricing.network === pin.network &&
        pricing.asset === pin.asset,
    );
    payer ??= channel.payer;
    owner ??= seller.owner;
    check(
      payer === channel.payer &&
        owner === seller.owner &&
        channel.protocolFeeBps === PROTOCOL_FEE.bps,
    );
    check(
      selection.modelId === MODEL_IDS.QWEN3_6_35B_A3B &&
        selection.variant === null &&
        selection.quantization === null,
    );
    check(
      seller.engineKind === ENGINE_KINDS.OPENAI &&
        seller.metering === CONTROL_METERING_MODES.RECOUNTED &&
        seller.streaming &&
        seller.reasoning === REASONING_LEVELS.OFF &&
        seller.outcome === RECEIPT_OUTCOMES.COMPLETED,
    );
    check(
      pricing.prices.inputAtomicPerMtok === PRICES.inputAtomicPerMtok &&
        pricing.prices.outputAtomicPerMtok === PRICES.outputAtomicPerMtok &&
        pricing.prices.cachedInputAtomicPerMtok === undefined,
    );
    check(
      buyer.observed.inputTokens === usage.inputTokens &&
        buyer.observed.outputTokens === usage.outputTokens &&
        buyer.observed.outputBytes === seller.sizes.outputBytes &&
        seller.sizes.outputBytes > 0,
    );
    check(
      !digests.has(seller.requestDigest) && !byBase.has(channel.baseAtomic),
    );
    digests.add(seller.requestDigest);
    byBase.set(channel.baseAtomic, seller);
  }
  return byBase;
}

async function verify(args: readonly string[]) {
  const pin = pins(args);
  if (pin.csv === '--progress') {
    check(args.length === PROGRESS_ARGUMENTS);
    const known = await attestations(pin);
    const pairs = known.size;
    check(pairs > 0 && pairs <= MAX_SAMPLES + 1);
    let cumulativeAtomic = '0';
    while (known.size) {
      const receipt = known.get(cumulativeAtomic);
      check(receipt && receipt.amountAtomic !== '0');
      known.delete(cumulativeAtomic);
      cumulativeAtomic = receipt.channel.cumulativeAtomic;
    }
    return { pairs, cumulativeAtomic, settlement: 'unverified' };
  }
  const rows = samples(await readCopy(pin.csv));
  const smoke = pin.smoke ? samples(await readCopy(pin.smoke), true) : [];
  const verified = await attestations(pin);
  check(verified.size === rows.length + smoke.length);
  let total = pin.base;
  let fees = 0n;
  const requests = [...smoke, ...rows].map(
    ({ reference, depositAtomic, ...row }) => {
      check(
        depositAtomic === rows[0]?.depositAtomic && total === row.baseAtomic,
      );
      const signed = verified.get(row.baseAtomic);
      check(
        signed &&
          (!reference || reference === signed.requestId) &&
          row.cumulativeAtomic === signed.channel.cumulativeAtomic &&
          row.approvedAtomic === signed.amountAtomic &&
          row.inputTokens === signed.usage.inputTokens &&
          row.outputTokens === signed.usage.outputTokens,
      );
      fees += BigInt(signed.feeAtomic);
      total = row.cumulativeAtomic;
      return { ...row, requestId: signed.requestId };
    },
  );
  return {
    evidence: 'dual-signed-paid-receipts',
    settlement: 'unverified',
    samples: rows.length,
    smoke: !!pin.smoke,
    baseAtomic: pin.base,
    approvedAtomic: String(BigInt(total) - BigInt(pin.base)),
    cumulativeAtomic: total,
    feeAtomic: String(fees),
    requests,
  };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await verify(process.argv.slice(2))));
  } catch {
    console.error(
      'Receipt verification failed. Use CSV RECEIPTS_COPY BUYER_NODE_ID SELLER_NODE_ID CHANNEL_ID NETWORK ASSET [BASE_ATOMIC] [--smoke CSV].',
    );
    process.exitCode = 1;
  }
}
