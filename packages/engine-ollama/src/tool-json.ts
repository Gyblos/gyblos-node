import { readPythonJson } from './python-json';

function checkValue(value: unknown, check: (text: string) => void) {
  if (typeof value === 'string') check(value);
  else if (Array.isArray(value))
    for (const item of value) checkValue(item, check);
  else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value)) {
      check(key);
      checkValue(item, check);
    }
}

export function checkedToolJson(
  json: string,
  check: (text: string) => void,
): unknown {
  readPythonJson(json);
  const value: unknown = JSON.parse(json);
  checkValue(value, check);
  return value;
}
