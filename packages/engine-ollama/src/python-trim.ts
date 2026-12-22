const PYTHON_WHITESPACE =
  '\\t\\n\\x0B\\x0C\\r\\x1C-\\x1F \\x85\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const PYTHON_TRIM = new RegExp(
  `^[${PYTHON_WHITESPACE}]+|[${PYTHON_WHITESPACE}]+$`,
  'gu',
);

export function pythonTrim(content: string) {
  return content.replace(PYTHON_TRIM, '');
}
