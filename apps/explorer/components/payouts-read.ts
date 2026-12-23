import type { ChainSnapshot } from '../lib/chain-shape';
import { UNITS } from '../lib/constants';
import { requestTimeZone } from '../lib/request-time-zone';
import { timeText } from './transactions';

export async function payoutsRead({
  aggregatedAt,
  payoutsReadTo,
}: Pick<ChainSnapshot, 'aggregatedAt' | 'payoutsReadTo'>) {
  if (!payoutsReadTo) return null;
  const { format } = await requestTimeZone();
  const recent =
    aggregatedAt !== null && aggregatedAt - payoutsReadTo < UNITS.msPerDay;
  const time = recent
    ? timeText(format, payoutsReadTo)
    : format.minute(payoutsReadTo);
  return `Payouts read up to ${time}`;
}
