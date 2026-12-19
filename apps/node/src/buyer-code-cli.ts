import { BUYER_COMMANDS } from '@gyblos/buyer/command-constants';
import { BUYER_SETTINGS_MESSAGES } from '@gyblos/buyer/constants';
import { PromoSettingsError, setPromoCode } from '@gyblos/buyer/promo-settings';

import { reportRetiredSettings } from './buyer-retired-notice';
import { failureEntry, PROMO_CODE_ERRORS } from './cli-failure';
import { jsonArguments, jsonFailure, jsonSuccess } from './cli-json';
import { ARGUMENT_VALUES, EXIT } from './constants';

function promoCodeOf(error: unknown) {
  if (!(error instanceof PromoSettingsError)) return undefined;
  if (error.message.startsWith('Usage:')) return PROMO_CODE_ERRORS.USAGE;
  if (
    error.message === BUYER_SETTINGS_MESSAGES.INIT_REQUIRED ||
    error.message === BUYER_SETTINGS_MESSAGES.MISSING
  )
    return PROMO_CODE_ERRORS.MISSING;
  return PROMO_CODE_ERRORS.INVALID;
}

export async function main(args: string[]) {
  const { json, args: words } = jsonArguments(args);
  const output = { stdout: (text: string) => process.stdout.write(text) };
  try {
    if (words.length !== 1)
      throw new PromoSettingsError(
        'Usage: gyblos buyer code <promo code> | off [--json]',
      );
    const code = words[0] === ARGUMENT_VALUES.OFF ? null : words[0]!;
    const removed = await setPromoCode(process.env, code);
    if (json) {
      process.exitCode = jsonSuccess(output, {
        command: BUYER_COMMANDS.CODE,
        promoCodeSet: code !== null,
        removed,
      });
      return;
    }
    reportRetiredSettings(removed);
    console.log(
      code === null
        ? 'Promo code removed. Restart the buyer to apply.'
        : 'Promo code saved. Restart the buyer to apply it.',
    );
  } catch (error) {
    const message =
      error instanceof PromoSettingsError
        ? error.message
        : 'Could not save the promo code.';
    const failure = promoCodeOf(error);
    if (json) {
      process.exitCode = jsonFailure(
        output,
        failureEntry(failure),
        message,
        EXIT.failure,
        { code: failure ?? null },
      );
      return;
    }
    console.error(message);
    process.exitCode = 1;
  }
}
