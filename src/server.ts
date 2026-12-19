import express, { Request, Response } from 'express';
import { env } from './config/env';
import { LedgerEngine } from './modules/ledger/ledgerEngine';
import { RetryQueue } from './modules/queue/retryQueue';
import {
  isTimestampFresh,
  verifyHmacSignature,
  webhookEventSchema,
} from './modules/webhooks/hmacVerifier';

declare global {
  namespace Express {
    interface Request {
      rawBody?: string;
    }
  }
}

export function createApp(options?: {
  ledger?: LedgerEngine;
  queue?: RetryQueue<string>;
  webhookSecret?: string;
}) {
  const app = express();
  const ledger = options?.ledger ?? new LedgerEngine();
  const queue =
    options?.queue ??
    new RetryQueue<string>({
      maxRetries: env.MAX_RETRIES,
      baseDelayMs: env.BASE_RETRY_DELAY_MS,
    });
  const secret = options?.webhookSecret ?? env.WEBHOOK_SECRET;

  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as Request).rawBody = buf.toString('utf8');
      },
    })
  );

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'webhook-ledger-service' });
  });

  app.post('/accounts/:id/balance', (req: Request, res: Response) => {
    const balance = Number(req.body?.balance);
    if (!Number.isFinite(balance) || balance < 0) {
      res.status(400).json({ error: 'Balance inválido' });
      return;
    }
    ledger.setInitialBalance(req.params.id, balance);
    res.status(201).json({ accountId: req.params.id, balance });
  });

  app.get('/accounts/:id', (req: Request, res: Response) => {
    res.json({ accountId: req.params.id, balance: ledger.getBalance(req.params.id) });
  });

  app.post('/webhooks/payments', async (req: Request, res: Response) => {
    const signature = req.header('x-signature-256');
    const rawBody = req.rawBody ?? JSON.stringify(req.body);

    if (!verifyHmacSignature(rawBody, signature, secret)) {
      res.status(401).json({ error: 'Firma HMAC inválida' });
      return;
    }

    const parsed = webhookEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Payload inválido', details: parsed.error.flatten() });
      return;
    }

    const event = parsed.data;
    if (!isTimestampFresh(event.timestamp)) {
      res.status(408).json({ error: 'Timestamp de webhook expirado' });
      return;
    }

    const { record, created } = ledger.createTransfer({
      id: event.data.transferId,
      idempotencyKey: event.eventId,
      fromAccountId: event.data.fromAccountId,
      toAccountId: event.data.toAccountId,
      amount: event.data.amount,
      currency: event.data.currency,
    });

    if (!created && record.status === 'SETTLED') {
      res.status(200).json({ deduplicated: true, transfer: record });
      return;
    }

    const job = await queue.enqueueAndProcess(event.eventId, record.id, async (transferId) => {
      if (event.type === 'PAYMENT_FAILED') {
        ledger.transitionStatus(transferId, 'FAILED', 'Pago rechazado por el proveedor');
        return;
      }

      if (ledger.getTransfer(transferId)?.status === 'FAILED') {
        ledger.transitionStatus(transferId, 'PENDING');
      }
      ledger.transitionStatus(transferId, 'PROCESSING');
      ledger.settleTransfer(transferId);
    });

    const updated = ledger.getTransfer(record.id);
    if (job.status === 'DEAD_LETTER') {
      res.status(422).json({ deduplicated: !created, job, transfer: updated });
      return;
    }

    res.status(200).json({ deduplicated: !created, job, transfer: updated });
  });

  app.get('/transfers/:id', (req: Request, res: Response) => {
    const transfer = ledger.getTransfer(req.params.id);
    if (!transfer) {
      res.status(404).json({ error: 'Transferencia no encontrada' });
      return;
    }
    res.json(transfer);
  });

  app.get('/ledger/entries', (_req: Request, res: Response) => {
    res.json({ entries: ledger.getEntries() });
  });

  app.get('/queue', (_req: Request, res: Response) => {
    res.json({ jobs: queue.listJobs() });
  });

  return app;
}

const app = createApp();

if (require.main === module) {
  app.listen(env.PORT, () => {
    console.log(`webhook-ledger-service escuchando en http://localhost:${env.PORT}`);
  });
}

export { app };