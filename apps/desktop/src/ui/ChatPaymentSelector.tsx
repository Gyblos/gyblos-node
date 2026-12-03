// Selects the current chat payment method without initiating payment operations.
import { Check, CurrencyCircleDollar } from '@phosphor-icons/react';

import { PAYMENT_METHOD, type PaymentMethod } from '../constants';
import { Dropdown } from './Dropdown';
import { MenuItem } from './UI';

const METHOD_LABEL = 'USDC';
function PaymentIcon() {
  return <CurrencyCircleDollar size={16} aria-hidden="true" />;
}

type PaymentSelection = {
  value: PaymentMethod;
  locked: boolean;
  onChange: (value: PaymentMethod) => void;
};
type Props = PaymentSelection & {
  onManage: () => void;
};
export function ChatPaymentSelector({
  value,
  locked,
  onChange,
  onManage,
}: Props) {
  return (
    <Dropdown
      label="Choose payment method"
      searchLabel="Search payment methods"
      iconOnly
      trigger={<PaymentIcon />}
    >
      {(close, query) => {
        const options = [PAYMENT_METHOD.USDC].filter((method) =>
          METHOD_LABEL.toLowerCase().includes(query.trim().toLowerCase()),
        );
        return (
          <>
            {options.map((method) => (
              <MenuItem
                key={method}
                role="menuitemradio"
                checked={value === method}
                disabled={locked && value !== method}
                label={METHOD_LABEL}
                detail="Gyblos network · signed quotes"
                leading={<PaymentIcon />}
                trailing={value === method && <Check size={16} />}
                onClick={() => {
                  close();
                  if (!locked && method !== value) onChange(method);
                }}
              />
            ))}
            {!options.length && (
              <p className="dropdown-note" role="status">
                No payment methods found
              </p>
            )}
            <MenuItem
              footer
              label="Manage payments"
              onClick={() => {
                close();
                onManage();
              }}
            />
          </>
        );
      }}
    </Dropdown>
  );
}
