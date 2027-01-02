import { DEVNET } from '@gyblos/config';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { watchBalance } from '@gyblos/desktop/balance-watch';
import { AddFundsDialog } from '@gyblos/desktop/buyer-funding-view';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { MESSAGE_STATE } from '@gyblos/desktop/chat-state';
import { CHAT_FAILURE, PAYMENT_METHOD } from '@gyblos/desktop/constants';
import { FailedTurn } from '@gyblos/desktop/failed-turn';
import { FundsRecovery } from '@gyblos/desktop/funds-recovery-view';
import { NEVER_SENT_REASON } from '@gyblos/desktop/never-sent';
import { PaidSellerDialog } from '@gyblos/desktop/paid-seller-dialog-view';
import { Payments } from '@gyblos/desktop/payments-view';
import {
  RECOVERY_STATE,
  type RecoveryChannel,
} from '@gyblos/desktop/recovery-model';
import { CHAT_ROLE } from '@gyblos/desktop/ui-constants';
import { WALLET_STATUS } from '@gyblos/desktop/wallet';
import { DesktopWalletProvider } from '@gyblos/desktop/wallet-state-view';
import { emptyX402 } from '@gyblos/desktop/x402-model';

import { MONEY_WIRING_PAGE as PAGE } from './desktop-money-wiring-case';
import { CONTINUE, singleChannel } from './desktop-when-exhausted';

type ReactPorts = {
  createElement(
    type: unknown,
    props: object | null,
    ...children: unknown[]
  ): unknown;
  createRoot(root: HTMLElement): {
    render(element: unknown): void;
    unmount(): void;
  };
};
type Turn = Parameters<typeof FailedTurn>[0];
type Buyer = NonNullable<Turn['buyer']>;

const WAIT_MS = 10;
const SETTLE_MS = 100;
const LIMIT_MS = 5_000;
const CHANNEL = '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy';
const SELLER = '4zTeC5mVqWLruDexgU2mV66p9t5vCA9JyiZqdGDUspap';
const gone: RecoveryChannel = {
  channelId: CHANNEL,
  seller: SELLER,
  depositAtomic: '1000000',
  spentAtomic: '380000',
  returnAtomic: '620000',
  state: RECOVERY_STATE.GONE,
  graceSeconds: 900,
  feeLamports: '10000',
  solLamports: '20000000',
  resumesAfterRestart: false,
};
const ignore = () => {};

async function until<T>(
  observe: () => T | null | undefined | false,
  reason: string,
): Promise<T> {
  const deadline = performance.now() + LIMIT_MS;
  while (performance.now() < deadline) {
    const found = observe();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
  }
  throw new Error(reason + ': ' + document.body.innerText.slice(0, 400));
}
const findButton = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (button) =>
      button.textContent.trim() === label ||
      button.getAttribute('aria-label') === label,
  );
const button = (label: string) =>
  until(() => findButton(label), 'Missing button ' + label);
const click = async (label: string) => (await button(label)).click();

function buyer(state: Partial<Buyer['state']> = {}): Buyer {
  return {
    state: {
      summary: emptyX402(),
      policy: singleChannel(),
      channels: CONTINUE,
      ...state,
    },
    busy: false,
    settled: true,
    run: () => Promise.reject(new Error('unexpected action')),
    stop: () => Promise.resolve(),
    flush: ignore,
    refresh: () => Promise.resolve(true),
  };
}
function setFunding(balanceAtomic: string | null, idleAtomic?: string) {
  Object.assign(window, {
    desktopFunding: {
      balance: () =>
        Promise.resolve({
          network: DEVNET,
          payer: PAGE.PAYER,
          balanceAtomic,
          faucetAvailable: false,
          channelRemainingAtomic: null,
          ...(idleAtomic && { idleAtomic }),
        }),
    },
  });
}
async function mounted<T>(
  react: ReactPorts,
  element: unknown,
  use: (render: (next: unknown) => void) => Promise<T>,
) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = react.createRoot(container);
  root.render(element);
  try {
    return await use((next) => root.render(next));
  } finally {
    root.unmount();
    container.remove();
  }
}

async function failedTurns(react: ReactPorts) {
  async function pressed(
    failureReason: Turn['message']['failureReason'],
    label: string,
    continueBudgetAtomic: string = CONTINUE.continueBudgetAtomic,
  ) {
    const called: string[] = [];
    const record = (name: string) => () => called.push(name);
    const props: Turn = {
      message: {
        id: 'answer',
        role: CHAT_ROLE.ASSISTANT,
        text: '',
        tools: [],
        model: { id: 'm', name: 'm', free: false },
        state: MESSAGE_STATE.FAILED,
        paymentMethod: PAYMENT_METHOD.USDC,
        sentAt: null,
        failureReason,
      },
      buyer: buyer({ channels: { ...CONTINUE, continueBudgetAtomic } }),
      separateDraft: false,
      onReview: record('billing'),
      onCheckChannels: record('channels'),
      onConnections: record('connections'),
      onSellers: record('sellers'),
      onEdit: record('edit'),
      onSettings: record('settings'),
    };
    return mounted(react, react.createElement(FailedTurn, props), async () => {
      await click(label);
      return called;
    });
  }
  setFunding('2000000');
  return {
    refusedSeller: await pressed(
      NEVER_SENT_REASON.FEE_PAYER_RENT,
      'Review sellers',
    ),
    declined: await pressed(CHAT_FAILURE.DECLINED, 'Edit question'),
    limited: await pressed(CHAT_FAILURE.CONTINUE_LIMIT, 'Raise limit'),
    unlimited: await pressed(
      CHAT_FAILURE.CONTINUE_LIMIT,
      'Check channels',
      NO_SPENDING_CAP_ATOMIC,
    ),
  };
}

async function paidPick(
  react: ReactPorts,
  balanceAtomic: string,
  idleAtomic?: string,
) {
  setFunding(balanceAtomic, idleAtomic);
  let confirmed: unknown[] | undefined;
  return mounted(
    react,
    react.createElement(PaidSellerDialog, {
      model: { id: 'm', name: 'm', offerId: 'offer-a' },
      buyer: buyer(),
      close: ignore,
      review: ignore,
      addFunds: ignore,
      chooseAnother: ignore,
      confirm: (...args: unknown[]) => {
        confirmed = args;
      },
    }),
    () => until(() => confirmed, 'The pick was never confirmed'),
  );
}

async function fundsRecovery(react: ReactPorts) {
  const started: unknown[][] = [];
  let changed = ignore;
  let ready = false;
  const wallet = () =>
    ready
      ? {
          status: WALLET_STATUS.READY,
          address: PAGE.PAYER,
          backupVerified: true,
          fundingEnabled: false,
        }
      : {
          status: WALLET_STATUS.LOCKED,
          address: null,
          backupVerified: false,
          fundingEnabled: false,
        };
  Object.assign(window, {
    desktopRecovery: {
      list: () => Promise.resolve([gone]),
      start: (...args: unknown[]) => {
        started.push(args);
        return Promise.resolve(null);
      },
    },
    desktopWallet: {
      collection: () =>
        Promise.resolve({ wallet: wallet(), wallets: ready ? [wallet()] : [] }),
      onChanged: (listener: () => void) => {
        changed = listener;
        return ignore;
      },
    },
  });
  return mounted(
    react,
    react.createElement(
      DesktopWalletProvider,
      null,
      react.createElement(FundsRecovery, {
        network: SOLANA_NETWORKS.DEVNET,
        close: ignore,
      }),
    ),
    async () => {
      await click('Recover deposit');
      const label = 'Recover 0.62 USDC';
      const lockedDisabled = (await button(label)).disabled;
      ready = true;
      changed();
      await until(
        () => findButton(label)?.disabled === false,
        'An unlocked wallet cannot recover',
      );
      await click(label);
      await until(() => started.length > 0, 'The recovery never started');
      return { lockedDisabled, started };
    },
  );
}

async function billing(react: ReactPorts) {
  setFunding(null);
  let addFunds = 0;
  const actions: unknown[] = [];
  const chat = new ChatController('first', () => 1);
  const page = (view: Buyer) =>
    react.createElement(Payments, {
      chat,
      x402: view,
      onOpenChat: ignore,
      onChat: ignore,
      onSettings: ignore,
      onConnections: ignore,
      onBackup: ignore,
      onAddFunds: () => addFunds++,
      notify: ignore,
    });
  const external: Buyer = {
    ...buyer({
      summary: { ...emptyX402(), active: true, limitAtomic: '1000' },
    }),
    run: (input) => {
      actions.push(input);
      return Promise.resolve(null);
    },
  };
  const managed = (policyId: string) =>
    buyer({
      managed: true,
      policy: {
        ...singleChannel(),
        policyId,
        autoRoutes: [{ id: 'auto', modelId: 'm', maxTokens: 128 }],
      },
    });
  const unsaved = () => document.body.innerText.includes('Unsaved changes');
  return mounted(react, page(external), async (render) => {
    for (const section of ['Balance', 'Payment methods']) {
      const add = await until(
        () =>
          [
            ...document.querySelectorAll<HTMLButtonElement>(
              `section[aria-label="${section}"] button`,
            ),
          ].find((found) => found.textContent.trim() === 'Add funds'),
        'Missing Add funds in ' + section,
      );
      add.click();
    }
    await click('Finish session');
    render(page(managed(singleChannel().policyId)));
    await until(
      () => findButton('Use paid models')?.disabled === false,
      'The paid switch stayed off',
    );
    await click('Use paid models');
    await until(unsaved, 'The edit was not kept');
    render(page(managed(PAGE.OTHER_POLICY)));
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    return { addFunds, actions, editKeptForNewPolicy: unsaved() };
  });
}

async function addFundsPace(react: ReactPorts) {
  setFunding('0');
  const timer = window.setTimeout;
  const delays = new Set<number | undefined>();
  const stop = watchBalance(() => Promise.resolve('0'));
  Object.assign(window, {
    setTimeout: (run: () => void, ms?: number) => {
      delays.add(ms);
      return timer(run, ms);
    },
  });
  try {
    return await mounted(
      react,
      react.createElement(AddFundsDialog, { payer: PAGE.PAYER, close: ignore }),
      async () => {
        await until(
          () => document.querySelector('dialog[open]'),
          'Add funds never opened',
        );
        return [...delays];
      },
    );
  } finally {
    Object.assign(window, { setTimeout: timer });
    stop();
  }
}

export async function startMoneyWiringPage(react: ReactPorts) {
  let result: object;
  try {
    result = {
      failedTurns: await failedTurns(react),
      fundedPick: await paidPick(react, '2000000'),
      idlePick: await paidPick(react, '0', '2000000'),
      fundsRecovery: await fundsRecovery(react),
      billing: await billing(react),
      addFundsPace: await addFundsPace(react),
    };
  } catch (error) {
    result = { failure: String(error) };
  }
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = PAGE.RESULT_ID;
  output.textContent = JSON.stringify(result);
  const root = document.createElement('div');
  root.id = 'root';
  root.append(output);
  document.body.append(root);
  document.documentElement.dataset.probePassed = 'done';
}
