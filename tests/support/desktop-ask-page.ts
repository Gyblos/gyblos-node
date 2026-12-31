import { requestBuyerFundingRefresh } from '@gyblos/desktop/buyer-funding-refresh';
import type { DesktopChannel } from '@gyblos/desktop/channels-model';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { submitTurn, type SendContext } from '@gyblos/desktop/chat-send';
import { ComposerFunding } from '@gyblos/desktop/composer-funding-view';
import { StatusBalance } from '@gyblos/desktop/status-balance-view';
import { observeBuyerFunding } from '@gyblos/desktop/use-buyer-funding';
import { useChatFunding } from '@gyblos/desktop/use-chat-funding';
import { useX402 } from '@gyblos/desktop/use-x402';
import {
  emptyX402,
  X402_ACTION,
  type X402Progress,
} from '@gyblos/desktop/x402-model';

import { depositMoves, DEPOSITS } from './desktop-deposit-moves';
import {
  moneyChannel as channel,
  MONEY_CASE,
  MONEY_PAGE,
  OTHER_PAYER,
  PAYER,
  wallet,
} from './desktop-money-case';
import { installHost, seen, sleep, SPEED, text } from './desktop-money-host';
import { firstReadsEnd } from './desktop-money-settle';
import { WATCHED_ASKS, WatchedWallet } from './desktop-money-watch';

type ReactPorts = {
  createElement(
    type: unknown,
    props: object | null,
    ...rest: unknown[]
  ): unknown;
  createRoot(root: HTMLElement): { render(element: unknown): void };
};
type Step = [second: number, run: () => void];

const SECOND_MS = 1000;
const TICK_MS = 2;
const model = {
  id: 'offer',
  offerId: 'offer',
  name: 'model',
  free: false,
  input: 1,
  output: 2,
  prices: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '2' },
};
const policy = { payer: PAYER, depositAtomic: '1000000', maxAtomic: '1000000' };
const nothing = { summary: { ...emptyX402(), available: true }, policy: null };

const chat = new ChatController('chat');
let buyer: ReturnType<typeof useX402>;
let question = '';
let answer: (result: unknown) => void = () => {};
const heard = new Set<(progress: X402Progress) => void>();

function installBuyer() {
  window.desktopX402 = {
    run: (input) => {
      const sent =
        !!input &&
        typeof input === 'object' &&
        'action' in input &&
        input.action === X402_ACTION.SEND;
      if (!sent) return Promise.resolve(nothing);
      question = 'id' in input ? String(input.id) : '';
      return new Promise((resolve) => (answer = () => resolve(nothing)));
    },
    onProgress: (listener) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    onPayer: () => () => {},
  };
}

function page({ createElement }: ReactPorts) {
  buyer = useX402();
  const { busy } = buyer;
  const { shown, loading } = useChatFunding({
    active: true,
    payer: PAYER,
    offerId: 'offer',
    busy,
  });
  return createElement(
    'main',
    null,
    createElement(WatchedWallet, { payer: PAYER }),
    createElement(StatusBalance, {
      payer: PAYER,
      buyerBusy: busy,
      refreshStatus: () => Promise.resolve(true),
      onPayments: () => {},
      notify: () => {},
    }),
    createElement(
      'section',
      { id: 'chat' },
      createElement(ComposerFunding, { buyer, checking: loading, ...shown }),
    ),
  );
}

function cast<T>(value: unknown): T {
  return value as T;
}
function ask() {
  chat.setDraft('the question');
  const none = () => {};
  void submitTurn(
    cast<SendContext>({
      chat,
      session: chat.getSnapshot().sessions[0],
      x402: { ...buyer, state: { ...buyer.state, policy } },
      model,
      composerModel: model,
      freeOnly: false,
      x402Ready: true,
      pinnedPaid: true,
      canSend: true,
      busy: false,
      confirmedPolicy: 'policy',
      observe: async () =>
        (await observeBuyerFunding(PAYER, model.offerId)).funding,
      refreshFunding: () => void observeBuyerFunding(PAYER),
      chosenTools: [],
      allowedTools: [],
      captureComposer: none,
      discardTransition: none,
      followLatest: none,
      focusComposer: none,
    }),
    false,
  );
}
const say = () => {
  for (const listener of [...heard]) listener({ id: question, text: 'word ' });
};
const end = (usedAtomic?: string) => () => {
  if (usedAtomic) wallet.channels = [channel(false, usedAtomic)];
  answer(null);
};
const onChain = (depositAtomic = '1000000', channelId = PAYER) => [
  { channelId, depositAtomic, heldAtomic: depositAtomic },
];
const receive = (atomic: string) => () => {
  wallet.atomic = atomic;
  void observeBuyerFunding(PAYER);
};
const refuse = (atomic: string) => () => {
  wallet.scanFails = true;
  receive(atomic)();
};

const QUESTION_SECONDS = 100;

function movesDeposit(index: number): Step[] {
  const { channelId, deposit } = DEPOSITS[index]!;
  const journal = depositMoves(index);
  const lists = (rows: DesktopChannel[]) => () => (wallet.channels = rows);
  const moved = (held: ReturnType<typeof onChain>, atomic: number) => () => {
    wallet.onChain = held;
    receive(String(atomic))();
  };
  const closes: Step[] = [
    [2, lists(journal.returning)],
    [6, moved([], deposit)],
    [10, lists(journal.settled)],
  ];
  const steps: Step[] = [
    [0, ask],
    ...(index === 0 ? [] : closes),
    [20, lists(journal.opening)],
    [30, moved(onChain(String(deposit), channelId), 0)],
    [45, lists(journal.open)],
    [60, say],
    [
      70,
      () => {
        wallet.channels = journal.paid;
        answer(null);
      },
    ],
  ];
  return steps.map(([second, run]) => [
    second + 5 + index * QUESTION_SECONDS,
    run,
  ]);
}

const opensFrom = (second: number): Step[] => [
  [second, () => (wallet.channels = [channel(true)])],
  [
    second + 15,
    () => {
      wallet.atomic = '1000000';
      wallet.onChain = onChain();
    },
  ],
  [second + 25, () => (wallet.channels = [channel(false, '0')])],
];

const CASES: Record<string, { until: number; steps: Step[] }> = {
  [MONEY_CASE.ASK_IDLE]: {
    until: 160,
    steps: [
      [100, ask],
      [120, say],
      [140, end('20000')],
    ],
  },
  [MONEY_CASE.ASK_REFUSED]: {
    until: 130,
    steps: [
      [
        100,
        () => {
          wallet.sellerBlocked = true;
          ask();
        },
      ],
    ],
  },
  [MONEY_CASE.ASK_BALANCE]: {
    until: 360,
    steps: [
      [5, ask],
      [10, say],
      [20, receive('2700000')],
      [330, end('20000')],
    ],
  },
  [MONEY_CASE.ASK_EARLY_BALANCE]: {
    until: 360,
    steps: [
      [5, ask],
      [15, receive('2700000')],
      [40, say],
      [330, end('20000')],
    ],
  },
  [MONEY_CASE.ASK_OPENS]: {
    until: 360,
    steps: [
      [5, ask],
      [
        6,
        () => {
          wallet.channels = [channel(true)];
          void observeBuyerFunding(PAYER);
        },
      ],
      [
        20,
        () => {
          wallet.atomic = '1000000';
          wallet.onChain = onChain();
        },
      ],
      [
        30,
        () => {
          wallet.channels = [channel(false, '0')];
        },
      ],
      [50, say],
      [330, end('20000')],
    ],
  },
  [MONEY_CASE.ASK_REFRESH]: {
    until: 900,
    steps: [
      [5, refuse('2700000')],
      [
        90,
        () => {
          wallet.scanFails = false;
          requestBuyerFundingRefresh();
        },
      ],
    ],
  },
  [MONEY_CASE.ASK_FAILED_SCANS]: {
    until: 400,
    steps: [
      [20, ask],
      [22, say],
      [25, end()],
      [95, () => (wallet.scanFails = false)],
    ],
  },
  [MONEY_CASE.ASK_EQUAL_TOP_UP]: {
    until: 900,
    steps: [[5, receive('3000000')]],
  },
  [MONEY_CASE.ASK_OUTSIDE_EQUAL]: {
    until: 300,
    steps: [
      [2, () => (wallet.channels = depositMoves(1).returning)],
      [15, refuse('2980000')],
      [19, () => (wallet.scanFails = false)],
    ],
  },
  [MONEY_CASE.ASK_SCAN_FAILS]: {
    until: 360,
    steps: [
      [5, ask],
      [10, say],
      [20, refuse('2700000')],
      [24, () => (wallet.scanFails = false)],
      [330, end('20000')],
    ],
  },
  [MONEY_CASE.ASK_KEY_OPENS]: { until: 120, steps: opensFrom(5) },
  [MONEY_CASE.ASK_AUTO_OPENS]: {
    until: 90,
    steps: [[5, ask], ...opensFrom(15), [50, say], [80, end()]],
  },
  [MONEY_CASE.ASK_REPLACED]: {
    until: 120,
    steps: [
      [5, ask],
      [
        10,
        () => {
          wallet.onChain = onChain('1000000', OTHER_PAYER);
          wallet.channels = [
            { ...channel(false, '0'), channelId: OTHER_PAYER },
          ];
          receive('2000000')();
        },
      ],
      [40, say],
      [100, end()],
    ],
  },
  [MONEY_CASE.ASK_SWITCHES]: {
    until: QUESTION_SECONDS * DEPOSITS.length,
    steps: DEPOSITS.flatMap((_, index) => movesDeposit(index)),
  },
};

export async function startAskPage(react: ReactPorts) {
  const name = location.hash.slice(1);
  const { until, steps } = CASES[name]!;
  wallet.readMs = TICK_MS;
  wallet.listMs = TICK_MS;
  const switches = name === MONEY_CASE.ASK_SWITCHES;
  if (switches) wallet.atomic = '1000000';
  const opens =
    switches ||
    [MONEY_CASE.ASK_OPENS, ...WATCHED_ASKS].some((at) => at === name);
  wallet.onChain = opens ? [] : onChain();
  wallet.channels = opens ? [] : [channel(false, '0')];
  wallet.scanFails = name === MONEY_CASE.ASK_FAILED_SCANS;
  installHost();
  installBuyer();
  const root = document.createElement('div');
  document.body.append(root);
  react.createRoot(root).render(react.createElement(() => page(react), null));
  if (!wallet.scanFails) await firstReadsEnd();
  Object.assign(seen, { lists: 0, scans: 0, sols: 0, reads: 0 });
  const frames: string[] = [];
  const started = performance.now();
  let last = '';
  for (;;) {
    const second = ((performance.now() - started) * SPEED) / SECOND_MS;
    const [next] = steps;
    if (next && second >= next[0]) {
      steps.shift();
      next[1]();
    }
    const now = [seen.scans, seen.sols, seen.reads, text('chat')].join(
      MONEY_PAGE.SEPARATOR,
    );
    if (now !== last)
      frames.push(Math.round(second) + MONEY_PAGE.SEPARATOR + now);
    last = now;
    if (second >= until) break;
    await sleep(TICK_MS);
  }
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = MONEY_PAGE.RESULT_ID;
  output.textContent = JSON.stringify({
    frames,
    chain: [],
    delays: [],
    reads: seen.reads,
    watched: 0,
    quiet: 0,
    listed: seen.lists,
    listsAfter: 0,
  });
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}
