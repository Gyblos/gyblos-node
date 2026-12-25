import type { OptionInput } from '@gyblos/buyer/option-needs';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

const { TEMPERATURE } = REQUEST_OPTIONS;
export const FIRST = 'a'.repeat(64);
export const SECOND = 'b'.repeat(64);
export const serving = (
  quote: SignedOfferV2,
  nodeId: string,
  listed: boolean,
) => ({
  ...quote,
  offer: {
    ...quote.offer,
    nodeId,
    ...(listed && { options: [TEMPERATURE] }),
  },
});
export const question = (
  required: boolean,
  content = 'hello',
): OptionInput => ({
  messages: [{ role: 'user', content }],
  maxTokens: 10,
  options: { temperature: 200_000 },
  ...(!required && { preferred: [TEMPERATURE] }),
});
export const refusal = () =>
  new FreeClientError(FREE_EXECUTION_CODES.UNSUPPORTED, true, true);
export const answer = {
  text: 'answer',
  usage: { inputTokens: 4, outputTokens: 2 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};
