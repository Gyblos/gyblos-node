import { PromoSettingsError, setPromoCode } from '@gyblos/buyer/promo-settings';

export async function main(args: string[]) {
  try {
    if (args.length !== 1)
      throw new PromoSettingsError(
        'Usage: gyblos buyer code <promo code> | off',
      );
    const code = args[0] === 'off' ? null : args[0]!;
    await setPromoCode(process.env, code);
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
