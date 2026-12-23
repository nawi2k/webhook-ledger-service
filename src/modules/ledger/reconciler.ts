import { LedgerEntry } from './ledgerEngine';

export interface ReconciliationReport {
  balanced: boolean;
  totalDebits: number;
  totalCredits: number;
  difference: number;
  entryCount: number;
  byAccount: Record<string, { debits: number; credits: number; net: number }>;
}

export function reconcileLedgerEntries(entries: LedgerEntry[]): ReconciliationReport {
  let totalDebits = 0;
  let totalCredits = 0;
  const byAccount: Record<string, { debits: number; credits: number; net: number }> = {};

  for (const entry of entries) {
    if (!byAccount[entry.accountId]) {
      byAccount[entry.accountId] = { debits: 0, credits: 0, net: 0 };
    }

    if (entry.side === 'DEBIT') {
      totalDebits += entry.amount;
      byAccount[entry.accountId].debits += entry.amount;
      byAccount[entry.accountId].net -= entry.amount;
    } else {
      totalCredits += entry.amount;
      byAccount[entry.accountId].credits += entry.amount;
      byAccount[entry.accountId].net += entry.amount;
    }
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const debits = round2(totalDebits);
  const credits = round2(totalCredits);
  const difference = round2(debits - credits);

  for (const acc of Object.keys(byAccount)) {
    byAccount[acc].debits = round2(byAccount[acc].debits);
    byAccount[acc].credits = round2(byAccount[acc].credits);
    byAccount[acc].net = round2(byAccount[acc].net);
  }

  return {
    balanced: difference === 0,
    totalDebits: debits,
    totalCredits: credits,
    difference,
    entryCount: entries.length,
    byAccount,
  };
}