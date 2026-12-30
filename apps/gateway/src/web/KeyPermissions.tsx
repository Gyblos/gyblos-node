import { Checkbox } from './components/ui/checkbox';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from './components/ui/field';
import type { Summary } from './data';

export interface Permissions {
  external: boolean;
  managed: boolean;
}
export function KeyPermissions({
  account,
  values,
  set,
}: {
  account: Summary;
  values: Permissions;
  set: (values: Permissions) => void;
}) {
  return (
    <>
      {account.shared && account.promotions && (
        <FieldDescription>
          This key can use free models. After you claim welcome credit, all
          active keys share that balance on models marked Welcome credit.
        </FieldDescription>
      )}
      {account.creditsEnabled && (
        <Field orientation="horizontal">
          <Checkbox
            id="credit-access"
            checked={values.managed}
            onCheckedChange={(managed) => set({ ...values, managed })}
            aria-describedby="credit-info"
          />
          <FieldContent>
            <FieldLabel htmlFor="credit-access">
              Allow spending Gyblos credits
            </FieldLabel>
            <FieldDescription id="credit-info">
              Anyone with this key can use your available balance and future
              top-ups on managed models. The daily limit counts requests.
            </FieldDescription>
          </FieldContent>
        </Field>
      )}
      <Field orientation="horizontal">
        <Checkbox
          id="external-access"
          checked={values.external}
          onCheckedChange={(external) => set({ ...values, external })}
          aria-describedby="external-info"
        />
        <FieldContent>
          <FieldLabel htmlFor="external-access">
            Allow my external providers
          </FieldLabel>
          <FieldDescription id="external-info">
            Anyone with this key can use connected providers, including those
            added later. Your providers may charge you.
          </FieldDescription>
        </FieldContent>
      </Field>
    </>
  );
}
