import { useSyncExternalStore } from 'react';

export const QUESTION_PHASE = {
  NONE: 'none',
  SENDING: 'sending',
  ANSWERING: 'answering',
} as const;
export type QuestionPhase =
  (typeof QUESTION_PHASE)[keyof typeof QUESTION_PHASE];

const listeners = new Set<() => void>();
let phase: QuestionPhase = QUESTION_PHASE.NONE;

export const questionPhase = () => phase;

export function setQuestionPhase(next: QuestionPhase) {
  if (next === phase) return;
  phase = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useQuestionPhase = () =>
  useSyncExternalStore(subscribe, questionPhase, questionPhase);
