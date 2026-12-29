// Main-process-only connection to an explicitly configured, authenticated loopback buyer.
// It never retries a transmitted request or treats a seller's unverified claim as a payment.
import { randomUUID } from 'node:crypto';

import { MAINNET, type SolanaNetwork } from '@gyblos/config/network';
import { AGENT_SETUP_CODES, AgentSetupError } from '@gyblos/node/agent-setup';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';
import {
  BUYER_API,
  type BuyerApiPolicy,
  type BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import type { BuyerApiKeyCommand } from '@gyblos/protocol/buyer-api-keys';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { requestAgentEndpoint } from './agent-endpoint';
import { desktopBuyerFailure } from './buyer-error';
import { measureReply, type desktopAnalytics } from './client-analytics';
import {
  desktopWalletBalance,
  inspectDesktopChannel,
  prepareDesktopChannel,
} from './funding/client';
import { requestBuyerApiKeys } from './usdc-api-client';
import { X402Budget } from './x402-budget';
import { DesktopChatRequest, stoppedBeforeSending } from './x402-chat-request';
import {
  assertBuyerOwner,
  assertFreeBudget,
  buyerConnection,
  buyerEndpoint,
  buyerToken,
  currentChoice,
  policyForRoute,
  policyForSeller,
  readJson,
  reconcileBuyerPool,
  validateChoice,
  waitForPaidBuyer,
  type DesktopSellerChoice,
  type RenewSellerChoice,
} from './x402-http';
import { DESKTOP_X402, PaidSellerLimitError } from './x402-model';
import { finishChat, buyerResponseObject as object } from './x402-reply';
import type { ListenBuyer } from './x402-seller-wait';
import { readBuyerStream } from './x402-stream';

export { buyerEndpoint } from './x402-http';
export { parseBuyerReply } from './x402-reply';
export type { DesktopSellerChoice, RenewSellerChoice } from './x402-http';
export interface CreditPort {
  mode(): Promise<boolean>;
  granted(): boolean;
}
export class X402Client {
  private connection: Awaited<ReturnType<typeof buyerConnection>> | null = null;
  private busy = false;
  private readonly stopped = new Set<string>();
  private closed = false;
  private controller: DesktopChatRequest | null = null;
  private requestId: string | null = null;
  private pending: Promise<unknown> | null = null;
  listen?: ListenBuyer;
  private readonly keyRequests = new Map<Promise<unknown>, AbortController>();
  constructor(
    readonly budget: X402Budget,
    private readonly request: typeof fetch = fetch,
    private readonly network: SolanaNetwork,
    private readonly sink?: import('@gyblos/runtime/diagnostics').DiagnosticSink,
    private readonly credit?: CreditPort,
    private readonly analytics?: ReturnType<typeof desktopAnalytics>,
  ) {}
  async welcome(policy: BuyerApiPolicy) {
    return (
      this.managed() &&
      policy.network === MAINNET &&
      (await this.credit?.mode()) === true
    );
  }
  managed() {
    return this.connection?.managed === true;
  }
  idle() {
    return !this.busy && !this.closed && this.keyRequests.size === 0;
  }
  policy() {
    return this.connection ? { ...this.connection.policy } : null;
  }
  assertPolicyChange(
    owner: { url: string; token: string } | undefined,
    policyId?: string,
  ) {
    if (this.busy || this.closed || this.keyRequests.size)
      throw new PaidSellerLimitError(
        'Wait for the current buyer request to finish.',
      );
    assertBuyerOwner(this.connection, owner, policyId);
  }
  disconnectForPolicyChange(
    owner: { url: string; token: string } | undefined,
    policyId?: string,
  ) {
    this.assertPolicyChange(owner, policyId);
    this.disconnect();
  }
  disconnect() {
    for (const controller of this.keyRequests.values()) controller.abort();
    this.connection = null;
    this.controller?.abort();
  }
  async connect(input: unknown, token: unknown, managed = false) {
    if (this.busy || this.closed || this.keyRequests.size > 0)
      throw new Error('Wait for the current response');
    const url = buyerEndpoint(input);
    const key = buyerToken(token);
    this.busy = true;
    try {
      const response = await this.request(new URL(BUYER_API.STATUS_PATH, url), {
        headers: { authorization: 'Bearer ' + key },
        redirect: 'error',
        signal: AbortSignal.timeout(DESKTOP_X402.STATUS_MS),
      });
      this.connection = await buyerConnection(
        response,
        url,
        key,
        managed,
        this.network,
      );
      return this.connection.policy;
    } finally {
      this.busy = false;
    }
  }
  canCheckChannels() {
    return this.connection?.reconcilesPool === true;
  }
  async reconcileReviewedPool(expected: BuyerApiPolicy) {
    const connection = this.connection;
    if (!connection?.reconcilesPool) return;
    await reconcileBuyerPool(connection, expected, this.request);
    if (this.connection !== connection) throw new Error('Unconfirmed payment');
  }
  inspectChannel(seller: BuyerSellerChoice) {
    const connection = this.connection;
    return inspectDesktopChannel(
      connection,
      seller,
      this.request,
      () => !this.closed && connection === this.connection,
      this.sink,
    );
  }
  walletBalance(payer: string) {
    return desktopWalletBalance(this.connection, payer, this.request);
  }
  prepareChannel(seller: BuyerSellerChoice) {
    const connection = this.connection;
    return prepareDesktopChannel(
      connection,
      seller,
      this.request,
      () => !this.closed && connection === this.connection,
    );
  }
  manageApiKeys(command?: BuyerApiKeyCommand) {
    if (!this.connection || this.closed || (command && this.busy))
      return Promise.reject(
        new Error('Connect the local buyer and wait for the current response'),
      );
    const connection = this.connection;
    const controller = new AbortController();
    const work = requestBuyerApiKeys(
      connection,
      this.request,
      controller.signal,
      command,
    ).then((result) => {
      if (this.closed || this.connection !== connection)
        throw new Error('Buyer connection changed');
      return result;
    });
    this.keyRequests.set(work, controller);
    return work.finally(() => {
      this.keyRequests.delete(work);
    });
  }
  async authorize(limit: string) {
    if (!this.connection || this.busy || this.closed)
      throw new Error('Connect the local buyer first');
    this.busy = true;
    try {
      return await this.budget.authorize(this.connection.policy, limit);
    } finally {
      this.busy = false;
    }
  }
  agentEndpoint() {
    if (!this.connection || this.closed)
      return Promise.reject(new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT));
    const connection = this.connection;
    const controller = new AbortController();
    const work = requestAgentEndpoint(
      connection,
      this.request,
      controller.signal,
    ).then((endpoint) => {
      if (this.closed || this.connection !== connection)
        throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
      return endpoint;
    });
    this.keyRequests.set(work, controller);
    return work.finally(() => {
      this.keyRequests.delete(work);
    });
  }
  stop(id: string) {
    if (this.requestId === id) return !!this.controller?.stop();
    this.stopped.add(id);
    return false;
  }
  send(
    id: string,
    prompt: string,
    onDelta?: (text: string) => void,
    choice?: DesktopSellerChoice,
    route?: NonNullable<BuyerApiPolicy['autoRoutes']>[number],
    replacementConfirmed = false,
    renew?: RenewSellerChoice,
    onSellerBusy?: (busy: boolean) => void,
  ) {
    if (this.stopped.has(id)) return Promise.reject(stoppedBeforeSending());
    if (this.busy || this.closed || !this.connection)
      return Promise.reject(new Error('Local buyer is unavailable'));
    if (!prompt.trim() || Buffer.byteLength(prompt) > DESKTOP_X402.MAX_PROMPT)
      return Promise.reject(new Error('Message is empty or too large'));
    this.busy = true;
    this.controller = new DesktopChatRequest(
      replacementConfirmed,
      this.listen,
      onSellerBusy,
    );
    this.requestId = id;
    const reply = measureReply(this.analytics, this.controller.signal, onDelta);
    const work = this.execute(
      this.connection,
      id,
      prompt,
      this.controller,
      reply.delta,
      choice,
      route,
      renew,
    );
    this.pending = work;
    return reply.observe(this.controller.settled(work)).finally(() => {
      this.busy = false;
      this.controller = null;
      this.requestId = null;
      this.pending = null;
    });
  }
  private async execute(
    connection: NonNullable<X402Client['connection']>,
    id: string,
    prompt: string,
    external: DesktopChatRequest,
    onDelta?: (text: string) => void,
    listed?: DesktopSellerChoice,
    route?: NonNullable<BuyerApiPolicy['autoRoutes']>[number],
    renew?: RenewSellerChoice,
  ) {
    const current = await this.budget.summary();
    external.signal.throwIfAborted();
    const seller = typeof listed === 'object' ? listed : undefined;
    const free = listed === OFFER_PRICING_KINDS.FREE;
    external.welcomeOnly =
      !!listed && !free && (await this.welcome(connection.policy));
    external.creditGranted = this.credit?.granted() === true;
    if (free || external.welcomeOnly) {
      assertFreeBudget(current, id);
      const base = policyForSeller(connection.policy, seller);
      const policy = { ...policyForRoute(base, route, !free), maxAtomic: '0' };
      return this.executeReserved(
        connection,
        id,
        prompt,
        policy,
        external,
        onDelta,
        listed,
        { explicitFree: free && !route },
      ).catch(async (error: unknown) => {
        throw external.welcomeOnly
          ? await external.creditFailure(error, policy, route, listed)
          : error;
      });
    }
    validateChoice(listed, connection.policy, current);
    await waitForPaidBuyer(connection, this.request, external.signal);
    const choice = await currentChoice(listed, renew, external.signal);
    const intent =
      choice && connection.managed && this.budget.opening
        ? randomUUID()
        : undefined;
    const reserved = await this.budget.reserve(
      id,
      choice ? connection.policy : undefined,
      intent,
    );
    const policy = policyForRoute(
      policyForSeller(reserved, seller),
      route,
      choice === BUYER_API.AUTO,
    );
    let sent = false;
    try {
      external.signal.throwIfAborted();
      sent = true;
      return await this.executeReserved(
        connection,
        id,
        prompt,
        policy,
        external,
        onDelta,
        choice,
        { intent },
      );
    } catch (error) {
      const confirmed = await external.confirmed;
      if (intent) await this.budget.recoverOpening(confirmed);
      else if (!sent || (confirmed && (await this.budget.summary()).blocked))
        await this.budget.cancelUnsent(id);
      else if (
        policy.maxAtomic === '0' &&
        (await this.budget.summary()).blocked
      )
        await this.budget.releaseFree(id);
      throw confirmed ? stoppedBeforeSending() : error;
    }
  }
  private async executeReserved(
    connection: NonNullable<X402Client['connection']>,
    id: string,
    prompt: string,
    policy: BuyerApiPolicy,
    external: DesktopChatRequest,
    onDelta?: (text: string) => void,
    choice?: DesktopSellerChoice,
    { intent, explicitFree }: { intent?: string; explicitFree?: boolean } = {},
  ) {
    const started = performance.now();
    const signal = AbortSignal.any([
      external.signal,
      AbortSignal.timeout(DESKTOP_X402.REQUEST_MS),
    ]);
    signal.throwIfAborted();
    const response = await external.post(
      connection,
      this.request,
      policy,
      prompt,
      !!onDelta,
      choice,
      intent,
      explicitFree,
      signal,
    );
    signal.throwIfAborted();
    const body =
      response.ok && onDelta
        ? await readBuyerStream(response, policy, signal, onDelta)
        : await readJson(response, true);
    signal.throwIfAborted();
    const responseMs = performance.now() - started;
    if (!response.ok) {
      const error = object(object(body).error);
      if (
        !intent &&
        !external.welcomeOnly &&
        choice !== OFFER_PRICING_KINDS.FREE &&
        (error[BUYER_API.NEVER_SENT_FIELD] === true ||
          error[BUYER_API.UNCHARGED_FIELD] === true) &&
        error.code !== PAID_BUYER_CODES.UNRESOLVED
      )
        await this.budget.cancelUnsent(id);
      throw desktopBuyerFailure(error, policy);
    }
    const kind = external.welcomeOnly ? OFFER_PRICING_KINDS.FREE : choice;
    return finishChat(this.budget, id, policy, body, kind, signal, responseMs);
  }
  async close() {
    this.closed = true;
    this.controller?.abort();
    for (const controller of this.keyRequests.values()) controller.abort();
    await Promise.allSettled(this.keyRequests.keys());
    await this.pending?.catch(() => {});
  }
}
