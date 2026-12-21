import { SELLER_FAILURES } from '@gyblos/buyer/constants';

import type { CliE2eHost } from './cli-e2e-host';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

export function paidReply(buyer: Buyer, reply: unknown) {
  const failures = buyer
    .current()
    .stderr()
    .split('\n')
    .filter((line) => line.startsWith(SELLER_FAILURES.LINE))
    .join(' | ');
  return `${JSON.stringify(reply)}${failures ? ` ${failures}` : ''}`;
}
