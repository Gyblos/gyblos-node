import { WorkerEntrypoint } from 'cloudflare:workers';

import { ATTRIBUTION } from '@gyblos/worker/attribution';
import type { D1Database } from '@gyblos/worker/d1';

import { grantConversion, grantTotals } from './operator';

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
export class GrantAttribution extends WorkerEntrypoint<{
  REPORTS_ENABLED?: string;
  GRANT_ATTRIBUTION_ENABLED?: string;
  CREDITS_DB: D1Database;
}> {
  async measure(request: unknown) {
    if (
      this.env.REPORTS_ENABLED !== ATTRIBUTION.enabled ||
      this.env.GRANT_ATTRIBUTION_ENABLED !== ATTRIBUTION.enabled
    )
      return null;
    return grantConversion(this.env.CREDITS_DB, request, Date.now());
  }
}
