import { addressHref } from '../lib/config';
import { AddressIcon, FeesIcon, ProgramIcon } from './icons';
import { LongCode, type Fact } from './ui';

const RECIPIENTS = [
  { icon: AddressIcon, label: 'Paid to address', fees: false },
  { icon: FeesIcon, label: 'Gyblos fee address', fees: true },
] as const;

export const recipientFacts = (
  recipients: readonly string[],
  treasury: string,
): Fact[] =>
  RECIPIENTS.flatMap(({ icon, label, fees }) => {
    const addresses = recipients.filter(
      (address) => (address === treasury) === fees,
    );
    return addresses.length
      ? [
          {
            icon,
            label,
            value: addresses.map((address) => (
              <div key={address}>
                <LongCode
                  value={address}
                  label="address"
                  href={addressHref(address)}
                />
              </div>
            )),
          },
        ]
      : [];
  });

export const programFact = (programId: string): Fact => ({
  icon: ProgramIcon,
  label: 'Payments program',
  value: (
    <LongCode
      value={programId}
      label="program address"
      href={addressHref(programId)}
    />
  ),
});
