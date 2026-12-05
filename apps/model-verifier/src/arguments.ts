import { isIPv4 } from 'node:net';
import { parseArgs } from 'node:util';

import { LOOPBACK_HOST_NAMES } from '@gyblos/config/hosts';

import { MODEL_VERIFIER_CODES, ModelVerifierError } from './constants';

const OPTIONS = {
  seller: { type: 'string' },
  method: { type: 'string' },
  references: { type: 'string' },
  panel: { type: 'string' },
  profile: { type: 'string', multiple: true },
  tag: { type: 'string' },
  thinking: { type: 'boolean' },
  temperature: { type: 'string' },
  model: { type: 'string' },
  ollama: { type: 'string' },
  'allow-remote-ollama': { type: 'boolean' },
  out: { type: 'string' },
} as const;

export const usage = () => new ModelVerifierError(MODEL_VERIFIER_CODES.USAGE);

function loopbackHost(hostname: string) {
  if (LOOPBACK_HOST_NAMES.some((name) => name === hostname)) return true;
  return isIPv4(hostname) && hostname.startsWith('127.');
}

export function validateReferenceEndpoint(value: string, allowRemote: boolean) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw usage();
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.hostname === '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  )
    throw usage();
  if (!allowRemote && !loopbackHost(url.hostname))
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.REMOTE_REFERENCE);
}

export function parseArguments(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch {
    throw usage();
  }
}
