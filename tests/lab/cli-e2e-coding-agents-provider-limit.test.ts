import { codingAgentScenario } from '../support/coding-agents/scenarios';
import { PROVIDER_LIMIT } from '../support/coding-agents/steps';
import { CODING_AGENTS } from '../support/coding-agents/tools';

codingAgentScenario(PROVIDER_LIMIT, [
  CODING_AGENTS.claude,
  CODING_AGENTS.opencode,
]);
