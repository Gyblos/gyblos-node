const PYTHON_WHITESPACE =
  '\\t\\n\\x0B\\x0C\\r\\x1C-\\x1F \\x85\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const PYTHON_SPACE = new RegExp(`[${PYTHON_WHITESPACE}]`, 'u');

export function pythonTrim(content: string) {
  let start = 0;
  let end = content.length;
  while (start < end && PYTHON_SPACE.test(content[start]!)) start++;
  while (end > start && PYTHON_SPACE.test(content[end - 1]!)) end--;
  return content.slice(start, end);
}
