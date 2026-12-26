export const CHAT_STREAM = {
  RESULT_ID: 'chat-stream-result',
  COUNTER: 'gyblosChatStreamCounts',
  FINISHED_ANSWERS: 20,
  DELTAS: 100,
  DELTA: 'The reply keeps **growing** with `code`. ',
} as const;

export type ChatStreamCounts = { parses: number; bodies: number };
