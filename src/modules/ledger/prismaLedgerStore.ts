import { PrismaClient, Prisma } from '@prisma/client';

export class PrismaLedgerStore {
  constructor(private readonly prisma: PrismaClient) {}

  async ensureAccount(accountId: string, currency = 'ARS') {
    return this.prisma.account.upsert({
      where: { id: accountId },
      update: {},
      create: { id: accountId, currency, balance: new Prisma.Decimal(0) },
    });
  }

  async settleTransferAtomic(params: {
    transferId: string;
    idempotencyKey: string;
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    currency: string;
  }) {
    const decAmount = new Prisma.Decimal(params.amount.toFixed(2));

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.transfer.findUnique({
        where: { idempotencyKey: params.idempotencyKey },
      });
      if (existing) {
        return { transfer: existing, deduplicated: true };
      }

      const sender = await tx.account.findUnique({ where: { id: params.fromAccountId } });
      if (!sender || sender.balance.lt(decAmount)) {
        throw new Error('Saldo insuficiente para liquidar la transferencia');
      }

      await tx.account.upsert({
        where: { id: params.toAccountId },
        update: {},
        create: { id: params.toAccountId, currency: params.currency, balance: new Prisma.Decimal(0) },
      });

      await tx.account.update({
        where: { id: params.fromAccountId },
        data: { balance: { decrement: decAmount } },
      });

      await tx.account.update({
        where: { id: params.toAccountId },
        data: { balance: { increment: decAmount } },
      });

      const transfer = await tx.transfer.create({
        data: {
          id: params.transferId,
          idempotencyKey: params.idempotencyKey,
          fromAccountId: params.fromAccountId,
          toAccountId: params.toAccountId,
          amount: decAmount,
          currency: params.currency,
          status: 'SETTLED',
          attempts: 1,
        },
      });

      await tx.ledgerEntry.createMany({
        data: [
          {
            transferId: transfer.id,
            accountId: params.fromAccountId,
            side: 'DEBIT',
            amount: decAmount,
            currency: params.currency,
          },
          {
            transferId: transfer.id,
            accountId: params.toAccountId,
            side: 'CREDIT',
            amount: decAmount,
            currency: params.currency,
          },
        ],
      });

      return { transfer, deduplicated: false };
    });
  }
}