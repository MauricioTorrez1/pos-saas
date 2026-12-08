/** The fiscal data of a customer, as the core keeps it (F2-04). */
export interface CustomerFiscal {
  rfc: string;
  legalName: string;
  taxRegime: string;
  postalCode: string;
  cfdiUse: string;
}

/** A whole customer, as `GET /customers/{id}` answers it. */
export interface Customer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  fiscal: CustomerFiscal | null;
  notes: string | null;
  active: boolean;
  erased: boolean;
  privacyNoticeVersion: number;
  privacyAcceptedAt: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** What the customer may owe on credit, in cents; 0 means no credit (F2-09, ADR 0096). */
  creditLimitCents: number;
}

/** A customer as a search lists it: no e-mail nor fiscal data. */
export interface CustomerSummary {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
  erased: boolean;
  hasFiscal: boolean;
}

/** One page of a search. */
export interface CustomerPage {
  items: CustomerSummary[];
  page: number;
  size: number;
  total: number;
}

/** One entry of the history of a customer (F2-05). */
export interface CustomerHistoryEntry {
  kind: 'SALE' | 'RETURN' | 'INVOICE';
  id: string;
  saleId: string;
  folio: number;
  at: string;
  totalCents: number | null;
  status: string | null;
}

/** One page of the history, with the totals of the customer. */
export interface CustomerHistoryPage {
  items: CustomerHistoryEntry[];
  page: number;
  size: number;
  total: number;
  purchasedCents: number;
  returnedCents: number;
}

/** What the form sends to create or change a customer. */
export interface CustomerRequest {
  name: string;
  phone: string | null;
  email: string | null;
  fiscal: CustomerFiscal | null;
  notes: string | null;
  active?: boolean;
  privacyAccepted?: boolean;
  expectedRevision?: number;
}

/** What a customer form shows after a submit. */
export interface CustomerFormState {
  /** Messages by field, such as `fiscal.rfc`. */
  errors: Record<string, string>;
  message: string | null;
}

/** State of a form never submitted. */
export const EMPTY_CUSTOMER_FORM: CustomerFormState = { errors: {}, message: null };
