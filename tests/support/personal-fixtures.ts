import type { PersonalIdentity } from '@gyblos/buyer/personal-data';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { FreeExecutionResult } from '@gyblos/protocol/free-execution';

import { operatorFetch } from './buyer-http-auth';

export const SELECTION = {
  modelId: 'synthetic',
  variant: null,
  quantization: null,
};
export const USAGE = { inputTokens: 4, outputTokens: 2 };
export const MACOS: PersonalIdentity = {
  home: '/Users/canary',
  user: 'canary',
  host: 'canary-mac.local',
};
export const LINUX: PersonalIdentity = {
  home: '/home/canary',
  user: 'canary',
  host: 'canary-linux',
};
export const WINDOWS: PersonalIdentity = {
  home: 'C:\\Users\\canary',
  user: 'canary',
  host: 'CANARY-PC',
};

export function answer(text: string): FreeExecutionResult {
  return { text, usage: USAGE, finishReason: ENGINE_DONE_REASONS.STOP };
}

export function post(url: string, body: unknown) {
  return operatorFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function fragments(body: string): string[] {
  return body
    .split('\n\n')
    .filter((block) => block.includes('"delta"'))
    .map((block) => {
      const data = block.split('\n').find((line) => line.startsWith('data: '));
      const value = JSON.parse(data?.slice('data: '.length) ?? 'null');
      return value?.choices[0]?.delta?.content ?? '';
    });
}
