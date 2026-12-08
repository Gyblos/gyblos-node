import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { parseContinued, type ChannelContinued } from './channel-settings';
import { parseResponseMetrics, type ResponseMetrics } from './response-metrics';
import { DESKTOP_X402 } from './x402/constants';

export interface X402ResultReply {
  text: string;
  model: string;
  metrics?: ResponseMetrics;
  continued?: ChannelContinued;
}
export function parseX402ResultReply(input: unknown): X402ResultReply {
  if (!input || typeof input !== 'object') throw new Error('Invalid reply');
  const reply = input as Record<string, unknown>;
  if (
    typeof reply.text !== 'string' ||
    reply.text.length > DESKTOP_X402.MAX_RESPONSE ||
    typeof reply.model !== 'string' ||
    reply.model.length > BUYER_API.MAX_MODEL_LENGTH
  )
    throw new Error('Invalid reply');
  const metrics = parseResponseMetrics(reply.metrics);
  const continued =
    reply.continued === undefined ? undefined : parseContinued(reply.continued);
  return {
    text: reply.text,
    model: reply.model,
    ...(metrics ? { metrics } : {}),
    ...(continued && { continued }),
  };
}
