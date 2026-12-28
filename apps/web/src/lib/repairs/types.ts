import type { RepairStatusCode } from '@/lib/repair-status/repair-status';

/** One repair order in the list (`GET /repairs`, ADR 0167). */
export interface RepairOrderSummary {
  id: string;
  folio: string;
  customerName: string;
  device: string;
  status: RepairStatusCode;
  statusAt: string;
  receivedAt: string;
  customerErased: boolean;
}

/** One page of the search. */
export interface RepairOrderPage {
  items: RepairOrderSummary[];
  page: number;
  size: number;
  total: number;
}

/** A whole repair order (`GET /repairs/{id}`). The phone is `null` once the customer was erased. */
export interface RepairOrderDetail {
  id: string;
  folio: string;
  customerName: string;
  customerPhone: string | null;
  device: string;
  serialNumber: string | null;
  accessories: string | null;
  reportedFault: string;
  condition: string | null;
  estimateCents: number | null;
  depositCents: number;
  status: RepairStatusCode;
  statusAt: string;
  receivedAt: string;
  customerErased: boolean;
}

/** One intake photo with its signed address (`GET /repairs/{id}/photos`, ADR 0164). */
export interface RepairPhoto {
  id: string;
  contentType: string;
  sizeBytes: number;
  takenAt: string;
  url: string;
  urlExpiresAt: string;
}

/** The photos of an order; `erasedAt` is set once the customer asked to erase their data. */
export interface RepairPhotoListing {
  photos: RepairPhoto[];
  erasedAt: string | null;
}

/** What the gallery receives from the server: the photos, or why there are none to show. */
export type PhotoLoad =
  | { kind: 'ok'; listing: RepairPhotoListing }
  | { kind: 'forbidden' }
  | { kind: 'error'; message: string };
