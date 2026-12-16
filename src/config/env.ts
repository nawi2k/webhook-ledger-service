import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  WEBHOOK_SECRET: z.string().min(16).default('dev-webhook-secret-change-me-123456'),
  MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(5),
  BASE_RETRY_DELAY_MS: z.coerce.number().int().min(50).default(250),
  DATABASE_URL: z.string().optional(),
});

export const env = envSchema.parse(process.env);