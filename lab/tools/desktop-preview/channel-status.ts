import { TONE, type Tone } from '@gyblos/desktop/status-tone';

import { PREVIEW_CHANNEL_STATE, type PreviewChannelState } from './constants';

export const PREVIEW_SIGNAL = {
  WORKING: 'working',
  TIME: 'time',
  STILL: 'still',
  NONE: 'none',
} as const;
export type PreviewSignal =
  (typeof PREVIEW_SIGNAL)[keyof typeof PREVIEW_SIGNAL];
export type PreviewChannelStatus = {
  signal: PreviewSignal;
  tone: Tone;
  text: string;
  detail?: string;
  left?: number;
};

const RING_MINUTES = 60;
const FULL_PERCENT = 100;
const MINUTES_PER_HOUR = 60;

const span = (minutes: number) =>
  minutes >= MINUTES_PER_HOUR
    ? Math.floor(minutes / MINUTES_PER_HOUR) + ' h'
    : minutes + ' min';
const ringLeft = (minutes: number) =>
  Math.round(
    (Math.min(Math.max(minutes, 0), RING_MINUTES) / RING_MINUTES) *
      FULL_PERCENT,
  );

export function previewChannelStatus(
  {
    state,
    endsInMinutes,
  }: { state: PreviewChannelState; endsInMinutes: number },
  returns: string | null,
  claimMinutes: number,
): PreviewChannelStatus {
  const { WORKING, TIME, STILL, NONE } = PREVIEW_SIGNAL;
  const tone = TONE.NEUTRAL;
  const time =
    endsInMinutes > 0
      ? span(endsInMinutes) + ' left'
      : 'Ended ' + span(-endsInMinutes) + ' ago';
  switch (state) {
    case PREVIEW_CHANNEL_STATE.OPENING:
      return { signal: WORKING, tone, text: 'Opening' };
    case PREVIEW_CHANNEL_STATE.OPEN:
      return { signal: STILL, tone: TONE.SUCCESS, text: 'Open', detail: time };
    case PREVIEW_CHANNEL_STATE.EXPIRING:
      return {
        signal: TIME,
        tone,
        text: 'Ends in ' + span(endsInMinutes),
        left: ringLeft(endsInMinutes),
      };
    case PREVIEW_CHANNEL_STATE.EXPIRED:
      return {
        signal: STILL,
        tone,
        text: 'Returns ' + returns + ' soon',
        detail: time,
      };
    case PREVIEW_CHANNEL_STATE.RETURNING:
      return {
        signal: WORKING,
        tone,
        text: 'Returning ' + returns,
        detail: time,
      };
    case PREVIEW_CHANNEL_STATE.CLOSED:
      return {
        signal: NONE,
        tone,
        text: returns === null ? 'Closed, all used' : 'Returned ' + returns,
        detail:
          endsInMinutes < 0
            ? 'Closed ' + span(-endsInMinutes) + ' ago'
            : 'Closed just now',
      };
    case PREVIEW_CHANNEL_STATE.UNCERTAIN:
      return {
        signal: WORKING,
        tone,
        text: 'Checking last payment',
        detail: time,
      };
    case PREVIEW_CHANNEL_STATE.NEEDS_SOL:
      return {
        signal: STILL,
        tone: TONE.WARNING,
        text: 'Needs SOL to return ' + returns,
        detail: time,
      };
    case PREVIEW_CHANNEL_STATE.CLOSING:
      return { signal: WORKING, tone, text: 'Closing…' };
    case PREVIEW_CHANNEL_STATE.NO_ANSWER:
      return {
        signal: TIME,
        tone,
        text:
          'No answer, ' + returns + ' back in about ' + claimMinutes + ' min',
        left: ringLeft(claimMinutes),
      };
  }
}
