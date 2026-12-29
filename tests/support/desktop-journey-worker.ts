import { PORTS } from '@gyblos/config';
import { trustAcceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';

import { cliE2eNow } from './cli-e2e-clock';
import { JOURNEY_ENV } from './desktop-journey-constants';
import { journeyFetch, journeyRoutes } from './desktop-journey-fetch';

const issuer = process.env[JOURNEY_ENV.issuer];
const port = Number(process.env[JOURNEY_ENV.port]);
const clock = process.env[JOURNEY_ENV.clock];
if (
  !issuer ||
  !clock ||
  !Number.isSafeInteger(port) ||
  port === PORTS.desktopBuyer
)
  throw new Error('Missing desktop journey isolation.');
Date.now = cliE2eNow(clock);
trustAcceptanceIssuer(issuer);
Object.defineProperty(PORTS, 'desktopBuyer', { value: port });
globalThis.fetch = journeyFetch(journeyRoutes(), globalThis.fetch);
