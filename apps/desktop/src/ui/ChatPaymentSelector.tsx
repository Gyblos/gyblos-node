// Selects the current chat payment method without initiating payment operations.
import { Check, CurrencyCircleDollar } from '@phosphor-icons/react';

import { Dropdown } from './Dropdown';
import { MenuItem } from './UI';

const METHOD_LABEL = 'USDC';
function PaymentIcon() {
  return <CurrencyCircleDollar size={16} aria-hidden="true" />;
}

export function ChatPaymentSelector({ onManage }: { onManage: () => void }) {
  return (
    <Dropdown
      label="Choose payment method"
      searchLabel="Search payment methods"
      iconOnly
      trigger={<PaymentIcon />}
    >
      {(close, query) => {
        const visible = METHOD_LABEL.toLowerCase().includes(
          query.trim().toLowerCase(),
        );
        return (
          <>
            {visible && (
              <MenuItem
                role="menuitemradio"
                checked={true}
                label={METHOD_LABEL}
                detail="Gyblos network · signed quotes"
                leading={<PaymentIcon />}
                trailing={<Check size={16} />}
                onClick={() => close()}
              />
            )}
            {!visible && (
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
