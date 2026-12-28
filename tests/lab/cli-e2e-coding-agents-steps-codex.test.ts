import { codingAgentScenario } from '../support/coding-agents/scenarios';
import { PROVIDER_LIMIT, TOOL_STEPS } from '../support/coding-agents/steps';
import { CODING_AGENTS } from '../support/coding-agents/tools';

codingAgentScenario(TOOL_STEPS, [CODING_AGENTS.codex]);
codingAgentScenario(PROVIDER_LIMIT, [CODING_AGENTS.codex]);
