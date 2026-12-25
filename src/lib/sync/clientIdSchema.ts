import { z } from 'zod';

/** Client-supplied entity id: admits both cuid2 and UUID. Optional on every create. */
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const clientIdSchema = z
  .string()
  .regex(CLIENT_ID_PATTERN, 'id must be 8-64 characters of A-Z a-z 0-9 _ -')
  .optional();
