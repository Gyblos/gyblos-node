import {
  SELLER_HTTPS,
  SELLER_TRANSPORT_MODES,
  type SellerTransportMode,
} from '@gyblos/node/constants';

import type { InitOptions, Prompt } from './cli-init';
import { INIT_ERRORS } from './constants';
import { InitError } from './init-file';

const YES = /^y(es)?$/i;
const LIST = 'List this seller in the public discovery index? [y/N]: ';
const { HTTPS, BOTH } = SELLER_TRANSPORT_MODES;

export function publicationNotice(mode: SellerTransportMode | undefined) {
  const routes =
    mode === BOTH
      ? 'When both transports start, the listing includes your public HTTPS origin and Iroh availability. If one fails, it advertises only the active route.'
      : 'The listing includes your public HTTPS origin.';
  return [
    'Public discovery lists your NodeId, owner address, models and capabilities, prices, retention policy and signed availability. The index can also receive your release version.',
    routes,
    'Your local bind address, engine URL and credentials stay out of the index.',
  ].join(' ');
}

export async function transportAnswers(
  options: InitOptions,
  prompt: Prompt | undefined,
) {
  let { transport, httpsOrigin, httpsBind, publish } = options;
  if (
    prompt &&
    publish === undefined &&
    transport === undefined &&
    httpsOrigin === undefined &&
    httpsBind === undefined
  ) {
    const choice = (
      await prompt(
        `Use Iroh and list this seller in public discovery? [y/N] Or type ${HTTPS} or ${BOTH} to configure HTTPS first: `,
      )
    )
      .trim()
      .toLowerCase();
    if (choice === HTTPS || choice === BOTH) transport = choice;
    else publish = YES.test(choice);
  }
  if (prompt && (transport === HTTPS || transport === BOTH)) {
    if (httpsOrigin === undefined) {
      httpsOrigin = (
        await prompt(
          'Public HTTPS origin (https://host without a port or path): ',
        )
      ).trim();
      if (!httpsOrigin)
        throw new InitError(INIT_ERRORS.MISSING_VALUE, '--https-origin');
    }
    if (httpsBind === undefined) {
      const listener = await prompt(
        `Local HTTPS listener (IP and port) [${SELLER_HTTPS.host}:${SELLER_HTTPS.port}]: `,
      );
      httpsBind = listener.trim() || undefined;
    }
    if (publish === undefined) {
      publish = YES.test(
        (await prompt(`${publicationNotice(transport)}\n${LIST}`)).trim(),
      );
    }
  }
  if (prompt && publish === undefined)
    publish = YES.test((await prompt(LIST)).trim());
  return { transport, httpsOrigin, httpsBind, publish: publish ?? false };
}
