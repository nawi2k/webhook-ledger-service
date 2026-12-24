export type TransferStatus = 'PENDING' | 'PROCESSING' | 'SETTLED' | 'FAILED';

export interface LedgerEntry {
  id: string;
  transferId: string;
  accountId: string;
  side: 'DEBIT' | 'CREDIT';
  amount: number;
  currency: string;
  createdAt: string;
}

export interface TransferRecord {
  id: string;
  idempotencyKey: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  currency: string;
  status: TransferStatus;
  attempts: number;
  lastError?: string;
}

const ALLOWED_TRANSITIONS: Record<TransferStatus, TransferStatus[]> = {
  PENDING: ['PROCESSING', 'FAILED'],
  PROCESSING: ['SETTLED', 'FAILED'],
  SETTLED: [],
  FAILED: ['PENDING'],
};

export class LedgerEngine {
  private readonly balances = new Map<string, number>();
  private readonly transfersById = new Map<string, TransferRecord>();
  private readonly transfersByIdempotency = new Map<string, TransferRecord>();
  private readonly entries: LedgerEntry[] = [];
  private seq = 0;

  setInitialBalance(accountId: string, balance: number): void {
    this.balances.set(accountId, balance);
  }

  getBalance(accountId: string): number {
    return this.balances.get(accountId) ?? 0;
  }

  getEntries(): LedgerEntry[] {
    return [...this.entries];
  }

  getTransfer(transferId: string): TransferRecord | undefined {
    return this.transfersById.get(transferId);
  }

  createTransfer(params: {
    id: string;
    idempotencyKey: string;
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    currency?: string;
  }): { record: TransferRecord; created: boolean } {
    const existing = this.transfersByIdempotency.get(params.idempotencyKey);
    if (existing) {
      return { record: existing, created: false };
    }

    const record: TransferRecord = {
      id: params.id,
      idempotencyKey: params.idempotencyKey,
      fromAccountId: params.fromAccountId,
      toAccountId: params.toAccountId,
      amount: params.amount,
      currency: params.currency ?? 'ARS',
      status: 'PENDING',
      attempts: 0,
    };

    this.transfersById.set(record.id, record);
    this.transfersByIdempotency.set(record.idempotencyKey, record);
    return { record, created: true };
  }

  transitionStatus(
    transferId: string,
    nextStatus: TransferStatus,
    errorMsg?: string
  ): TransferRecord {
    const record = this.transfersById.get(transferId);
    if (!record) {
      throw new Error(`Transferencia no encontrada: ${transferId}`);
    }

    const allowed = ALLOWED_TRANSITIONS[record.status];
    if (!allowed.includes(nextStatus)) {
      throw new Error(`Transición inválida de ${record.status} a ${nextStatus}`);
    }

    record.status = nextStatus;
    if (errorMsg) {
      record.lastError = errorMsg;
    } else if (nextStatus === 'SETTLED') {
      record.lastError = undefined;
    }

    return record;
  }

  settleTransfer(transferId: string): TransferRecord {
    const record = this.transfersById.get(transferId);
    if (!record) {
      throw new Error(`Transferencia no encontrada: ${transferId}`);
    }
    if (record.status === 'SETTLED') {
      return record;
    }
    if (record.status !== 'PROCESSING') {
      throw new Error(
        `Solo se puede liquidar una transferencia en PROCESSING (actual: ${record.status})`
      );
    }

    const senderBalance = this.getBalance(record.fromAccountId);
    if (senderBalance < record.amount) {
      record.status = 'FAILED';
      record.lastError = 'Saldo insuficiente';
      throw new Error('Saldo insuficiente para liquidar la transferencia');
    }

    const receiverBalance = this.getBalance(record.toAccountId);
    this.balances.set(record.fromAccountId, senderBalance - record.amount);
    this.balances.set(record.toAccountId, receiverBalance + record.amount);

    const now = new Date().toISOString();
    this.entries.push(
      {
        id: `entry-${++this.seq}`,
        transferId: record.id,
        accountId: record.fromAccountId,
        side: 'DEBIT',
        amount: record.amount,
        currency: record.currency,
        createdAt: now,
      },
      {
        id: `entry-${++this.seq}`,
        transferId: record.id,
        accountId: record.toAccountId,
        side: 'CREDIT',
        amount: record.amount,
        currency: record.currency,
        createdAt: now,
      }
    );

    record.status = 'SETTLED';
    record.lastError = undefined;
    return record;
  }
}