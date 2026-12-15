import assert from 'node:assert/strict';

function field(value: unknown, key: string): unknown {
  assert.ok(
    typeof value === 'object' && value !== null && !Array.isArray(value),
  );
  return Object.entries(value).find(([name]) => name === key)?.[1];
}

function text(value: unknown) {
  assert.equal(typeof value, 'string');
  return String(value);
}

function successReply(status: number, body: unknown) {
  const choices = field(body, 'choices');
  assert.ok(Array.isArray(choices) && choices.length === 1);
  const payment = field(body, 'gyblos_payment');
  const session = payment === undefined ? undefined : field(payment, 'session');
  const continuation =
    session === undefined ? undefined : field(session, 'continuation');
  return {
    status,
    execution: text(field(body, 'gyblos_execution')),
    content: text(field(field(choices[0], 'message'), 'content')),
    payment:
      payment === undefined || session === undefined
        ? undefined
        : {
            verdict: text(field(payment, 'verdict')),
            expectedAtomic: text(field(payment, 'expectedAtomic')),
            approvedAtomic: text(field(session, 'approvedAtomic')),
            cumulativeAtomic: text(field(session, 'cumulativeAtomic')),
            depositAtomic: text(field(session, 'depositAtomic')),
            continuation:
              continuation === undefined
                ? undefined
                : {
                    depositAtomic: text(field(continuation, 'depositAtomic')),
                    sellerNodeId: text(field(continuation, 'sellerNodeId')),
                  },
          },
  };
}

type CliE2eSuccess = ReturnType<typeof successReply> & {
  error?: undefined;
  neverSent?: undefined;
  priceChange?: undefined;
};
type CliE2eFailure = {
  status: number;
  error: string;
  neverSent: boolean;
  priceChange?: unknown;
  execution?: undefined;
  content?: undefined;
  payment?: undefined;
};

export function cliE2eReply(reply: {
  status: number;
  text: string;
}): CliE2eFailure | CliE2eSuccess {
  const body: unknown = JSON.parse(reply.text);
  const error = field(body, 'error');
  if (error === undefined) return successReply(reply.status, body);
  const priceChange = field(error, 'price_change');
  return {
    status: reply.status,
    error: text(field(error, 'code')),
    neverSent: field(error, 'gyblos_never_sent') === true,
    ...(priceChange !== undefined && { priceChange }),
  };
}
