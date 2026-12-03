// Presents payment choices without creating sessions or accessing wallet state.
import { CurrencyCircleDollar } from '@phosphor-icons/react';

import { PAYMENT_METHOD, type PaymentMethod } from '../constants';
import { ChoiceCard } from './UI';

export function PaymentMethodSelector({
  value,
  onChange,
  name,
  label = 'Payment method',
  lockChange = false,
}: {
  value: PaymentMethod;
  onChange: (value: PaymentMethod) => void;
  name: string;
  label?: string;
  lockChange?: boolean;
}) {
  return (
    <fieldset
      className="ui-choice-grid"
      role="radiogroup"
      aria-label={label}
      disabled={lockChange}
    >
      <ChoiceCard
        name={name}
        title="USDC wallet"
        description="Preview"
        leading={<CurrencyCircleDollar size={24} />}
        selected={value === PAYMENT_METHOD.USDC}
        onSelect={() => onChange(PAYMENT_METHOD.USDC)}
      />
    </fieldset>
  );
}
