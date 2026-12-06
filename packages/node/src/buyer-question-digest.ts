import { createHash } from 'node:crypto';

import { canonicalJson } from '@gyblos/protocol';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';

export function buyerQuestionDigest(
  messages: FreeExecutionBuildInput['messages'],
  keyId: string | undefined,
) {
  return createHash('sha256')
    .update(
      canonicalJson([
        keyId ?? null,
        messages
          .filter((message) => message.role === FREE_CHAT_ROLES.USER)
          .map((message) => message.content),
      ]),
    )
    .digest('hex');
}
