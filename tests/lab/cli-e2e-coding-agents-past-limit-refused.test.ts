import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';

import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 40;

codingAgentScenario({
  name: 'a refusal with the seconds to wait at the limit per minute',
  timeoutMs: 180_000,
  perMinute: 30,
  onBusy: BUYER_BUSY_POLICIES.REJECT,
  expectedRefusal: '429 SELLER_RATE_LIMITED',
  pauseMs: 65_000,
  script: (step) => (step <= STEPS ? logStep(step) : undefined),
  check: ([run]) => assertStepLog(run!, STEPS),
});
