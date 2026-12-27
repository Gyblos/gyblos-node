import { codingAgentScenario } from '../support/coding-agents/scenarios';
import { SIX_AT_ONCE } from '../support/coding-agents/six-at-once';
import { CODING_AGENTS } from '../support/coding-agents/tools';

codingAgentScenario(
  SIX_AT_ONCE,
  Object.values(CODING_AGENTS).filter((agent) => agent !== CODING_AGENTS.codex),
);
