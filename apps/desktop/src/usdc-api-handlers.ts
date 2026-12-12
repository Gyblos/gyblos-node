import {
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  AgentSetupError,
} from '@gyblos/node/agent-setup';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { parseBuyerApiKeyCommand } from '@gyblos/protocol/buyer-api-keys';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import {
  readAgentKey,
  removeAgentKeys,
  storeAgentKey,
} from './agent-key-files';
import {
  AgentKeyError,
  connectAgent,
  type AgentSetupFiles,
} from './agent-setup-host';
import { apiExample } from './api-example';
import { usdcApiFailure, type UsdcApiReport } from './usdc-api-diagnostics';
import {
  emptyUsdcApi,
  USDC_API_ACTION,
  type UsdcApiState,
} from './usdc-api-model';
import type { X402Client } from './x402-client';
import {
  USDC_AGENT_ERRORS,
  USDC_API,
  USDC_API_DIAGNOSTIC_CODES,
  USDC_API_DIAGNOSTIC_PHASES,
} from './x402/constants';

type Owner = { contents: unknown; mainFrame(): unknown; destroyed(): boolean };
type Client = Pick<X402Client, 'manageApiKeys' | 'policy'> &
  Partial<Pick<X402Client, 'agentEndpoint' | 'reconcileReviewedPool'>>;
type Sender = { sender: unknown; senderFrame: unknown };
type KeyRow = { id: string; revoked: boolean };
class UsdcApiHost {
  private readonly secrets = new Map<string, string>();
  private readonly creating = new Map<
    string,
    { monotonic: number; wall: number }
  >();
  private readonly unstored = new Set<string>();
  private state = emptyUsdcApi();
  private busy = false;
  private closed = false;
  private binding: BuyerApiPolicy | null = null;
  constructor(
    private readonly client: Client,
    private readonly owner: Owner,
    private readonly copy: (value: string, secret: boolean) => void,
    private readonly files: AgentSetupFiles | undefined,
    private readonly report: UsdcApiReport,
  ) {}
  close() {
    this.closed = true;
    this.secrets.clear();
    this.creating.clear();
    this.unstored.clear();
  }
  private current() {
    const policy = this.client.policy();
    if (
      !policy ||
      !this.binding ||
      policy.network !== this.binding.network ||
      policy.mint !== this.binding.mint ||
      policy.payer !== this.binding.payer
    ) {
      if (
        policy &&
        this.binding &&
        (policy.network !== this.binding.network ||
          policy.mint !== this.binding.mint)
      ) {
        this.secrets.clear();
        this.creating.clear();
      }
      this.state = emptyUsdcApi();
      this.binding = policy ?? this.binding;
    }
    return policy;
  }
  private async refresh(command?: Parameters<X402Client['manageApiKeys']>[0]) {
    const result = await this.client.manageApiKeys(command);
    this.binding = this.client.policy();
    if (
      this.closed ||
      !this.binding ||
      this.binding.network !== result.snapshot.scope.network ||
      this.binding.mint !== result.snapshot.scope.mint ||
      this.binding.payer !== result.snapshot.scope.payer
    )
      throw new Error('Buyer changed');
    if (result.created) {
      this.secrets.set(result.created.id, result.created.secret);
      this.creating.set(result.created.id, {
        monotonic: performance.now() + USDC_API.CREATE_COPY_MS,
        wall: Date.now() + USDC_API.CREATE_COPY_MS,
      });
      if (this.files) this.unstored.add(result.created.id);
    }
    for (const key of result.snapshot.keys)
      if (key.revoked) {
        this.secrets.delete(key.id);
        this.creating.delete(key.id);
        this.unstored.delete(key.id);
      }
    const revoked = new Set(
      result.snapshot.keys.filter((key) => key.revoked).map((key) => key.id),
    );
    if (this.files && revoked.size) {
      const complete = await removeAgentKeys(this.files.profile, (file) =>
        revoked.has(file.id),
      ).catch(() => false);
      if (!complete && command)
        this.report(
          USDC_API_DIAGNOSTIC_PHASES.REMOVE,
          USDC_API_DIAGNOSTIC_CODES.KEY_FILE_REMOVE_FAILED,
        );
    }
    if (command) await this.storeKeys(result.snapshot.keys);
    this.state = {
      snapshot: result.snapshot,
      policyId: this.binding.policyId,
      url: result.url,
      model: result.model,
      copyable: result.snapshot.keys
        .filter((key) => !key.revoked && this.copyable(key.id))
        .map((key) => key.id),
      error: null,
      keyFileUnsaved: this.keyFileUnsaved(result.snapshot.keys),
      ...(this.state.policyId === this.binding.policyId && this.state.setup
        ? { setup: this.state.setup }
        : {}),
    };
    return structuredClone(this.state);
  }
  private liveUnstored(keys: readonly KeyRow[]) {
    return [...this.unstored].filter((id) =>
      keys.some((key) => key.id === id && !key.revoked),
    );
  }
  private async storeKeys(keys: readonly KeyRow[]) {
    if (!this.files) return;
    for (const id of this.liveUnstored(keys)) {
      const secret = this.secrets.get(id);
      if (secret === undefined) {
        this.unstored.delete(id);
        continue;
      }
      const saved = await storeAgentKey(this.files.profile, id, secret).then(
        () => true,
        () => false,
      );
      if (saved) this.unstored.delete(id);
      else
        this.report(
          USDC_API_DIAGNOSTIC_PHASES.STORE,
          USDC_API_DIAGNOSTIC_CODES.KEY_FILE_STORE_FAILED,
        );
    }
  }
  private keyFileUnsaved(keys: readonly KeyRow[]) {
    return this.liveUnstored(keys).some((id) => this.secrets.has(id));
  }
  private copyable(id: string) {
    const deadline = this.creating.get(id);
    return (
      deadline !== undefined &&
      deadline.monotonic > performance.now() &&
      deadline.wall > Date.now()
    );
  }
  private finishCreate(input: Record<string, unknown>, policyId: string) {
    if (
      input.policyId !== policyId ||
      Object.keys(input).sort().join(',') !== 'action,id,policyId' ||
      typeof input.id !== 'string' ||
      !BUYER_API.POLICY_PATTERN.test(input.id)
    )
      return { ...structuredClone(this.state), error: 'Invalid key action' };
    this.creating.delete(input.id);
    this.state = {
      ...this.state,
      copyable: this.state.copyable.filter((id) => id !== input.id),
    };
    return structuredClone(this.state);
  }
  private async copyConnection(input: Record<string, unknown>) {
    if (
      Object.keys(input).sort().join(',') !== 'action,id,policyId' ||
      typeof input.id !== 'string' ||
      !BUYER_API.POLICY_PATTERN.test(input.id)
    )
      throw new Error('Invalid key action');
    await this.refresh();
    const key = this.state.snapshot?.keys.find(
      (key) => key.id === input.id && !key.revoked,
    );
    if (!key || !this.state.url || !this.state.model)
      throw new Error('API key is unavailable');
    if (input.action === USDC_API_ACTION.COPY_URL)
      this.copy(this.state.url, false);
    else if (input.action === USDC_API_ACTION.COPY_KEY) {
      const secret = this.secrets.get(key.id);
      if (!secret || !this.copyable(key.id))
        return {
          ...structuredClone(this.state),
          error: 'The full key can no longer be copied.',
        };
      this.copy(secret, true);
    } else if (input.action === USDC_API_ACTION.COPY_EXAMPLE)
      this.copy(
        apiExample({ url: this.state.url, model: this.state.model }),
        false,
      );
    else throw new Error('Unsupported key action');
    return structuredClone(this.state);
  }
  private request(event: Sender, args: readonly unknown[]) {
    if (
      this.closed ||
      this.owner.destroyed() ||
      event.sender !== this.owner.contents ||
      event.senderFrame !== this.owner.mainFrame() ||
      args.length !== 1 ||
      !args[0] ||
      typeof args[0] !== 'object' ||
      Array.isArray(args[0])
    )
      throw new Error('Unsupported API key request');
    return Object.fromEntries(Object.entries(args[0]));
  }
  async run(event: Sender, args: readonly unknown[]): Promise<UsdcApiState> {
    const input = this.request(event, args);
    const policy = this.current();
    if (!policy) return emptyUsdcApi();
    if (input.action === USDC_API_ACTION.FINISH_CREATE)
      return this.finishCreate(input, policy.policyId);
    if (this.busy)
      return {
        ...structuredClone(this.state),
        error: 'A key action is in progress.',
      };
    this.busy = true;
    try {
      if (
        input.action === USDC_API_ACTION.STATUS &&
        Object.keys(input).length === 1
      )
        return await this.refresh();
      if (input.policyId !== policy.policyId)
        throw new Error('Buyer changed. Refresh first.');
      if (input.action === USDC_API_ACTION.WRITE_AGENT)
        return await this.agentSetup(input);
      if (input.action === USDC_API_ACTION.CHECK_PAYMENTS) {
        await this.client.reconcileReviewedPool?.(policy).catch(() => {});
        return await this.refresh();
      }
      const { policyId: _policyId, ...command } = input;
      if (
        input.action === USDC_API_ACTION.CREATE ||
        input.action === USDC_API_ACTION.REVOKE
      )
        return await this.refresh(parseBuyerApiKeyCommand(command));
      return await this.copyConnection(input);
    } catch (error) {
      if (error instanceof AgentSetupError || error instanceof AgentKeyError) {
        const { setup: _setup, ...state } = this.state;
        this.state = state;
      }
      return {
        ...structuredClone(this.state),
        error:
          error instanceof AgentKeyError
            ? USDC_AGENT_ERRORS[error.reason]
            : error instanceof AgentSetupError &&
                error.code === AGENT_SETUP_CODES.ENDPOINT
              ? 'Could not read the models served by the local buyer. Start the buyer and refresh; no model was substituted.'
              : error instanceof AgentSetupError &&
                  error.code === AGENT_SETUP_CODES.FILE
                ? USDC_AGENT_ERRORS.FILE
                : 'Could not confirm API key status. Check Billing and refresh before using the connection.',
      };
    } finally {
      this.busy = false;
    }
  }
  private async agentSetup(input: Record<string, unknown>) {
    const tool = Object.values(AGENT_TOOLS).find((tool) => tool === input.tool);
    if (
      Object.keys(input).sort().join(',') !== 'action,id,policyId,tool' ||
      !tool ||
      typeof input.id !== 'string' ||
      !this.client.agentEndpoint ||
      !this.files
    )
      throw new Error('Invalid agent setup');
    await this.refresh();
    const endpoint = await this.client.agentEndpoint();
    await this.refresh();
    if (
      this.closed ||
      this.client.policy()?.policyId !== input.policyId ||
      this.state.snapshot?.blocked ||
      !this.state.snapshot?.keys.some(
        (key) => key.id === input.id && !key.revoked,
      )
    )
      throw new Error('Agent key is unavailable');
    const keys = this.state.snapshot?.keys ?? [];
    await this.storeKeys(keys);
    this.state = { ...this.state, keyFileUnsaved: this.keyFileUnsaved(keys) };
    const secret =
      this.secrets.get(input.id) ??
      (await readAgentKey(this.files.profile, input.id).catch(() => undefined));
    if (!secret) throw new AgentKeyError('KEY_MISSING');
    const { preview: setup, previousRemoved } = await connectAgent(
      tool,
      endpoint,
      { id: input.id, secret },
      this.files,
    );
    if (!previousRemoved)
      this.report(
        USDC_API_DIAGNOSTIC_PHASES.REMOVE,
        USDC_API_DIAGNOSTIC_CODES.KEY_FILE_REMOVE_FAILED,
      );
    this.state = {
      ...this.state,
      setup,
      keyFileUnsaved: this.keyFileUnsaved(keys),
    };
    return structuredClone(this.state);
  }
}
export function createUsdcApiHandlers(
  client: Client,
  owner: Owner,
  copy: (value: string, secret: boolean) => void,
  files?: AgentSetupFiles & { sink?: DiagnosticSink },
) {
  return new UsdcApiHost(
    client,
    owner,
    copy,
    files,
    usdcApiFailure(files?.sink),
  );
}
