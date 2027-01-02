type Row = Record<string, unknown>;
type Sample = {
  path: string;
  first: number;
  total: number;
  input: number;
  output: number;
};
interface Approval {
  base: bigint;
  approved: bigint;
  cumulative: bigint;
  deposit: bigint;
  reference: string;
}

const model = 'Qwen3.6-35B-A3B';
const prompt =
  'List the numbers 1 through 32 in English, one per line. Use only the list.';
const limit = 128;
const okStatus = 200;
const root = 'http://127.0.0.1:8000/v1';
const maxBytes = 262_144;
const maximum = 18_446_744_073_709_551_615n;
const rates = { input: 62_400n, output: 624_000n, unit: 1_000_000n };
const milliseconds = 1_000;
const modelDeadline = 5_000;
const requestDeadline = 90_000;
const common =
  'sample,phase,path,first_text_ms,total_ms,input_tokens,output_tokens,end_to_end_output_tps';
const paid =
  common +
  ',base_atomic,approved_atomic,cumulative_atomic,deposit_atomic,receipt_reference';

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Incomplete benchmark');
}

function object(input: unknown): Row {
  check(input && typeof input === 'object' && !Array.isArray(input));
  return input as Row;
}

function count(input: unknown, min = 1): number {
  check(
    typeof input === 'number' && Number.isSafeInteger(input) && input >= min,
  );
  return input;
}

function atomic(input: unknown) {
  check(typeof input === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(input));
  const value = BigInt(input);
  check(value <= maximum);
  return value;
}

function sample(
  path: string,
  first: unknown,
  total: unknown,
  input: unknown,
  output: unknown,
): Sample {
  const row = {
    path,
    first: count(first, 0),
    total: count(total),
    input: count(input),
    output: count(output),
  };
  check(row.first <= row.total && row.output <= limit);
  return row;
}

function format(row: Sample, index: number, approval?: Approval) {
  return [
    index + 1,
    index ? 'repeat' : 'first',
    row.path,
    row.first,
    row.total,
    row.input,
    row.output,
    ((milliseconds * row.output) / row.total).toFixed(2),
    ...(approval
      ? [
          approval.base,
          approval.approved,
          approval.cumulative,
          approval.deposit,
          approval.reference,
        ]
      : []),
  ].join(',');
}

async function* lines(bytes: AsyncIterable<Uint8Array>, capacity: number) {
  let pending = '';
  let size = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const chunk of bytes) {
    size += chunk.byteLength;
    check(size <= capacity);
    const split = (pending + decoder.decode(chunk, { stream: true })).split(
      /\r?\n/,
    );
    pending = split.pop() ?? '';
    for (const line of split) yield line;
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

async function checkModel(request: typeof fetch) {
  const models = await request(root + '/models', {
    signal: AbortSignal.timeout(modelDeadline),
    redirect: 'error',
  });
  check(models.status === okStatus && models.body);
  let source = '';
  for await (const line of lines(models.body, maxBytes)) source += line + '\n';
  const list = object(JSON.parse(source)).data;
  check(Array.isArray(list) && list.some((item) => object(item).id === model));
}

async function baseline(request: typeof fetch, now: () => number) {
  const start = now();
  const response = await request(root + '/chat/completions', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(requestDeadline),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      chat_template_kwargs: { enable_thinking: false },
      reasoning: { effort: 'none' },
      max_tokens: limit,
      stream: true,
      stream_options: { include_usage: true },
    }),
  });
  check(
    response.status === okStatus &&
      response.body &&
      response.headers.get('content-type')?.split(';')[0]?.trim() ===
        'text/event-stream',
  );
  let finished = false;
  let first: number | undefined;
  let usage: Row | undefined;
  for await (const line of lines(response.body, maxBytes)) {
    if (!line || line.startsWith(':')) continue;
    check(line.startsWith('data:'));
    const payload = line.slice('data:'.length).trim();
    if (payload === '[DONE]') {
      check(finished && usage);
      const measured = sample(
        'vllm-local',
        first,
        Math.round(now() - start),
        usage.prompt_tokens,
        usage.completion_tokens,
      );
      if (usage.total_tokens != null)
        check(count(usage.total_tokens) === measured.input + measured.output);
      return measured;
    }
    const event = object(JSON.parse(payload));
    check(
      !event.error &&
        event.model === model &&
        Array.isArray(event.choices) &&
        event.choices.length <= 1,
    );
    for (const raw of event.choices) {
      const choice = object(raw);
      const delta = object(choice.delta ?? {});
      check(!finished && (choice.index === undefined || choice.index === 0));
      check(!delta.reasoning && !delta.reasoning_content);
      check(
        delta.tool_calls == null ||
          (Array.isArray(delta.tool_calls) && !delta.tool_calls.length),
      );
      if (
        typeof delta.content === 'string' &&
        delta.content.trim().length > 0 &&
        first === undefined
      )
        first = Math.round(now() - start);
      if (choice.finish_reason != null) {
        check(
          choice.finish_reason === 'stop' || choice.finish_reason === 'length',
        );
        finished = true;
      }
    }
    if (event.usage != null) {
      check(finished && !usage);
      usage = object(event.usage);
    }
  }
  throw new Error('Incomplete benchmark');
}

function buyerSample(data: Row, expected: string) {
  check(
    data.stopped === undefined &&
      data.reasoning === undefined &&
      typeof data.text === 'string' &&
      data.text.trim().length > 0,
  );
  check(data.reasoningLevel === undefined || data.reasoningLevel === 'off');
  const timing = object(data.timing);
  const usage = object(data.usage);
  const path = timing.transport;
  check(path === 'iroh-direct' || path === 'iroh-relay' || path === 'https');
  check(
    expected === 'auto' ||
      (expected === 'iroh' ? path.startsWith('iroh-') : path === expected),
  );
  const row = sample(
    path,
    timing.firstTextMs,
    timing.totalMs,
    usage.input,
    usage.output,
  );
  if (usage.cachedInputTokens !== undefined)
    check(count(usage.cachedInputTokens, 0) <= row.input);
  return row;
}

function approvalOf(data: Row, row: Sample, base: bigint) {
  const payment = object(data.payment);
  check(
    payment.verdict === 'approved' &&
      payment.charged === null &&
      payment.refunded === null,
  );
  const session = object(payment.session);
  check(session.continuation === undefined);
  const approved = atomic(session.approvedAtomic);
  const cumulative = atomic(session.cumulativeAtomic);
  const deposit = atomic(session.depositAtomic);
  const weighted =
    BigInt(row.input) * rates.input + BigInt(row.output) * rates.output;
  check(approved === (weighted + rates.unit - 1n) / rates.unit);
  check(base + approved === cumulative && cumulative <= deposit);
  const reference = data.receiptReference;
  check(
    reference === undefined ||
      (typeof reference === 'string' && /^[0-9a-f]{32}$/.test(reference)),
  );
  return { base, approved, cumulative, deposit, reference: reference ?? '' };
}

async function report(
  bytes: AsyncIterable<Uint8Array>,
  n: number,
  expected: string,
  initial: bigint,
) {
  const rows: string[] = [];
  const references = new Set<string>();
  let base = initial;
  let deposit: bigint | undefined;
  for await (const line of lines(bytes, n * maxBytes)) {
    if (!line.trim()) continue;
    check(line.length <= maxBytes && rows.length < n);
    const result = object(JSON.parse(line));
    check(result.ok === true && result.version === 1);
    const data = object(result.data);
    const row = buyerSample(data, expected);
    const approval = approvalOf(data, row, base);
    deposit ??= approval.deposit;
    check(deposit === approval.deposit);
    if (approval.reference) references.add(approval.reference);
    rows.push(format(row, rows.length, approval));
    base = approval.cumulative;
    if (import.meta.main)
      console.error(
        'Approval ' +
          rows.length +
          ' of ' +
          n +
          ' received. Cumulative atomic units ' +
          approval.cumulative.toString() +
          '. Check the signed receipt before proceeding.',
      );
    if (import.meta.main && rows.length === n)
      console.error(
        'All approvals received. Allow receipt exchange to finish before closing chat input.',
      );
  }
  check(rows.length === n && (!references.size || references.size === n));
  return [paid, ...rows].join('\n');
}

export async function benchmark(
  args: readonly string[],
  bytes: AsyncIterable<Uint8Array>,
  request: typeof fetch = fetch,
  now: () => number = () => performance.now(),
) {
  const [mode, countText = '1', expected, initial, ...extra] = args;
  check(/^[1-6]$/.test(countText) && !extra.length);
  const n = Number(countText);
  if (mode === 'report') {
    check(expected === 'auto' || expected === 'iroh' || expected === 'https');
    return report(bytes, n, expected, atomic(initial ?? '0'));
  }
  check(expected === undefined && initial === undefined);
  if (mode === 'input')
    return Array.from({ length: n }, () => prompt).join('\n/new\n');
  check(mode === 'local');
  await checkModel(request);
  const rows = [common];
  for (let index = 0; index < n; index++)
    rows.push(format(await baseline(request, now), index));
  return rows.join('\n');
}

if (import.meta.main) {
  try {
    console.log(await benchmark(process.argv.slice(2), process.stdin));
  } catch {
    console.error(
      'Invalid benchmark. Check the model, route, timing, approval and channel interval. No retry. Usage: local|input N or report N iroh|https|auto [base_atomic], N = 1 to 6.',
    );
    process.exitCode = 1;
  }
}
