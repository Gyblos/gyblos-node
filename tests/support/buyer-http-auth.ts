export const OPERATOR_TOKEN = 'synthetic-loopback-operator';

export function operatorFetch(url: string | URL, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set('authorization', `Bearer ${OPERATOR_TOKEN}`);
  return fetch(url, { ...init, headers });
}
