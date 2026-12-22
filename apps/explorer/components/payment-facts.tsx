import { addressHref } from '../lib/config';
import { LongCode, type Fact } from './ui';

const RECIPIENTS = [
  { label: 'Paid to address', fees: false },
  { label: 'Gyblos fee address', fees: true },
] as const;

export const recipientFacts = (
  recipients: readonly string[],
  treasury: string,
): Fact[] =>
  RECIPIENTS.flatMap(({ label, fees }) => {
    const addresses = recipients.filter(
      (address) => (address === treasury) === fees,
    );
    return addresses.length
      ? [
          {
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
  label: 'Payments program',
  value: (
    <LongCode
      value={programId}
      label="program address"
      href={addressHref(programId)}
    />
  ),
});
