import { PromoSettingsError, setPromoCode } from '@gyblos/buyer/promo-settings';

import { reportRetiredSettings } from './buyer-retired-notice';
import { ARGUMENT_VALUES } from './constants';

export async function main(args: string[]) {
  try {
    if (args.length !== 1)
      throw new PromoSettingsError(
        'Usage: gyblos buyer code <promo code> | off',
      );
    const code = args[0] === ARGUMENT_VALUES.OFF ? null : args[0]!;
    reportRetiredSettings(await setPromoCode(process.env, code));
    console.log(
      code === null
        ? 'Promo code removed. Restart the buyer to apply.'
        : 'Promo code saved. Restart the buyer to apply it.',
    );
  } catch (error) {
    console.error(
      error instanceof PromoSettingsError
        ? error.message
        : 'Could not save the promo code.',
    );
    process.exitCode = 1;
  }
}
