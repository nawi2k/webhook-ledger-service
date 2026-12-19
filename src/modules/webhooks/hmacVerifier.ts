import crypto from 'node:crypto';
import { z } from 'zod';

export const webhookEventSchema = z.object({
  eventId: z.string().min(1),
  type: z.enum(['PAYMENT_SUCCEEDED', 'PAYMENT_FAILED', 'TRANSFER_INITIATED']),
  timestamp: z.number().int().positive(),
  data: z.object({
    transferId: z.string().min(1),
    fromAccountId: z.string().min(1),
    toAccountId: z.string().min(1),
    amount: z.number().positive(),
    currency: z.string().min(3).max(5).default('ARS'),
  }),
});

export type WebhookEvent = z.infer<typeof webhookEventSchema>;

export function computeHmacSignature(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifyHmacSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader) return false;
  const expected = computeHmacSignature(rawBody, secret);
  const providedBuf = Buffer.from(signatureHeader, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function isTimestampFresh(
  timestampMs: number,
  maxAgeMs = 5 * 60 * 1000,
  nowMs = Date.now()
): boolean {
  return Math.abs(nowMs - timestampMs) <= maxAgeMs;
}