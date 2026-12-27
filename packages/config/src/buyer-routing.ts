// Bounded buyer-local waiting; these defaults do not increase transport or execution capacity.
import { TRANSPORT_TIMEOUTS } from './transport';

export const BUYER_ROUTING_DEFAULTS = {
  queueWaitMs: 30000,
  maxLostPlaces: 8,
  queuePollMs: 2000,
  queueFirstPollMs: 250,
  queuePollSpread: 0.25,
  queueSilentPolls: 3,
  queueQuietMs: 45_000,
  queueIndexMs: 10_000,
  queueReserveMs: 20_000,
  queueAnswerMs: 1_000,
  maxQueueWaitMs: TRANSPORT_TIMEOUTS.requestMs,
} as const;
