import { PORTS } from '@gyblos/config';
import { trustAcceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';

import { JOURNEY_ENV } from './desktop-journey-constants';
import { journeyFetch, journeyRoutes } from './desktop-journey-fetch';

const issuer = process.env[JOURNEY_ENV.issuer];
const port = Number(process.env[JOURNEY_ENV.port]);
if (!issuer || !Number.isSafeInteger(port) || port === PORTS.desktopBuyer)
  throw new Error('Missing desktop journey isolation.');
trustAcceptanceIssuer(issuer);
Object.defineProperty(PORTS, 'desktopBuyer', { value: port });
globalThis.fetch = journeyFetch(journeyRoutes(), globalThis.fetch);
