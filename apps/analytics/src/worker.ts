import { WorkerEntrypoint } from 'cloudflare:workers';

import {
  closed,
  expire,
  forget,
  readDashboard,
  receiveBrowser,
  receiveFact,
  receiveFacts,
  refresh,
  type Bindings,
} from './app';

export class BrowserEvents extends WorkerEntrypoint<Bindings> {
  submit(body: string, origin: string, consent: boolean, visit?: string) {
    return receiveBrowser(this.env, body, origin, consent, Date.now(), visit);
  }
}
export class ServerFacts extends WorkerEntrypoint<Bindings> {
  submitBatch(body: string) {
    return receiveFacts(this.env, body, Date.now());
  }
  forget(reference: string) {
    return forget(this.env, reference, Date.now());
  }
  submit(body: string) {
    return receiveFact(this.env, body, Date.now());
  }
}
export class OperatorReports extends WorkerEntrypoint<Bindings> {
  read(operator: string, days?: number) {
    return readDashboard(this.env, operator, Date.now(), days);
  }
}
export default {
  fetch: closed,
  async scheduled(_controller: unknown, bindings: Bindings) {
    const now = Date.now();
    const results = await Promise.allSettled([
      refresh(bindings, now),
      expire(bindings, now),
    ]);
    if (results.some((result) => result.status === 'rejected'))
      throw Error('Analytics maintenance failed.');
  },
};
