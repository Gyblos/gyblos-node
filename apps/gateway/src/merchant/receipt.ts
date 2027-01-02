import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import { controlObject } from '@gyblos/protocol/control-validation';

import { COMPLETION_PREFIX, ERRORS, STATUS } from '../constants';
import { uuid } from '../wire';
import { JOURNAL_PHASE as PHASE, type JournalEntry } from './journal';
import type { Terminal } from './measure';
import { refusal, type Service } from './purchase';

export function receipt(
  service: Service,
  entry: JournalEntry,
  requestId: string,
  terminal?: Terminal,
) {
  const { terms } = service.runtime;
  const { batchId, cumulativeAtomic, phase } = entry;
  const line = entry.lines.find((row) => row.requestId === requestId);
  const result = entry.results.find((row) => row.requestId === requestId);
  if (
    !line ||
    !result ||
    result.unsent ||
    !result.model ||
    !result.finishReason ||
    phase !== PHASE.ACKNOWLEDGED ||
    !cumulativeAtomic
  )
    throw Error(ERRORS.REVIEW);
  const {
    chargedAtomic: approvedAtomic,
    input,
    cachedInputTokens,
    output,
  } = result;
  return {
    ...terminal,
    id: COMPLETION_PREFIX + requestId,
    model: result.model,
    seller: terms.sellerNodeId,
    batchId,
    lineId: requestId,
    choices: terminal?.choices ?? [
      { index: 0, finish_reason: result.finishReason },
    ],
    usage: {
      prompt_tokens: input,
      ...(cachedInputTokens !== undefined && {
        prompt_tokens_details: { cached_tokens: cachedInputTokens },
      }),
      completion_tokens: output,
      total_tokens: input + output,
    },
    [BUYER_API.EXECUTION_FIELD]: OFFER_PRICING_KINDS.PAID,
    [BUYER_API.PAYMENT_FIELD]: {
      verdict: SESSION_VERDICTS.APPROVED,
      maxAtomic: line.maxAtomic,
      expectedAtomic: approvedAtomic,
      recorded: true,
      chargedAtomic: null,
      sellerAtomic: null,
      feeAtomic: null,
      refundedAtomic: null,
      session: {
        approvedAtomic,
        cumulativeAtomic,
        depositAtomic: terms.depositAtomic,
      },
    },
  };
}
export function readReceipt(
  service: Service,
  body: unknown,
  released: (id: string) => boolean = () => false,
) {
  const { requestId, seller } = controlObject(body, ['requestId', 'seller']);
  if (!uuid(requestId) || seller !== service.runtime.terms.sellerNodeId)
    return refusal(STATUS.BAD);
  const entry = service.journal.findRequest(requestId);
  if (!entry)
    return released(requestId)
      ? refusal(STATUS.UNPROCESSABLE, true, requestId)
      : refusal(STATUS.MISSING);
  if (
    entry.phase === PHASE.DECLINED ||
    (entry.phase === PHASE.ACKNOWLEDGED &&
      entry.results.find((row) => row.requestId === requestId)?.unsent)
  )
    return refusal(STATUS.UNPROCESSABLE, true, requestId);
  if (entry.phase !== PHASE.ACKNOWLEDGED) return refusal(STATUS.CONFLICT);
  return Response.json(receipt(service, entry, requestId));
}
