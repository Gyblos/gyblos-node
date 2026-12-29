export const ATTRIBUTION = {
  cohort: 90,
  activation: 7,
  conversion: 30,
  capacity: 500,
  bytes: 100_000,
  minimum: 10,
  timeout: 1000,
  enabled: '1',
} as const;

export async function matchFor(nonce: string, account: string) {
  const bytes = new TextEncoder().encode(
    'gyblos/grant-attribution/v1/' + nonce + '/' + account,
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export type Milestones = {
  signup: number;
  first: number | null;
  paid: number | null;
};
export type Participant = Milestones & { match: string };
export type Audience = {
  nonce: string;
  through: number;
  members: Participant[];
};
