import {
  AutoSettingsError,
  setBuyerExistingChannelOnly,
  setBuyerRenewalBudget,
  withAutoPrices,
} from '@gyblos/buyer/auto-settings';
import { BUYER_COMMANDS, BUYER_SELECTION } from '@gyblos/buyer/constants';
import { armBuyerOpeningGrant } from '@gyblos/buyer/opening-grant';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import {
  pricePerMtokToAtomicPerMtok,
  usdcToAtomic,
} from '@gyblos/node/node-config-price';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

function autoUpdate(args: string[]) {
  const disable = args.length === 1 && args[0] === 'off';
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
function budgetUpdate(args: string[]) {
  if (args.length !== 1)
    throw new AutoSettingsError(
      'Usage: gyblos buyer budget <total USDC> | off',
    );
  const budget = args[0] === 'off' ? null : String(usdcToAtomic(args[0]!));
  return setBuyerRenewalBudget(process.env, budget);
}
function existingChannelUpdate(args: string[]) {
  if (args.length !== 1 || (args[0] !== 'on' && args[0] !== 'off'))
    throw new AutoSettingsError(
      'Usage: gyblos buyer existing-channel on | off',
    );
  return setBuyerExistingChannelOnly(process.env, args[0] === 'on');
}
function authorizeUpdate(args: string[]) {
  if (args.length !== 1)
    throw new AutoSettingsError('Usage: gyblos buyer authorize <grant JSON>');
  let value: unknown;
  try {
    value = JSON.parse(args[0]!);
  } catch {
    throw new AutoSettingsError('Usage: gyblos buyer authorize <grant JSON>');
  }
  return armBuyerOpeningGrant(process.env, value);
}
type SettingsCommand =
  | typeof BUYER_COMMANDS.AUTO
  | typeof BUYER_COMMANDS.BUDGET
  | typeof BUYER_COMMANDS.EXISTING_CHANNEL
  | typeof BUYER_COMMANDS.AUTHORIZE;
const FAILURES: Record<SettingsCommand, string> = {
  [BUYER_COMMANDS.AUTO]: 'Could not configure Auto.',
  [BUYER_COMMANDS.BUDGET]: 'Could not configure the renewal budget.',
  [BUYER_COMMANDS.EXISTING_CHANNEL]:
    'Could not configure existing-channel-only mode.',
  [BUYER_COMMANDS.AUTHORIZE]: 'Could not authorize a replacement.',
};
async function configure(args: string[], mode: SettingsCommand) {
  if (mode === BUYER_COMMANDS.BUDGET) {
    await budgetUpdate(args);
    console.log('Renewal budget saved.');
    return;
  }
  if (mode === BUYER_COMMANDS.EXISTING_CHANNEL) {
    await existingChannelUpdate(args);
    console.log('Existing-channel-only mode saved.');
    return;
  }
  if (mode === BUYER_COMMANDS.AUTHORIZE) {
    const intent = await authorizeUpdate(args);
    console.log(intent);
    return;
  }
  const update = autoUpdate(args);
  const { path, exists } = await checkBuyerInit(process.env);
  if (!exists) throw new AutoSettingsError('Run `gyblos buyer init` first.');
  const lock = await acquireProcessLock(
    rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const data = await readPrivateFile(path, BUYER_SELECTION.maxConfigBytes);
    if (!data) throw new AutoSettingsError('Missing buyer settings.');
    const value: unknown = JSON.parse(data);
    const next = update(value);
    await lock.verify();
    await writePrivateFile(
      path,
      JSON.stringify(next, null, 2) + '\n',
      BUYER_SELECTION.maxConfigBytes,
    );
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
