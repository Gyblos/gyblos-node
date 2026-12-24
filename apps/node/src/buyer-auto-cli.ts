import {
  AutoSettingsError,
  MAX_CHANNELS_USAGE,
  maxSpendAtomic,
  setBuyerMaxChannels,
  setBuyerMaxSpend,
  setBuyerWhenExhausted,
  withAutoPrices,
} from '@gyblos/buyer/auto-settings';
import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
  readBuyerConfigDocument,
  writeBuyerConfigDocument,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_COMMANDS } from '@gyblos/buyer/command-constants';
import { BUYER_SETTINGS_MESSAGES } from '@gyblos/buyer/constants';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import {
  atomicToUsdc,
  pricePerMtokToAtomicPerMtok,
  usdcToAtomic,
} from '@gyblos/node/node-config-price';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { buyerHomeFailure, withCause } from './buyer-home-failure';
import { missingPriceLimits } from './buyer-init-text';
import { reportRetiredSettings } from './buyer-retired-notice';
import { BUYER_SETTINGS_ERRORS, failureEntry } from './cli-failure';
import { jsonArguments, jsonFailure, jsonSuccess } from './cli-json';
import { ARGUMENT_VALUES, EXIT } from './constants';

const USAGES = {
  auto: 'Usage: gyblos buyer auto <max input USDC/Mtok> <max output USDC/Mtok> | off [--json]',
  whenExhausted:
    'Usage: gyblos buyer when-exhausted continue <total USDC> | ask | stop [--json]',
} as const;

function autoUpdate(args: string[]) {
  const disable = args.length === 1 && args[0] === ARGUMENT_VALUES.OFF;
  if (!disable && args.length !== 2) throw new AutoSettingsError(USAGES.auto);
  const prices = disable
    ? undefined
    : {
        inputAtomicPerMtok: String(pricePerMtokToAtomicPerMtok(args[0]!)),
        outputAtomicPerMtok: String(pricePerMtokToAtomicPerMtok(args[1]!)),
      };
  return {
    prices: prices ?? null,
    update: (value: unknown) => withAutoPrices(value, prices ?? null),
  };
}
async function whenExhaustedUpdate(args: string[]) {
  if (args[0] === CHANNEL_WHEN_EXHAUSTED.CONTINUE && args.length === 2) {
    const setting = {
      mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      budgetAtomic: String(usdcToAtomic(args[1]!)),
    };
    return {
      setting,
      removed: await setBuyerWhenExhausted(process.env, setting),
    };
  }
  const mode = args[0];
  if (
    args.length === 1 &&
    (mode === CHANNEL_WHEN_EXHAUSTED.ASK ||
      mode === CHANNEL_WHEN_EXHAUSTED.STOP)
  )
    return {
      setting: { mode },
      removed: await setBuyerWhenExhausted(process.env, { mode }),
    };
  throw new AutoSettingsError(USAGES.whenExhausted);
}
async function maxChannelsUpdate(args: string[]) {
  if (args.length !== 1 || !/^\d+$/.test(args[0]!))
    throw new AutoSettingsError(MAX_CHANNELS_USAGE);
  return {
    maxChannels: Number(args[0]),
    removed: await setBuyerMaxChannels(process.env, Number(args[0])),
  };
}
async function maxSpendUpdate(args: string[]) {
  const maxAtomic = maxSpendAtomic(args.length === 1 ? args[0] : undefined);
  return { maxAtomic, removed: await setBuyerMaxSpend(process.env, maxAtomic) };
}
async function missingToPay() {
  const config = await loadBuyerSelectionConfig(process.env);
  if (!config) return undefined;
  const { sellers, discovery, pinnedNodeId, request } = config;
  const pays = sellers.length
    ? Object.values(request.priceCeilings).some((price) => price !== '0')
    : discovery?.paidAuto === true || pinnedNodeId !== undefined;
  return pays
    ? undefined
    : missingPriceLimits(config, buyerConfigPaths(process.env).config);
}
type SettingsCommand =
  | typeof BUYER_COMMANDS.AUTO
  | typeof BUYER_COMMANDS.WHEN_EXHAUSTED
  | typeof BUYER_COMMANDS.MAX_CHANNELS
  | typeof BUYER_COMMANDS.MAX;
const FAILURES: Record<SettingsCommand, string> = {
  [BUYER_COMMANDS.AUTO]: 'Could not configure Auto.',
  [BUYER_COMMANDS.WHEN_EXHAUSTED]:
    'Could not configure exhausted-channel behavior.',
  [BUYER_COMMANDS.MAX_CHANNELS]: 'Could not limit open channels.',
  [BUYER_COMMANDS.MAX]: 'Could not set the spending maximum.',
};
async function configure(args: string[], mode: SettingsCommand, json: boolean) {
  if (mode === BUYER_COMMANDS.MAX) {
    const { maxAtomic, removed } = await maxSpendUpdate(args);
    if (json) return { command: mode, maxAtomic, removed };
    reportRetiredSettings(removed);
    console.log(
      `Spending maximum per answer saved: ${atomicToUsdc(BigInt(maxAtomic))} USDC.`,
    );
    const missing = maxAtomic === '0' ? undefined : await missingToPay();
    if (missing) console.log(`To also pay for answers: ${missing}`);
    return undefined;
  }
  if (mode === BUYER_COMMANDS.MAX_CHANNELS) {
    const { maxChannels, removed } = await maxChannelsUpdate(args);
    if (json) return { command: mode, maxChannels, removed };
    reportRetiredSettings(removed);
    console.log('Most channels open at once saved.');
    return undefined;
  }
  if (mode === BUYER_COMMANDS.WHEN_EXHAUSTED) {
    const { setting, removed } = await whenExhaustedUpdate(args);
    if (json) return { command: mode, whenExhausted: setting, removed };
    reportRetiredSettings(removed);
    console.log('Exhausted-channel behavior saved.');
    return undefined;
  }
  const { prices, update } = autoUpdate(args);
  const { exists } = await checkBuyerInit(process.env);
  if (!exists)
    throw new AutoSettingsError(BUYER_SETTINGS_MESSAGES.INIT_REQUIRED);
  const lock = await acquireProcessLock(
    rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    const document = await readBuyerConfigDocument(process.env, {
      removeRetired: true,
      validate: update,
    });
    if (!document) throw new AutoSettingsError(BUYER_SETTINGS_MESSAGES.MISSING);
    const next = update(document.value);
    await lock.verify();
    await writeBuyerConfigDocument(document.path, next);
    if (json) return { command: mode, prices, removed: document.removed };
    reportRetiredSettings(document.removed);
    console.log('Auto settings saved. Restart the buyer to apply them.');
    return undefined;
  } finally {
    await lock.release();
  }
}

const invalidPrice = (error: unknown) =>
  error instanceof NodeError && error.code === NODE_ERROR_CODES.INVALID_PRICE;

const PRICE_USAGE: Partial<Record<SettingsCommand, string>> = {
  [BUYER_COMMANDS.AUTO]: USAGES.auto,
  [BUYER_COMMANDS.WHEN_EXHAUSTED]: USAGES.whenExhausted,
};

async function settingsFailure(error: unknown, mode: SettingsCommand) {
  const code = settingsCode(error);
  if (code !== undefined) {
    const usage = invalidPrice(error) ? PRICE_USAGE[mode] : undefined;
    return {
      code,
      entry: failureEntry(code),
      message:
        usage ??
        (error instanceof AutoSettingsError ? error.message : FAILURES[mode]),
    };
  }
  const failure = await buyerHomeFailure(error, process.env);
  if (failure)
    return { ...failure, message: withCause(FAILURES[mode], failure) };
  return { code, entry: failureEntry(code), message: FAILURES[mode] };
}

function settingsCode(error: unknown) {
  if (invalidPrice(error)) return BUYER_SETTINGS_ERRORS.INVALID;
  if (!(error instanceof AutoSettingsError)) return undefined;
  if (error.message.startsWith('Usage:')) return BUYER_SETTINGS_ERRORS.USAGE;
  if (
    error.message === BUYER_SETTINGS_MESSAGES.INIT_REQUIRED ||
    error.message === BUYER_SETTINGS_MESSAGES.MISSING
  )
    return BUYER_SETTINGS_ERRORS.MISSING;
  return BUYER_SETTINGS_ERRORS.INVALID;
}

export async function main(
  args: string[],
  mode: SettingsCommand = BUYER_COMMANDS.AUTO,
) {
  const { json, args: words } = jsonArguments(args);
  const output = { stdout: (text: string) => process.stdout.write(text) };
  try {
    const data = await configure(words, mode, json);
    if (json && data !== undefined)
      process.exitCode = jsonSuccess(output, data);
  } catch (error) {
    const { code, entry, message } = await settingsFailure(error, mode);
    if (json) {
      process.exitCode = jsonFailure(output, entry, message, EXIT.failure, {
        code: code ?? null,
      });
      return;
    }
    console.error(message);
    process.exitCode = 1;
  }
}
