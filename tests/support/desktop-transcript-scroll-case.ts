export type AnimationMetrics = {
  answerDelay: string;
  answerDuration: string;
  answerName: string;
  userDelay: string;
  userDuration: string;
  userName: string;
};

export type FocusMetrics = {
  allowance: number;
  bottomSlack: number;
  focusVisible: boolean;
  leftSlack: number;
  rightSlack: number;
  scrollerBottomSlack: number;
  scrollerLeftSlack: number;
  scrollerRightSlack: number;
  userRightDelta: number;
};

export type SpacingMetrics = {
  answerLeftDelta: number;
  firstUserTopDelta: number;
  interTurnGap: number;
  lastAnswerBottomDelta: number;
};

export type BaselineResult = {
  answer: FocusMetrics;
  animation: AnimationMetrics;
  initialLastAnimations: number;
  spacing: SpacingMetrics;
  turn20AfterReveal: number;
  user: FocusMetrics;
};

export type ScrollMetrics = {
  bottom: number;
  height: number;
  hidden: boolean;
  top: number;
};

export type ScrollTraceEntry = ScrollMetrics & {
  at: number;
};

export type JumpPreparation = {
  preGrowthBottom: number;
};

export type JumpStart = {
  after: ScrollMetrics;
  before: ScrollMetrics;
  startedAt: number;
};

export type TimedScrollSample = ScrollMetrics & {
  elapsed: number;
};

export type SmoothScenario = {
  final: ScrollMetrics;
  samples: TimedScrollSample[];
  preparation: JumpPreparation;
  start: JumpStart;
  trace: ScrollTraceEntry[];
};

export type WheelMove = {
  after: number;
  before: number;
};

export type WheelScenario = {
  final: ScrollMetrics;
  initial: ScrollMetrics;
  moves: WheelMove[];
  trace: ScrollTraceEntry[];
};

export type InterruptScenario = {
  after: ScrollMetrics;
  initial: ScrollMetrics;
  before: ScrollMetrics;
  final: ScrollMetrics;
  trace: ScrollTraceEntry[];
};

export type HideScenario = {
  final: ScrollMetrics;
  initial: ScrollMetrics;
  hidden: ScrollMetrics;
  shown: ScrollMetrics;
  trace: ScrollTraceEntry[];
};

export type NormalResults = {
  baseline: BaselineResult;
  direct: InterruptScenario;
  hide: HideScenario;
  keyboard: InterruptScenario;
  smooth: SmoothScenario;
  wheel: WheelScenario;
};

export type ReducedResults = {
  animation: BaselineResult['animation'];
  cascadeAnimation: BaselineResult['animation'];
  corrected: ScrollMetrics;
  final: ScrollMetrics;
  start: JumpStart;
};
