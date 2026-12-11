import { NextResponse, type NextRequest } from 'next/server';

import { urlNetworkCookie } from './lib/network';

export function middleware(request: NextRequest) {
  const cookie = urlNetworkCookie(
    request.nextUrl.searchParams,
    request.nextUrl.protocol === 'https:',
  );
  if (!cookie) return NextResponse.next();
  request.cookies.set(cookie.name, cookie.value);
  const response = NextResponse.next({ request: { headers: request.headers } });
  response.cookies.set(cookie);
  return response;
}
