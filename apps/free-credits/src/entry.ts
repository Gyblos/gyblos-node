import { WorkerEntrypoint } from 'cloudflare:workers';

import type { D1Database } from '@gyblos/worker/d1';

import { grantTotals } from './operator';

export { default } from './worker';

export class GrantReports extends WorkerEntrypoint<{
  REPORTS_ENABLED?: string;
  CREDITS_DB: D1Database;
}> {
  async read() {
    if (this.env.REPORTS_ENABLED !== '1') return null;
    const asOf = Date.now();
    const totals = await grantTotals(this.env.CREDITS_DB, asOf);
    return totals ? { asOf, ...totals } : null;
  }
}
