export const JOURNEY_ENV = {
  root: 'DESKTOP_JOURNEY_ROOT',
  dist: 'DESKTOP_JOURNEY_DIST',
  routes: 'DESKTOP_JOURNEY_ROUTES',
  issuer: 'DESKTOP_JOURNEY_ISSUER',
  port: 'DESKTOP_JOURNEY_PORT',
  peers: 'DESKTOP_JOURNEY_PEERS',
  blocked: 'DESKTOP_JOURNEY_BLOCKED',
  clock: 'DESKTOP_JOURNEY_CLOCK',
} as const;

export interface JourneyRoutes {
  auth: string;
  chain: string;
  index: string;
  registry: string;
}

export const JOURNEY_COMMANDS = {
  EVALUATE: 'evaluate',
  MOVE: 'move',
  CLICK: 'click',
  TYPE: 'type',
  KEY: 'key',
  HOLD_ENTER: 'hold-enter',
  CAPTURE: 'capture',
  ANSWER_DIALOG: 'answer-dialog',
  STATE: 'state',
  RESIZE: 'resize',
  QUIT: 'quit',
} as const;

export interface JourneyDialogAnswer {
  title: string;
  button?: string;
  path?: string;
}

export type JourneyCommand =
  | { kind: typeof JOURNEY_COMMANDS.EVALUATE; code: string }
  | {
      kind: typeof JOURNEY_COMMANDS.MOVE | typeof JOURNEY_COMMANDS.CLICK;
      x: number;
      y: number;
    }
  | { kind: typeof JOURNEY_COMMANDS.TYPE; text: string }
  | { kind: typeof JOURNEY_COMMANDS.KEY; key: string; command?: boolean }
  | { kind: typeof JOURNEY_COMMANDS.HOLD_ENTER; ms: number }
  | { kind: typeof JOURNEY_COMMANDS.CAPTURE; path: string }
  | {
      kind: typeof JOURNEY_COMMANDS.ANSWER_DIALOG;
      answer: JourneyDialogAnswer;
    }
  | { kind: typeof JOURNEY_COMMANDS.RESIZE; width: number; height: number }
  | { kind: typeof JOURNEY_COMMANDS.STATE }
  | { kind: typeof JOURNEY_COMMANDS.QUIT };

export interface JourneyState {
  windows: {
    visible: boolean;
    focused: boolean;
    url: string;
    loading: boolean;
  }[];
  shows: number;
  dialogs: string[];
  unexpected: string[];
  opened: string[];
  relaunched: boolean;
  copied: string;
  paths: Record<string, string>;
}

export const JOURNEY_FIGURES = {
  total: 'Total USDC',
  available: 'Available USDC',
  held: 'USDC in open channels',
  spent: 'Spent USDC',
} as const;

export const JOURNEY_STRATEGIES = {
  AUTO: 'Auto',
  CHEAPEST: 'Cheapest',
} as const;
export type JourneyStrategy =
  (typeof JOURNEY_STRATEGIES)[keyof typeof JOURNEY_STRATEGIES];

export const JOURNEY_DEPOSIT = 1_000_000n;

export const JOURNEY_TEXT = {
  answer: 'Hello world.',
  pending: /\b(Opening|Returning|Recharging|Ended \d+ \w+ ago|Check status)\b/,
  ready: 'Enter to send',
  checking: /^Checking (seller listings|channel funds)…$/,
  unsure: /unknown|don't know/i,
  stopped: /stopped|interrupted/i,
  busy: /^The seller or this buyer is busy with another request\. Your message was not sent\./,
  refused:
    /before charging you|No charge was made|before anything was charged|can't serve this request\. You were not charged/,
} as const;

export const JOURNEY_TIMES = {
  caseMs: 900_000,
  hostMs: 1_200_000,
  pollMs: 200,
  clickMs: 300,
  typedMs: 400,
  heldMs: 1_500,
  repeatMs: 30,
  findMs: 20_000,
  slotMs: 1_000,
  sentMs: 30_000,
  ignoredMs: 3_000,
  answerMs: 180_000,
  settleMs: 25_000,
  sampleMs: 300,
  unknownMs: 5_000,
  blankStepMs: 10_000,
  pendingMs: 15_000,
  unsureMs: 10_000,
} as const;

export interface JourneyFunding {
  total: bigint | null;
  available: bigint | null;
  held: bigint | null;
  opening: bigint;
  status: string | null;
  shown: string;
}

export interface JourneyDifference {
  step: string;
  what: string;
  read: string;
  expected: string;
}
