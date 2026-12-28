import { WorkerEntrypoint } from 'cloudflare:workers';

import {
  closed,
  expire,
  receiveBrowser,
  receiveFact,
  type Bindings,
} from './app';

export class BrowserEvents extends WorkerEntrypoint<Bindings> {
  submit(body: string, origin: string, consent: boolean) {
    return receiveBrowser(this.env, body, origin, consent, Date.now());
  }
}
export class ServerFacts extends WorkerEntrypoint<Bindings> {
  submit(body: string) {
    return receiveFact(this.env, body, Date.now());
  }
}
export default {
  fetch: closed,
  async scheduled(_controller: unknown, bindings: Bindings) {
    await expire(bindings, Date.now());
  },
};
