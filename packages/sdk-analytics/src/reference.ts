import { z } from 'zod/mini';

export const reference = z.uuidv4().check(z.lowercase());
