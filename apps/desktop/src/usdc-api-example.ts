// Builds an opt-in local request example without embedding the connection credential.
import { ROUTES } from '@gyblos/config/paths';

function shellLiteral(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function usdcApiExample(connection: { url: string; model: string }) {
  const endpoint = new URL(ROUTES.inference, connection.url).href;
  const body = JSON.stringify({
    model: connection.model,
    messages: [{ role: 'user', content: 'Hello' }],
  });
  return [
    `curl ${shellLiteral(endpoint)} \\`,
    '  --header "Authorization: Bearer $GYBLOS_API_KEY" \\',
    "  --header 'Content-Type: application/json' \\",
    `  --data ${shellLiteral(body)}`,
  ].join('\n');
}
