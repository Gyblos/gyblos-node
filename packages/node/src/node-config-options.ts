import {
  REQUEST_OPTIONS,
  type EngineKind,
  type RequestOption,
} from '@gyblos/protocol/constants';

import { ENGINE_REQUEST_OPTIONS, NODE_CONFIG_ISSUE_CODES } from './constants';
import {
  oneOf,
  optional,
  type ConfigPath,
  type ConfigTable,
  type IssueList,
} from './node-config-fields';

export function distinctItems<T extends string>(
  value: readonly unknown[],
  accepted: readonly T[],
  path: ConfigPath,
  issues: IssueList,
): T[] | undefined {
  const mark = issues.mark();
  const items: T[] = [];
  value.forEach((entry, index) => {
    const item = oneOf(entry, accepted, [...path, index], issues);
    if (item === undefined) return;
    if (items.includes(item))
      issues.add(NODE_CONFIG_ISSUE_CODES.DUPLICATE_VALUE, [...path, index]);
    else items.push(item);
  });
  return issues.cleanSince(mark) ? items : undefined;
}

export function offerOptions(
  entry: ConfigTable,
  kind: EngineKind | undefined,
  path: ConfigPath,
  issues: IssueList,
) {
  return optional(entry, 'options', path, (value, at) =>
    Array.isArray(value)
      ? distinctItems<RequestOption>(
          value,
          kind
            ? ENGINE_REQUEST_OPTIONS[kind].accepted
            : Object.values(REQUEST_OPTIONS),
          at,
          issues,
        )
      : issues.add(NODE_CONFIG_ISSUE_CODES.WRONG_TYPE, at),
  );
}
