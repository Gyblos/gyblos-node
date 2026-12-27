import { taskOf } from './engine';
import { logStep } from './scenarios';

export const STEPS = 3;
export const TIMEOUT_MS = 120_000;
export const script = (step: number) =>
  step <= STEPS ? logStep(step) : undefined;
type Body = Record<string, unknown>;
export const asked = (seen: readonly { body: string }[]) =>
  seen
    .filter(({ body }) => taskOf(body))
    .map(({ body }): Body => JSON.parse(body));
