import { randomUUID } from 'node:crypto';

import { parseFreeCreditToken } from '@gyblos/protocol/free-credit';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { ERRORS, STATUS } from '../constants';
import { record } from '../contract';

interface Balance {
  grant: string;
  valueUsdMicros: number;
}

function validated(value: unknown, buyer: string): Balance | undefined {
  if (!record(value) || Object.keys(value).length !== 2) return;
  const { grant, valueUsdMicros } = value;
  if (
    typeof grant !== 'string' ||
    typeof valueUsdMicros !== 'number' ||
    !Number.isSafeInteger(valueUsdMicros) ||
    valueUsdMicros <= 0
  )
    return;
  try {
    const { payload } = parseFreeCreditToken(grant);
    if (payload.buyer === buyer && valueUsdMicros <= payload.valueUsdMicros)
      return { grant, valueUsdMicros };
  } catch {
    return;
  }
}

export function sharedPromotions(node: string) {
  const buyer = publicAddressFromHex(node);
  const pending = new Map<string, { model: string; balance: Balance }>();
  async function send(
    model: string,
    value: unknown,
    dispatch: (id: string) => Promise<Response>,
  ) {
    const balance = validated(value, buyer);
    if (!balance) return Response.json({}, { status: STATUS.BAD });
    const id = randomUUID();
    pending.set(id, { model, balance });
    try {
      return await dispatch(id);
    } finally {
      pending.delete(id);
    }
  }
  function take(id: string | undefined, model: string) {
    if (!id) return;
    const entry = pending.get(id);
    pending.delete(id);
    if (!entry || entry.model !== model) throw Error(ERRORS.UNAVAILABLE);
    return entry.balance;
  }
  return { send, take };
}
