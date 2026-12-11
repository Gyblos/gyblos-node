import {
  AutoSettingsError,
  MAX_CHANNELS_USAGE,
  setBuyerMaxChannels,
  setBuyerWhenExhausted,
  withAutoPrices,
} from '@gyblos/buyer/auto-settings';
import {
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_COMMANDS } from '@gyblos/buyer/constants';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  pricePerMtokToAtomicPerMtok,
  usdcToAtomic,
} from '@gyblos/node/node-config-price';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { reportRetiredSettings } from './buyer-retired-notice';
import { ARGUMENT_VALUES } from './constants';

function autoUpdate(args: string[]) {
  const disable = args.length === 1 && args[0] === ARGUMENT_VALUES.OFF;
  if (!disable && args.length !== 2)
    throw new AutoSettingsError(
      'Usage: gyblos buyer auto <max input USDC/Mtok> <max output USDC/Mtok> | off',
    );
  const prices = disable
    ? undefined
    : {
        inputAtomicPerMtok: String(pricePerMtokToAtomicPerMtok(args[0]!)),
        outputAtomicPerMtok: String(pricePerMtokToAtomicPerMtok(args[1]!)),
      };
  return (value: unknown) => withAutoPrices(value, prices ?? null);
}
function whenExhaustedUpdate(args: string[]) {
  const usage =
    'Usage: gyblos buyer when-exhausted continue <total USDC> | ask | stop';
  if (args[0] === CHANNEL_WHEN_EXHAUSTED.CONTINUE && args.length === 2)
    return setBuyerWhenExhausted(process.env, {
      mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      budgetAtomic: String(usdcToAtomic(args[1]!)),
    });
  const mode = args[0];
  if (
    args.length === 1 &&
    (mode === CHANNEL_WHEN_EXHAUSTED.ASK ||
      mode === CHANNEL_WHEN_EXHAUSTED.STOP)
  )
    return setBuyerWhenExhausted(process.env, { mode });
  throw new AutoSettingsError(usage);
}
function maxChannelsUpdate(args: string[]) {
  if (args.length !== 1 || !/^\d+$/.test(args[0]!))
    throw new AutoSettingsError(MAX_CHANNELS_USAGE);
  return setBuyerMaxChannels(process.env, Number(args[0]));
}
type SettingsCommand =
  | typeof BUYER_COMMANDS.AUTO
  | typeof BUYER_COMMANDS.WHEN_EXHAUSTED
  | typeof BUYER_COMMANDS.MAX_CHANNELS;
const FAILURES: Record<SettingsCommand, string> = {
  [BUYER_COMMANDS.AUTO]: 'Could not configure Auto.',
  [BUYER_COMMANDS.WHEN_EXHAUSTED]:
    'Could not configure exhausted-channel behavior.',
  [BUYER_COMMANDS.MAX_CHANNELS]: 'Could not limit open channels.',
};
async function configure(args: string[], mode: SettingsCommand) {
  if (mode === BUYER_COMMANDS.MAX_CHANNELS) {
    reportRetiredSettings(await maxChannelsUpdate(args));
    console.log('Most channels open at once saved.');
    return;
  }
  if (mode === BUYER_COMMANDS.WHEN_EXHAUSTED) {
    reportRetiredSettings(await whenExhaustedUpdate(args));
    console.log('Exhausted-channel behavior saved.');
    return;
  }
  const update = autoUpdate(args);
  const { exists } = await checkBuyerInit(process.env);
  if (!exists) throw new AutoSettingsError('Run `gyblos buyer init` first.');
  const lock = await acquireProcessLock(
    rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const document = await readBuyerConfigDocument(process.env, {
      removeRetired: true,
      validate: update,
    });
    if (!document) throw new AutoSettingsError('Missing buyer settings.');
    const next = update(document.value);
    await lock.verify();
    await writeBuyerConfigDocument(document.path, next);
    reportRetiredSettings(document.removed);
    console.log('Auto settings saved. Restart the buyer to apply them.');
  } finally {
    await lock.release();
  }
}
export async function main(
  args: string[],
  mode: SettingsCommand = BUYER_COMMANDS.AUTO,
) {
  try {
    await configure(args, mode);
  } catch (error) {
    console.error(
      error instanceof AutoSettingsError ? error.message : FAILURES[mode],
    );
    process.exitCode = 1;
  }
}
