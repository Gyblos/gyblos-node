import { randomBytes } from 'node:crypto';

import { createSignableMessage } from '@solana/kit';

import { homeLayout } from '@gyblos/config';
import { roleSigner } from '@gyblos/node/roles';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import type { Signer } from '@gyblos/protocol/signing';

const USAGE =
  'Usage: GYBLOS_HOME=<seller home> node --import tsx lab/tools/promo-codes.ts <count> <discountBps> <daysValid>\nMints <count> single-use promo codes signed with the seller home owner key; 10000 bps = 100% free.\nGYBLOS_HOME must be an explicit non-default home; the default product home is refused.';
const ARG_COUNT = 3;
const MAX_COUNT = 1000;
const MAX_DAYS = 3650;
const MS_PER_DAY = 86_400_000;

async function main(args: string[]) {
  if (args.length !== ARG_COUNT) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const count = Number(args[0]);
  const discountBps = Number(args[1]);
  const days = Number(args[2]);
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > MAX_COUNT ||
    !Number.isSafeInteger(discountBps) ||
    discountBps < 1 ||
    discountBps > PROMO_CODE.maxDiscountBps ||
    !Number.isSafeInteger(days) ||
    days < 1 ||
    days > MAX_DAYS
  ) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const home = process.env.GYBLOS_HOME;
  if (!home || homeLayout({}).root === homeLayout(process.env).root) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const key = await roleSigner(P2P_ROLES.SELLER, 'owner', process.env);
  const signer: Signer = async (bytes) => {
    const signatures = await key.signMessages([createSignableMessage(bytes)]);
    return signatures[0]![key.address]!;
  };
  const expiresAt = Date.now() + days * MS_PER_DAY;
  for (let index = 0; index < count; index++) {
    const token = await signPromoCode(
      {
        version: PROMO_CODE.version,
        owner: key.address,
        nonce: randomBytes(PROMO_CODE.nonceBytes).toString('hex'),
        expiresAt,
        discountBps,
      },
      signer,
    );
    console.log(token);
  }
}

void main(process.argv.slice(2));
