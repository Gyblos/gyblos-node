import { cache } from 'react';

export const requestNow = cache(() => Date.now());
