import { PAID_BUYER } from './constants';

export const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;

function streamDigest(
  value: unknown,
  previous: string | undefined,
): string | undefined {
  if (value === undefined) return previous;
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value) ||
    (previous !== undefined && previous !== value)
  )
    throw new Error('digest');
  return value;
}
export function frameDigest(
  body: Record<string, unknown> | undefined,
  previous: string | undefined,
  paid: boolean | undefined,
  ended: boolean,
) {
  const candidate = paid ? body?.[PAID_BUYER.requestDigestField] : undefined;
  if (candidate === undefined) return previous;
  if (
    ended ||
    !body ||
    !Array.isArray(body.choices) ||
    body.choices.length !== 1
  )
    throw new Error('digest');
  const choice = record(body.choices[0]);
  const delta = record(choice?.delta);
  if (
    !choice ||
    !delta ||
    choice.finish_reason !== null ||
    ![delta.content, delta.reasoning].some(
      (value) => typeof value === 'string' && value.length > 0,
    )
  )
    throw new Error('digest');
  return streamDigest(candidate, previous);
}
