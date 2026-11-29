import { controlAddress } from '@gyblos/protocol/control-validation';

export function addressLookup(value: string): string | null {
  try {
    return controlAddress(value);
  } catch {
    return null;
  }
}
