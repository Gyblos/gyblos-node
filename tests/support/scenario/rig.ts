import { PAID_BUYER } from '@gyblos/buyer/constants';
import { ROLE_FILES, rolePathIn, ROUTES } from '@gyblos/config';
import { P2P_ROLES, type P2PRole } from '@gyblos/protocol/constants';
import {
  readDiagnostics,
  type DiagnosticRecord,
} from '@gyblos/runtime/diagnostics';

import { CLI_E2E } from '../cli-e2e-constants';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../cli-e2e-host';
import { cliE2eReply } from '../cli-e2e-reply';
import { journalState, Transcript } from './transcript';
import type { JournalState } from './types';

export type ScenarioSeller = Awaited<ReturnType<CliE2eHost['seller']>>;
export type ScenarioBuyer = Awaited<ReturnType<CliE2eHost['buyer']>>;
export type ScenarioReply = ReturnType<typeof cliE2eReply>;

interface DiagnosticHome {
  environment: Readonly<Record<string, string>>;
  role: P2PRole;
}

function unchanged(before: JournalState | null, after: JournalState | null) {
  return JSON.stringify(before) === JSON.stringify(after);
}

async function stopQuietly(current: () => { stop: () => Promise<unknown> }) {
  try {
    await current().stop();
  } catch {
    return undefined;
  }
}

export class ScenarioRig {
  private readonly states = new Map<string, JournalState>();
  private readonly emitted = new Set<string>();
  private readonly homes: DiagnosticHome[] = [];
  private readonly sellers: ScenarioSeller[] = [];
  private readonly buyers: ScenarioBuyer[] = [];

  private constructor(
    readonly host: CliE2eHost,
    readonly transcript: Transcript,
  ) {}

  static async create(path: string, scenario: string) {
    const transcript = new Transcript(path, scenario);
    await transcript.start();
    return new ScenarioRig(await cliE2eHost(), transcript);
  }

  async seller(
    offer: (typeof CLI_E2E_OFFERS)[keyof typeof CLI_E2E_OFFERS] = CLI_E2E_OFFERS.PAID,
    price: (typeof CLI_E2E_PRICES)[keyof typeof CLI_E2E_PRICES] = CLI_E2E_PRICES.LOW,
  ) {
    const seller = await this.host.seller(offer, price);
    this.sellers.push(seller);
    this.homes.push({
      environment: seller.home.environment,
      role: P2P_ROLES.SELLER,
    });
    return seller;
  }

  async buyer(
    sellers: readonly ScenarioSeller[],
    adjust?: Parameters<CliE2eHost['buyer']>[1],
  ) {
    const buyer = await this.host.buyer(sellers, adjust);
    this.buyers.push(buyer);
    this.homes.push({
      environment: buyer.home.environment,
      role: P2P_ROLES.BUYER,
    });
    return buyer;
  }

  async ask(buyer: ScenarioBuyer, content: string) {
    const request = {
      model: CLI_E2E_MODEL,
      messages: [{ role: 'user', content }],
      max_tokens: 16,
      stream: false,
    };
    const response = await fetch(buyer.url + ROUTES.inference, {
      method: 'POST',
      signal: AbortSignal.timeout(CLI_E2E.stepMs),
      headers: {
        authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(request),
    });
    const text = await response.text();
    const body: unknown = JSON.parse(text);
    await this.transcript.http(
      'POST',
      ROUTES.inference,
      response.status,
      request,
      body,
    );
    await this.journal(buyer);
    return cliE2eReply({ status: response.status, text });
  }

  async journal(buyer: ScenarioBuyer) {
    for (const entry of await buyer.pool()) {
      const channel = this.transcript.alias(
        `seller:${entry.terms.sellerNodeId}`,
      );
      const before = this.states.get(channel) ?? null;
      const after = journalState(entry);
      if (unchanged(before, after)) continue;
      await this.transcript.journal(channel, before, after);
      this.states.set(channel, after);
    }
  }

  async chain(label: string, sentBefore: number) {
    const sends = this.host.chain.sent().length - sentBefore;
    await this.transcript.chain(label, sends);
  }

  sent() {
    return this.host.chain.sent().length;
  }

  async advance(milliseconds: number) {
    this.transcript.advance(milliseconds);
    await this.host.advance(milliseconds);
  }

  async flushDiagnostics() {
    const records: DiagnosticRecord[] = [];
    for (const home of this.homes)
      records.push(
        ...(await readDiagnostics(
          rolePathIn(home.environment, home.role, ROLE_FILES.diagnostics),
        ).catch(() => [])),
      );
    const projected = records
      .map((record) => ({
        component: record.component,
        operation: record.operation,
        phase: record.phase,
        code: record.code,
        level: record.level,
        outcome: record.outcome,
      }))
      .sort((first, second) => {
        const left = JSON.stringify(first);
        const right = JSON.stringify(second);
        if (left === right) return 0;
        return left < right ? -1 : 1;
      });
    for (const record of projected) {
      const key = JSON.stringify(record);
      if (this.emitted.has(key)) continue;
      this.emitted.add(key);
      await this.transcript.diagnostic(record);
    }
  }

  async finish() {
    for (const buyer of this.buyers) await stopQuietly(buyer.current);
    for (const seller of this.sellers) await stopQuietly(seller.current);
    await this.flushDiagnostics();
    await this.host.close();
  }
}
