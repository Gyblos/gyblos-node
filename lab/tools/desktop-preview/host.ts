// Browser-only example data for the unchanged desktop renderer. No network, keys or filesystem APIs.
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { apiExample } from '@gyblos/desktop/api-example';
import {
  projectChatArchive,
  type ChatArchiveSave,
} from '@gyblos/desktop/chat-archive-model';
import { ChatArchiveSaveDecoder } from '@gyblos/desktop/chat-archive-store';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { LOCAL_NODE_STATE } from '@gyblos/desktop/node-status';
import {
  RESPONSE_COST_KIND,
  RESPONSE_COST_UNIT,
} from '@gyblos/desktop/response-metrics';
import type { DesktopUpdate } from '@gyblos/desktop/update-check';
import {
  emptyUsdcApi,
  parseUsdcApiState,
  USDC_AGENT_ERRORS,
  USDC_API_ACTION,
  type UsdcApiState,
} from '@gyblos/desktop/usdc-api-model';
import { windowPlatform } from '@gyblos/desktop/window-chrome';
import {
  emptyX402,
  parseX402Result,
  X402_ACTION,
  type X402Record,
} from '@gyblos/desktop/x402-model';
import { AGENT_TOOLS } from '@gyblos/node/agent-setup-constants';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { accountBudgetSnapshot, accountLimitError } from './account-budget';
import { previewAgentModel, previewAgentSetup } from './agent-setup';
import {
  exampleAnswer,
  previewChatAgeDays,
  previewChatSeed,
  previewChatTitles,
  seedContinuedTurn,
  seedFailedTurn,
  seedMarkdownAnswer,
  seedThinkingAnswer,
  sharedReviewFailure,
} from './chat-seed';
import { PREVIEW, PREVIEW_FAILURE, PREVIEW_ONBOARDING } from './constants';
import { exampleKeys } from './example-keys';
import {
  previewChannelBudgetAtomic,
  previewChannelLimitReviewed,
  previewChannelsBridge,
  previewExhaustedFixture,
  previewExhaustedSendGate,
  previewFunding,
  previewMaxChannels,
  previewShortWalletFixture,
  previewShortWalletSendGate,
} from './funding';
import { requestObject as read } from './input';
import { PREVIEW_ANSWER } from './markdown-sample';
import { previewOnboarding } from './onboarding-bridge';
import { previewNetwork, previewRecovery } from './recovery';
import { previewDesktopCatalog, previewSellerLabel } from './seller-listings';
import { previewWallet } from './wallet-host';

export function createPreviewHost(search: string) {
  const query = new URLSearchParams(search);
  const failedTurn = query.get('review') === PREVIEW_FAILURE.SHARED;
  const ready = query.get('connection-state') !== 'unconfigured';
  const example = '00000000-0000-4000-8000-000000000001';
  const now = Date.now();
  const model = previewAgentModel;
  const chatModel = {
    id: model,
    catalogId: MODEL_IDS.QWEN3_0_6B,
    name: model,
    free: true,
  };
  const payer = '11111111111111111111111111111111';
  const scope = { network: DEVNET, mint: DEVNET_USDC, payer };
  const policy: BuyerApiPolicy = {
    version: BUYER_API.VERSION,
    policyId: example,
    model,
    maxTokens: 256,
    ...BUYER_SESSION_DEFAULT_POLICY,
    renewalBudgetAtomic: '5000000',
    maxAtomic: query.get('seller-budget') === 'ready' ? '10000' : '0',
    ...scope,
  };
  const sessionId = '00000000-0000-4000-8000-000000000003';
  let connected = ready;
  let active = ready && query.get('seller-budget') !== 'ready';
  let authorized = ready;
  const limitQuery = query.get('limit');
  let limitAtomic = limitQuery === '0' ? '0' : '1000000';
  let limited =
    limitQuery === 'set' || limitQuery === '0' || limitQuery === 'used';
  let generation = 0;
  let selectedHome = ready;
  let continueAtomic: string | null = previewChannelLimitReviewed(query)
    ? previewChannelBudgetAtomic(query)
    : null;
  const fresh = query.get(PREVIEW_ONBOARDING.QUERY) === PREVIEW_ONBOARDING.NEW;
  let keys = exampleKeys(fresh || query.get('keys') === 'empty');
  let setup: UsdcApiState['setup'];
  const clone = <T>(value: T) => structuredClone(value);
  const answer = exampleAnswer(model);
  const conversations = new ChatController('preview-first-chat');
  const records: X402Record[] = [];
  function recordFreeReply(id: string, at: number) {
    records.push({
      id,
      sessionId,
      at,
      chargeAtomic: '0',
      transaction: null,
      free: true,
      policy,
    });
  }
  const tenChats = query.get('review') === 'ten-chats';
  const titles = previewChatTitles(tenChats);
  const seeded: string[] = [];
  function exampleChat(title: string, receiptId: string, ageDays: number) {
    const conversationId = conversations.getSnapshot().activeId;
    seeded.push(conversationId);
    conversations.startPayment(title, chatModel, receiptId, sessionId);
    conversations.completePayment(
      conversationId,
      receiptId,
      answer,
      chatModel,
      {
        inputTokens: 86,
        outputTokens: 144,
        firstTokenMs: null,
        generationMs: null,
        responseMs: 1840,
        cost: {
          amount: '0',
          unit: RESPONSE_COST_UNIT.USDC,
          kind: RESPONSE_COST_KIND.SETTLED,
        },
      },
    );
    recordFreeReply(
      receiptId,
      now - ageDays * PREVIEW.dayMs - PREVIEW.minuteMs,
    );
  }
  for (const [index, title] of titles.entries()) {
    exampleChat(title, crypto.randomUUID(), previewChatAgeDays(index));
    conversations.newChat(crypto.randomUUID());
  }
  Object.assign(window, { previewChatSeed: previewChatSeed(seeded) });
  if (
    !seedContinuedTurn(
      conversations,
      chatModel,
      sessionId,
      query.get('review'),
    ) &&
    !seedFailedTurn(conversations, chatModel, sessionId, query.get('review')) &&
    !seedMarkdownAnswer(
      conversations,
      chatModel,
      sessionId,
      query.get(PREVIEW_ANSWER.QUERY),
    ) &&
    !seedThinkingAnswer(
      conversations,
      sessionId,
      query.get(PREVIEW_ANSWER.QUERY),
    )
  )
    exampleChat(
      'How can I use Gyblos in my coding tools?',
      'preview-free-reply',
      0,
    );
  let archive = projectChatArchive(conversations.getSnapshot());
  const archiveSaves = new ChatArchiveSaveDecoder();

  const desktopWindow = { platform: windowPlatform(PREVIEW.platform) };
  const desktopConversations = {
    load: async () => ({
      available: true,
      generation: 1,
      savedSequence: generation,
      archive: clone(archive),
    }),
    status: async () => ({
      available: true,
      generation: 1,
      savedSequence: generation,
    }),
    save: async (request: ChatArchiveSave) => {
      const decoded = archiveSaves.decode(request);
      if (!decoded)
        return { available: false, generation: 0, savedSequence: generation };
      archiveSaves.accept(decoded);
      archive = clone(decoded.archive);
      generation = request.sequence;
      return { available: true, generation: 1, savedSequence: generation };
    },
  };
  const desktopWallet = previewWallet(query, payer);
  previewShortWalletFixture(query, payer, previewSellerLabel(model, now));
  previewExhaustedFixture(query, previewSellerLabel(model, now));
  const shortWallet = query.get('review') === PREVIEW_FAILURE.SHORT_WALLET;
  const requestedNode = query.get('node-state');
  let nodeState =
    Object.values(LOCAL_NODE_STATE).find((value) => value === requestedNode) ??
    LOCAL_NODE_STATE.READY;
  let readyAt: number | null = null;
  const desktopNode = {
    summary: async () => {
      if (readyAt !== null && Date.now() >= readyAt) {
        nodeState = LOCAL_NODE_STATE.READY;
        readyAt = null;
      }
      return nodeState;
    },
    retry: async () => {
      if (
        nodeState === LOCAL_NODE_STATE.ERROR ||
        nodeState === LOCAL_NODE_STATE.STOPPED
      ) {
        nodeState = LOCAL_NODE_STATE.STARTING;
        readyAt = Date.now() + PREVIEW.nodeStartupMs;
      }
      return nodeState;
    },
  };
  const update: Pick<DesktopUpdate, 'available'> = {
    available: query.get('update') === 'available' ? PREVIEW.nextVersion : null,
  };
  const desktopUpdate = { run: async () => update };
  const desktopCatalog = previewDesktopCatalog(model, now);

  const accountBudget = () => ({
    ...accountBudgetSnapshot(limitAtomic, records, limited),
    ...(limitQuery === 'used' && { spentAtomic: '2000000' }),
  });
  function buyerState() {
    return parseX402Result({
      summary: {
        ...emptyX402(),
        active,
        blocked: failedTurn,
        policy: connected ? policy : null,
        sessionId: authorized ? sessionId : null,
        limitAtomic,
        spentAtomic: accountBudget().spentAtomic,
        records: authorized ? records : [],
      },
      policy: connected ? policy : null,
      homeSelected: selectedHome,
      ...(continueAtomic !== null && {
        channels: {
          whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
          continueBudgetAtomic: continueAtomic,
          maxChannels: previewMaxChannels(query),
        },
      }),
    });
  }
  const desktopX402 = {
    onProgress: () => () => {},
    onPayer: () => () => {},
    run: async (input: unknown) => {
      const request = read(input);
      if (
        request.action === X402_ACTION.START_BUYER ||
        request.action === X402_ACTION.CONNECT
      ) {
        if (!connected && policy.maxAtomic === '0') {
          active = true;
          authorized = true;
        }
        connected = true;
        selectedHome = true;
      }
      if (
        request.action === X402_ACTION.CONFIGURE_PAID &&
        typeof request.maxAtomic === 'string'
      ) {
        policy.maxAtomic = request.maxAtomic;
        policy.policyId = crypto.randomUUID();
        active = false;
        connected = true;
      }
      if (request.action === X402_ACTION.CONFIGURE_WHEN_EXHAUSTED) {
        const setting = read(request.setting);
        if (
          setting.mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
          typeof setting.budgetAtomic === 'string'
        ) {
          continueAtomic = setting.budgetAtomic;
          Object.assign(window, { previewContinueLimit: continueAtomic });
        }
      }
      if (request.action === X402_ACTION.AUTHORIZE) {
        if (!connected || typeof request.limitAtomic !== 'string')
          return { ...buyerState(), error: 'Chat budget unavailable.' };
        const error = accountLimitError(
          request.limitAtomic,
          accountBudget().spentAtomic,
        );
        if (error) return { ...buyerState(), error };
        limitAtomic = request.limitAtomic;
        limited = true;
        active = true;
        authorized = true;
      }
      if (request.action === X402_ACTION.FINISH) {
        active = false;
        limited = false;
      }
      if (request.action === X402_ACTION.COPY_PAYER)
        await navigator.clipboard.writeText(payer);
      if (request.action === X402_ACTION.COPY_MINT)
        await navigator.clipboard.writeText(DEVNET_USDC);
      if (failedTurn && request.action === X402_ACTION.SEND)
        return { ...buyerState(), ...sharedReviewFailure };
      if (request.action === X402_ACTION.SEND) {
        const gate = shortWallet
          ? previewShortWalletSendGate(query, request)
          : previewExhaustedSendGate(request);
        if (gate) return { ...buyerState(), ...gate };
        await new Promise((resolve) =>
          window.setTimeout(resolve, PREVIEW.replyDelayMs),
        );
        if (
          typeof request.id === 'string' &&
          !records.some((record) => record.id === request.id)
        )
          recordFreeReply(request.id, Date.now());
        return {
          ...buyerState(),
          reply: {
            text: answer,
            model,
            metrics: {
              inputTokens: 86,
              outputTokens: 144,
              firstTokenMs: null,
              generationMs: null,
              responseMs: 1840,
              cost: {
                amount: '0',
                unit: RESPONSE_COST_UNIT.USDC,
                kind: RESPONSE_COST_KIND.SETTLED,
              },
            },
          },
        };
      }
      return buyerState();
    },
  };
  function apiState() {
    if (!connected) return emptyUsdcApi();
    return parseUsdcApiState({
      snapshot: {
        version: BUYER_API_KEYS.VERSION,
        scope,
        keys,
        blocked: false,
      },
      policyId: example,
      url: 'http://127.0.0.1:8000/v1',
      model,
      copyable: keys.filter((key) => !key.revoked).map((key) => key.id),
      error: null,
      keyFileUnsaved: false,
      ...(setup ? { setup } : {}),
    });
  }
  const desktopUsdcApiKeys = {
    run: async (input: unknown) => {
      const request = read(input);
      if (
        request.action === USDC_API_ACTION.CREATE &&
        typeof request.name === 'string' &&
        typeof request.limitAtomic === 'string'
      )
        keys = [
          ...keys,
          {
            id: crypto.randomUUID(),
            name: request.name,
            limitAtomic: request.limitAtomic,
            spentAtomic: '0',
            settledAtomic: '0',
            approvedAtomic: '0',
            reservedAtomic: '0',
            revoked: false,
            hint: 'Nw2e',
          },
        ];
      if (request.action === USDC_API_ACTION.REVOKE)
        keys = keys.map((key) =>
          key.id === request.id ? { ...key, revoked: true } : key,
        );
      if (request.action === USDC_API_ACTION.COPY_KEY)
        await navigator.clipboard.writeText('PREVIEW_ONLY_NOT_A_VALID_API_KEY');
      if (request.action === USDC_API_ACTION.COPY_URL)
        await navigator.clipboard.writeText('http://127.0.0.1:8000/v1');
      if (request.action === USDC_API_ACTION.COPY_EXAMPLE)
        await navigator.clipboard.writeText(
          apiExample({ url: 'http://127.0.0.1:8000/v1', model }),
        );
      if (request.action === USDC_API_ACTION.WRITE_AGENT) {
        const tool =
          Object.values(AGENT_TOOLS).find((tool) => tool === request.tool) ??
          AGENT_TOOLS.OPENCODE;
        if (query.get('connect') === 'error')
          return { ...apiState(), error: USDC_AGENT_ERRORS.FILE };
        setup = previewAgentSetup(
          tool,
          typeof request.id === 'string' ? request.id : example,
        );
      }
      return apiState();
    },
  };

  return {
    desktopFunding: previewFunding(payer, () => continueAtomic),
    desktopChannels: previewChannelsBridge(),
    desktopNetwork: previewNetwork(),
    desktopOnboarding: previewOnboarding(query),
    desktopRecovery: previewRecovery(),
    desktopWindow,
    desktopConversations,
    desktopWallet,
    desktopNode,
    desktopUpdate,
    desktopCatalog,
    desktopX402,
    previewAccountBudget: { current: accountBudget, baseline: accountBudget() },
    desktopUsdcApiKeys,
  };
}
