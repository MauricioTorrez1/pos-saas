/** What a customer owes by age, in cents (F2-10, ADR 0097). */
export interface Buckets {
  upTo30Cents: number;
  upTo60Cents: number;
  upTo90Cents: number;
  over90Cents: number;
}

/** One customer who owes something, as `GET /receivables/aging` answers it. */
export interface AgingRow {
  customerId: string;
  name: string;
  phone: string | null;
  creditLimitCents: number;
  buckets: Buckets;
  overLimit: boolean;
}

/** The aging of every balance on a day. */
export interface Aging {
  asOf: string;
  rows: AgingRow[];
  totals: Buckets;
}

/** One movement of a statement, with what the customer owed after it. */
export interface StatementLine {
  id: string;
  kind: 'charge' | 'payment' | 'refund';
  occurredAt: string;
  saleFolio: number | null;
  method: string | null;
  reference: string | null;
  amountCents: number;
  balanceCents: number;
}

/** The statement of one customer for a period, as `GET /customers/{id}/statement` answers it. */
export interface Statement {
  customerId: string;
  name: string;
  phone: string | null;
  creditLimitCents: number;
  from: string;
  to: string;
  openingBalanceCents: number;
  lines: StatementLine[];
  closingBalanceCents: number;
  buckets: Buckets;
}
