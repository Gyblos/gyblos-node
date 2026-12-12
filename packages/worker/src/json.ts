const JSON_CONTENT_TYPE = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;

export function isJsonContentType(value: string | undefined) {
  return JSON_CONTENT_TYPE.test(value ?? '');
}

export function decodeUtf8(
  bytes: ArrayBuffer | ArrayBufferView,
  fail: () => never,
): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return fail();
  }
}

export function parseJson(text: string, fail: () => never): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fail();
  }
}

export function checkJsonDepth(
  value: unknown,
  maxDepth: number,
  fail: () => never,
) {
  const pending = [{ value, depth: 0 }];
  while (pending.length) {
    const item = pending.pop()!;
    if (item.depth > maxDepth) fail();
    if (item.value && typeof item.value === 'object')
      for (const child of Object.values(item.value))
        pending.push({ value: child, depth: item.depth + 1 });
  }
}
