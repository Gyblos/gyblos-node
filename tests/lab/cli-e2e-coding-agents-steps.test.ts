import { codingAgentScenario } from '../support/coding-agents/scenarios';
import { TOOL_STEPS } from '../support/coding-agents/steps';
import { CODING_AGENTS } from '../support/coding-agents/tools';

codingAgentScenario(
  TOOL_STEPS,
  Object.values(CODING_AGENTS).filter((agent) => agent !== CODING_AGENTS.codex),
);
