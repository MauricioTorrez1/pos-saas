import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';

/** A register of a branch, as `GET /branches` lists it. */
export interface RegisterOfBranch {
  id: string;
  code: string;
  name: string;
  /** Whether it already holds a device credential. */
  enrolled: boolean;
  /** Whether the owner took it out of service. */
  revoked: boolean;
}

/** A branch of the business with its registers (F4-05, ADR 0151). */
export interface Branch {
  id: string;
  code: string;
  name: string;
  /** Where every record without a register counts. */
  main: boolean;
  registers: RegisterOfBranch[];
}

/** The stock of one product in each branch, as `GET /branches/stock` returns it. */
export interface ProductStock {
  productId: string;
  name: string | null;
  unit: string | null;
  /** In thousandths, by branch id. A branch without movements of the product is absent. */
  byBranchMilli: Record<string, number>;
  inTransitMilli: number;
  totalMilli: number;
}

/** The figures of one branch, or of the whole business, over a range of business days. */
export interface BranchFigures {
  branchId: string | null;
  salesCount: number;
  salesCents: number;
  returnsCents: number;
  cutsCount: number;
  /** Counted minus expected over every cut: negative is missing money. */
  cutDifferenceCents: number;
}

/** `GET /branches/summary`. */
export interface BranchSummary {
  from: string;
  to: string;
  branches: BranchFigures[];
  total: BranchFigures;
}

/** A lot that left with a line of a transfer. */
export interface TransferLot {
  lotId: string;
  code: string;
  expiresOn: string | null;
  quantityMilli: number;
}

/** One line of a transfer. */
export interface TransferLine {
  lineId: string;
  productId: string;
  productName: string | null;
  unit: string | null;
  quantityMilli: number;
  /** What arrived, or null while it is on its way. */
  receivedMilli: number | null;
  lots: TransferLot[];
  serials: string[];
}

/** The states of a transfer, computed by the core. */
export type TransferStatus = 'sent' | 'received' | 'received_with_differences';

/** A transfer between two branches (F4-06). */
export interface Transfer {
  id: string;
  sourceBranchId: string;
  destinationBranchId: string;
  sentBy: string;
  sentAt: string;
  note: string | null;
  status: TransferStatus;
  receivedBy: string | null;
  receivedAt: string | null;
  receivedNote: string | null;
  lines: TransferLine[];
}

/** A one-time key that enrolls a new register in a branch; the core shows it only once. */
export interface IssuedRegisterCode {
  id: string;
  code: string;
  expiresAt: string;
}

/** A client of the branch and transfer endpoints bound to one request's token. Server-side only. */
export interface BranchesApi {
  list(): Promise<CoreResult<Branch[]>>;
  create(code: string, name: string): Promise<CoreResult<Branch>>;
  rename(id: string, name: string): Promise<CoreResult<Branch>>;
  stock(query: string | null): Promise<CoreResult<ProductStock[]>>;
  summary(from: string, to: string): Promise<CoreResult<BranchSummary>>;
  transfers(status: TransferStatus | null, branchId: string | null): Promise<CoreResult<Transfer[]>>;
  transfer(id: string): Promise<CoreResult<Transfer>>;
  issueRegisterCode(branchId: string, registerCode: string, registerName: string): Promise<CoreResult<IssuedRegisterCode>>;
}

/**
 * Creates a client of `/branches` and `/transfers`. The owner and the manager read them (`report.view`); only the owner
 * creates or renames a branch (`branch.manage`), and the core answers 403 to anyone else whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createBranchesApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): BranchesApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    list() {
      return call<Branch[]>('/branches');
    },
    create(code, name) {
      return call<Branch>('/branches', { method: 'POST', body: JSON.stringify({ code, name }) });
    },
    rename(id, name) {
      return call<Branch>(`/branches/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name }) });
    },
    stock(query) {
      return call<ProductStock[]>(query ? `/branches/stock?${new URLSearchParams({ query })}` : '/branches/stock');
    },
    summary(from, to) {
      return call<BranchSummary>(`/branches/summary?${new URLSearchParams({ from, to })}`);
    },
    transfers(status, branchId) {
      const params = new URLSearchParams();
      if (status) {
        params.set('status', status);
      }
      if (branchId) {
        params.set('branchId', branchId);
      }
      const query = params.toString();
      return call<Transfer[]>(query ? `/transfers?${query}` : '/transfers');
    },
    transfer(id) {
      return call<Transfer>(`/transfers/${encodeURIComponent(id)}`);
    },
    issueRegisterCode(branchId, registerCode, registerName) {
      return call<IssuedRegisterCode>('/registers/enrollment-codes', {
        method: 'POST',
        body: JSON.stringify({ branchId, registerCode, registerName }),
      });
    },
  };
}
