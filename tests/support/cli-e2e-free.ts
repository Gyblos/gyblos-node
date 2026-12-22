import assert from 'node:assert/strict';

import { CHAT_ROUTES, PAID_BUYER } from '@gyblos/buyer/constants';
import { ROUTES } from '@gyblos/config';

import { CLI_E2E } from './cli-e2e-constants';
import type { CliE2eHost } from './cli-e2e-host';
import type { CliE2eProcess } from './cli-e2e-process';
import { CLI_E2E_MODEL } from './cli-e2e-setup';
import { cliE2eUntil } from './cli-e2e-wait';

export async function cliE2eAskFree(
  buyer: Awaited<ReturnType<CliE2eHost['buyer']>>,
  running: CliE2eProcess,
  content: string,
) {
  try {
    const headers = async () => ({
      authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
      'content-type': 'application/json',
    });
    await cliE2eUntil(
      async () =>
        (await fetch(buyer.url + CHAT_ROUTES.models, {
          headers: await headers(),
          signal: AbortSignal.timeout(CLI_E2E.stepMs),
        }).then(
          (response) => response.ok,
          () => false,
        )) || undefined,
      () => running.finished()?.stderr,
      'buyer free',
    );
    const response = await fetch(buyer.url + ROUTES.inference, {
      method: 'POST',
      signal: AbortSignal.timeout(CLI_E2E.stepMs),
      headers: await headers(),
      body: JSON.stringify({
        model: CLI_E2E_MODEL,
        messages: [{ role: 'user', content }],
        max_tokens: 16,
      }),
    });
    const body = (await response.json()) as {
      choices?: { message: { content: string } }[];
      error?: { gyblos_never_sent: boolean; code: string };
    };
    return [
      response.status,
      body.choices?.[0]?.message.content,
      body.error?.gyblos_never_sent,
      body.error?.code,
    ];
  } finally {
    const stopped = await running.stop();
    assert.equal(stopped.code, 0, stopped.stderr);
  }
}
