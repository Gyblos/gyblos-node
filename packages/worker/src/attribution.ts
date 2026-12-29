export const ATTRIBUTION = {
  cohort: 90,
  activation: 7,
  conversion: 30,
  page: 256,
  capacity: 8192,
  bytes: 1_572_864,
  minimum: 10,
  timeout: 2500,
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
