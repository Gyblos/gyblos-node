export const COPY_FIELD_PREVIEW = `export function CopyField({
  id,
  label,
  value,
  secret = false, iconOnly = false,
  actionLabel,
  disabled,
  onCopy,
}: {
  id: string;
  label: string;
  value: string;
  secret?: boolean; iconOnly?: boolean;
  actionLabel: string;
  disabled?: boolean;
  onCopy: () => boolean | Promise<boolean>;
}) {
  return (
    <div className="ui-field">
      <label htmlFor={id}>{label}</label>
      <div className="ui-copy-field">
        <FormInput
          id={id}
          readOnly
          type={secret ? 'password' : 'text'}
          value={value}
        />
        <PreviewCopyButton iconOnly={iconOnly} label={actionLabel} disabled={disabled} onCopy={onCopy} />
      </div>
    </div>
  );
}

`;

export const BUYER_FUNDING_ADDRESS_PREVIEW = `export function BuyerFundingAddress({ funding }: { funding: BuyerFunding }) {
  const addressId = useId();
  return (
    <CopyField
      id={addressId}
      label="Buyer wallet address"
      value={funding.payer}
      actionLabel="Copy address"
      onCopy={async () =>
        (await window.desktopFunding?.copyAddress(funding.payer).catch(() => false)) === true
      }
    />
  );
}

`;

export const ADDRESS_FIELD_PREVIEW = `export function AddressField({ address }: { address: string }) {
  const id = useId();
  return (
    <CopyField
      id={id}
      label="Wallet address"
      value={address}
      iconOnly actionLabel="Copy wallet address"
      onCopy={async () =>
        (await window.desktopWallet?.copyAddress(address).catch(() => false)) === true
      }
    />
  );
}
`;
