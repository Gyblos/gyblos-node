import type { LookupAddress, LookupAllOptions, LookupOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';

type Resolve = (
  hostname: string,
  options: LookupAllOptions,
) => Promise<readonly LookupAddress[]>;

const ipv4 = 4;
const ipv6 = 6;
const maxAnswers = 64;
const maxAddressLength = 45;
const unicastPrefix = 3;
const unicast = new BlockList();
unicast.addSubnet('2000::', unicastPrefix, 'ipv6');

const specialV4 = {
  '0.0.0.0': 8,
  '10.0.0.0': 8,
  '100.64.0.0': 10,
  '127.0.0.0': 8,
  '168.63.129.16': 32,
  '169.254.0.0': 16,
  '172.16.0.0': 12,
  '192.0.0.0': 24,
  '192.0.2.0': 24,
  '192.31.196.0': 24,
  '192.52.193.0': 24,
  '192.88.99.0': 24,
  '192.168.0.0': 16,
  '192.175.48.0': 24,
  '198.18.0.0': 15,
  '198.51.100.0': 24,
  '203.0.113.0': 24,
  '224.0.0.0': 3,
} as const;
const specialV6 = {
  '2001::': 23,
  '2001:db8::': 32,
  '2002::': 16,
  '2620:4f:8000::': 48,
  '3ffe::': 16,
  '3fff::': 20,
} as const;
const special = new BlockList();
for (const [network, prefix] of Object.entries(specialV4))
  special.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of Object.entries(specialV6))
  special.addSubnet(network, prefix, 'ipv6');

function publicAddress(address: string, family: number) {
  if (
    typeof address !== 'string' ||
    address.length > maxAddressLength ||
    address.includes('%') ||
    isIP(address) !== family
  )
    return false;
  if (family === ipv4) return !special.check(address, 'ipv4');
  return (
    family === ipv6 &&
    unicast.check(address, 'ipv6') &&
    !special.check(address, 'ipv6')
  );
}

async function destinations(
  host: string,
  options: LookupOptions,
  resolve: Resolve,
) {
  const family = options.family;
  const requested =
    family === 'IPv4' ? ipv4 : family === 'IPv6' ? ipv6 : (family ?? 0);
  const answers = await resolve(host, { all: true });
  if (!Array.isArray(answers) || answers.length > maxAnswers) return [];
  const selected: LookupAddress[] = [];
  for (const { address, family } of answers) {
    if (!publicAddress(address, family)) return [];
    if (requested === 0 || requested === family)
      selected.push({ address, family });
  }
  return selected;
}

export function createPublicHttpsLookup(
  resolve: Resolve = lookup,
): LookupFunction {
  return (host, options, callback) => {
    const deny = () =>
      callback(Error('HTTPS destination unavailable'), options.all ? [] : '');
    void destinations(host, options, resolve).then((addresses) => {
      const first = addresses[0];
      if (!first) return deny();
      if (options.all) callback(null, addresses);
      else callback(null, first.address, first.family);
    }, deny);
  };
}

export const publicHttpsLookup = createPublicHttpsLookup();
