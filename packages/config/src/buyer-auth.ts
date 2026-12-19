export const BUYER_AUTH_REQUIRED = false;

export const BUYER_LOGIN_KEYS: readonly {
  kid: string;
  publicKey: string;
}[] = [
  {
    kid: 'gyblos-auth-20261219-01',
    publicKey:
      '403490eae59b3927b807d35907dbfc3eeb250f8e21e0727bace9e412f802b0a4',
  },
];

export const BUYER_AUTH_KEYS = BUYER_AUTH_REQUIRED ? BUYER_LOGIN_KEYS : [];

export const BUYER_AUTH_ORIGIN = 'https://auth.gyblos.com';

export const SELLER_REQUIRES_BUYER_AUTH = false;
