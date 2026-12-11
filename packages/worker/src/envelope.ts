import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export interface ResponseHeader {
  name: string;
  value: string;
}

export function errorResponse(
  context: Context,
  code: string,
  status: ContentfulStatusCode,
  header?: ResponseHeader,
) {
  if (header) context.header(header.name, header.value);
  return context.json({ error: code }, status);
}
