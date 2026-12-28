import { WorkerEntrypoint } from 'cloudflare:workers';

import type { D1Database } from '@gyblos/worker/d1';

import { gatewayTotals } from './operator';

export { default, BuyerBridge } from './worker';

export class GatewayReports extends WorkerEntrypoint<{
  REPORTS_ENABLED?: string;
  DB: D1Database;
}> {
  async read() {
    if (this.env.REPORTS_ENABLED !== '1') return null;
    const asOf = Date.now();
    const totals = await gatewayTotals(this.env.DB, asOf);
    return totals ? { asOf, ...totals } : null;
  }
}
