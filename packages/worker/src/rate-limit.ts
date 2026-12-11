export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export async function allowed(limiter: RateLimiter, key: string) {
  try {
    return (await limiter.limit({ key })).success === true;
  } catch {
    return false;
  }
}
