import { PATHS, PRODUCT } from '../constants';
import type { Scope } from './auth';

export async function choiceRevision(token: string) {
  const bytes = new TextEncoder().encode('gyblos/consent/v1/' + token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export function flowCookie(context: Scope) {
  const path = context.req.path;
  return path === PATHS.github || path === PATHS.githubCallback
    ? PRODUCT.web
    : PRODUCT.device;
}

export function bindAttempt(context: Scope, challenge: string) {
  const method = flowCookie(context);
  context.set('attempt', (reference) =>
    choiceRevision(method + '/' + reference + '/' + challenge),
  );
}
