import {
  optional,
  requiredField,
  type ConfigPath,
  type ConfigTable,
  type IssueList,
} from './node-config-fields';
import { priceDecimalField } from './node-config-price';

export const RATE_FIELDS = {
  input: 'input_per_mtok',
  output: 'output_per_mtok',
  cached: 'cached_input_per_mtok',
} as const;

export function tokenRates(
  row: ConfigTable,
  path: ConfigPath,
  issues: IssueList,
) {
  const rate = (item: unknown, at: ConfigPath) =>
    priceDecimalField(item, at, issues);
  const read = (key: string) => requiredField(row, key, path, issues, rate);
  return {
    inputPerMtok: read(RATE_FIELDS.input),
    outputPerMtok: read(RATE_FIELDS.output),
    cachedInputPerMtok: optional(row, RATE_FIELDS.cached, path, rate),
  };
}
