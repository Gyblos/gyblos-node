import { codingAgentScenario } from '../support/coding-agents/scenarios';
import { SIX_AT_ONCE } from '../support/coding-agents/six-at-once';
import { CODING_AGENTS } from '../support/coding-agents/tools';

codingAgentScenario(SIX_AT_ONCE, [CODING_AGENTS.claude, CODING_AGENTS.pi]);
