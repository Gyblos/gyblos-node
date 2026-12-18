import { COOKIE } from './constants';

export function storeCookie(name: string, value: string): boolean {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${value}; Path=${COOKIE.path}; Max-Age=${COOKIE.maxAgeSeconds}; SameSite=${COOKIE.sameSite}${secure}`;
  return document.cookie.split('; ').includes(`${name}=${value}`);
}
