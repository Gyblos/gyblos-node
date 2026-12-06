import { COOKIE } from './constants';

export function storeCookie(name: string, value: string): boolean {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${value}; Path=/; Max-Age=${COOKIE.maxAgeSeconds}; SameSite=Lax${secure}`;
  return document.cookie.split('; ').includes(`${name}=${value}`);
}
