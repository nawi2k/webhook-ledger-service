import { describe, expect, it } from '@jest/globals';
import { LedgerEngine } from './ledgerEngine';
import { computeHmacSignature, verifyHmacSignature } from '../webhooks/hmacVerifier';
import { RetryQueue } from '../queue/retryQueue';

describe('webhook-ledger-service core', () => {
  it('verifica firma HMAC-SHA256 de forma segura', () => {
    const raw = JSON.stringify({ eventId: 'evt-1' });
    const secret = 'test-secret-key-123456';
    const sig = computeHmacSignature(raw, secret);

    expect(verifyHmacSignature(raw, sig, secret)).toBe(true);
    expect(verifyHmacSignature(raw, 'invalid', secret)).toBe(false);
  });

  it('liquida transferencia con doble entrada e idempotencia', () => {
    const ledger = new LedgerEngine();
    ledger.setInitialBalance('acc-a', 1000);
    ledger.setInitialBalance('acc-b', 200);

    const first = ledger.createTransfer({
      id: 'tx-1',
      idempotencyKey: 'evt-100',
      fromAccountId: 'acc-a',
      toAccountId: 'acc-b',
      amount: 350,
    });
    expect(first.created).toBe(true);

    ledger.transitionStatus('tx-1', 'PROCESSING');
    const settled = ledger.settleTransfer('tx-1');
    expect(settled.status).toBe('SETTLED');
    expect(ledger.getBalance('acc-a')).toBe(650);
    expect(ledger.getBalance('acc-b')).toBe(550);
    expect(ledger.getEntries()).toHaveLength(2);

    const duplicate = ledger.createTransfer({
      id: 'tx-2',
      idempotencyKey: 'evt-100',
      fromAccountId: 'acc-a',
      toAccountId: 'acc-b',
      amount: 350,
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.record.id).toBe('tx-1');
  });

  it('reintenta con backoff y marca DEAD_LETTER si supera maxRetries', async () => {
    const queue = new RetryQueue<string>({
      maxRetries: 2,
      baseDelayMs: 10,
      sleep: async () => {},
    });

    let calls = 0;
    const job = await queue.enqueueAndProcess('job-1', 'tx-9', async () => {
      calls += 1;
      throw new Error('timeout externo');
    });

    expect(calls).toBe(3);
    expect(job.status).toBe('DEAD_LETTER');
  });
});