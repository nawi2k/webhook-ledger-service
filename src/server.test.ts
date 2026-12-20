import http from 'node:http';
import { describe, expect, it } from '@jest/globals';
import { createApp } from './server';
import { LedgerEngine } from './modules/ledger/ledgerEngine';
import { RetryQueue } from './modules/queue/retryQueue';
import { computeHmacSignature } from './modules/webhooks/hmacVerifier';

function requestJson(
  server: http.Server,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('Servidor sin puerto TCP'));
      return;
    }

    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk.toString('utf8');
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 500,
            data: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
          });
        });
      }
    );

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('POST /webhooks/payments integration', () => {
  const secret = 'integration-secret-key-123456';

  function buildTestServer() {
    const ledger = new LedgerEngine();
    ledger.setInitialBalance('acc-origin', 5000);
    ledger.setInitialBalance('acc-dest', 1000);

    const queue = new RetryQueue<string>({
      maxRetries: 2,
      baseDelayMs: 5,
      sleep: async () => {},
    });

    const app = createApp({ ledger, queue, webhookSecret: secret });
    const server = http.createServer(app);
    return { server, ledger };
  }

  it('rechaza firma HMAC inválida con 401', async () => {
    const { server } = buildTestServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const event = {
        eventId: 'evt-bad-sig',
        type: 'PAYMENT_SUCCEEDED',
        timestamp: Date.now(),
        data: {
          transferId: 'tx-bad-sig',
          fromAccountId: 'acc-origin',
          toAccountId: 'acc-dest',
          amount: 1000,
          currency: 'ARS',
        },
      };

      const res = await requestJson(server, 'POST', '/webhooks/payments', event, {
        'x-signature-256': 'firma-invalida',
      });

      expect(res.status).toBe(401);
      expect(res.data.error).toBe('Firma HMAC inválida');
    } finally {
      server.close();
    }
  });

  it('rechaza timestamp expirado con 408', async () => {
    const { server } = buildTestServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const event = {
        eventId: 'evt-stale',
        type: 'PAYMENT_SUCCEEDED',
        timestamp: Date.now() - 10 * 60 * 1000,
        data: {
          transferId: 'tx-stale',
          fromAccountId: 'acc-origin',
          toAccountId: 'acc-dest',
          amount: 1000,
          currency: 'ARS',
        },
      };

      const raw = JSON.stringify(event);
      const sig = computeHmacSignature(raw, secret);

      const res = await requestJson(server, 'POST', '/webhooks/payments', event, {
        'x-signature-256': sig,
      });

      expect(res.status).toBe(408);
    } finally {
      server.close();
    }
  });

  it('liquida transferencia válida y deduplica reenvíos del mismo eventId', async () => {
    const { server, ledger } = buildTestServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const event = {
        eventId: 'evt-ok-1',
        type: 'PAYMENT_SUCCEEDED',
        timestamp: Date.now(),
        data: {
          transferId: 'tx-ok-1',
          fromAccountId: 'acc-origin',
          toAccountId: 'acc-dest',
          amount: 1500,
          currency: 'ARS',
        },
      };

      const raw = JSON.stringify(event);
      const sig = computeHmacSignature(raw, secret);

      const first = await requestJson(server, 'POST', '/webhooks/payments', event, {
        'x-signature-256': sig,
      });
      expect(first.status).toBe(200);
      expect(first.data.deduplicated).toBe(false);
      expect(ledger.getBalance('acc-origin')).toBe(3500);
      expect(ledger.getBalance('acc-dest')).toBe(2500);

      const replay = await requestJson(server, 'POST', '/webhooks/payments', event, {
        'x-signature-256': sig,
      });
      expect(replay.status).toBe(200);
      expect(replay.data.deduplicated).toBe(true);
      expect(ledger.getBalance('acc-origin')).toBe(3500);
      expect(ledger.getBalance('acc-dest')).toBe(2500);
      expect(ledger.getEntries()).toHaveLength(2);
    } finally {
      server.close();
    }
  });

  it('marca DEAD_LETTER con 422 si falta saldo para liquidar', async () => {
    const { server } = buildTestServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const event = {
        eventId: 'evt-no-funds',
        type: 'PAYMENT_SUCCEEDED',
        timestamp: Date.now(),
        data: {
          transferId: 'tx-no-funds',
          fromAccountId: 'acc-origin',
          toAccountId: 'acc-dest',
          amount: 999999,
          currency: 'ARS',
        },
      };

      const raw = JSON.stringify(event);
      const sig = computeHmacSignature(raw, secret);

      const res = await requestJson(server, 'POST', '/webhooks/payments', event, {
        'x-signature-256': sig,
      });

      expect(res.status).toBe(422);
    } finally {
      server.close();
    }
  });
});