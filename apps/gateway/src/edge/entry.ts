import { WorkerEntrypoint } from 'cloudflare:workers';

import type { D1Database } from '@gyblos/worker/d1';

import type { Settings } from './friction';
import { gatewayReport } from './operator';

export { default, BuyerBridge } from './worker';

export class GatewayReports extends WorkerEntrypoint<
  Settings & {
    REPORTS_ENABLED?: string;
    DB: D1Database;
  }
> {
  async read(days?: number) {
    return gatewayReport(this.env, Date.now(), days);
  }
}
