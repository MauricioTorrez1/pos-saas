import type { TaxRate, Unit } from '@pos-saas/money';

import type { CatalogItem } from './supplier-catalog';

/** The most products the review lists at once. A store links them in batches and the rest show up after. */
export const MAX_LINK_CANDIDATES = 500;
/** The most links one «Vincular todos» may carry. */
export const MAX_LINK_DECISIONS = MAX_LINK_CANDIDATES;

/**
 * A product for sale with a code that a supplier's list has, and that is not linked to that item yet (E1-79, ADR 0113).
 * The owner sees its cost today against the cost of each item before linking it.
 */
export interface LinkCandidate {
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly taxRate: TaxRate;
  /** What the product costs the store today before VAT: the cost the owner typed, else the last one received. */
  readonly currentCostE6: number | null;
  /** The codes of the product that a list has. */
  readonly matchedCodes: readonly string[];
  /** The suppliers the product already has, by name: its cost comes from one of them, so the list cost is not taken by default. */
  readonly linkedSuppliers: readonly string[];
  /** The free items with one of its codes, by supplier; at least one. */
  readonly items: readonly CatalogItem[];
}

/** One link the owner approved: the product, the item chosen, and whether its cost replaces the product's. */
export interface LinkDecision {
  readonly productId: string;
  readonly itemId: string;
  readonly takeCost: boolean;
}

export interface ApplyLinksRequest {
  readonly decisions: readonly LinkDecision[];
}

/** What «Vincular» did. A link whose item or product changed since the screen read them is left out and counted. */
export interface ApplyLinksResult {
  readonly status: 'applied';
  readonly linkedCount: number;
  readonly costChangedCount: number;
  readonly goneCount: number;
}

/** The items of a product the owner said «No vincular» to; they are not offered with this product again. */
export interface DismissLinkRequest {
  readonly productId: string;
  readonly itemIds: readonly string[];
}

/** Whether to offer the review after an upgrade: how many products wait, and zero once it was offered. */
export interface LinkReviewNotice {
  readonly candidateCount: number;
}

/** The review of the products that already exist against the price lists (E1-79). Every channel is for the owner. */
export interface CatalogLinkReviewApi {
  listLinkCandidates(): Promise<LinkCandidate[]>;
  applyLinks(request: ApplyLinksRequest): Promise<ApplyLinksResult>;
  dismissLinkCandidates(request: DismissLinkRequest): Promise<void>;
  linkReviewNotice(): Promise<LinkReviewNotice>;
  /** Remembers that the notice was shown, so it is offered once. */
  markLinkReviewOffered(): Promise<void>;
}

export const LINK_REVIEW_CHANNELS = {
  listLinkCandidates: 'catalog-link-review:list',
  applyLinks: 'catalog-link-review:apply',
  dismissLinkCandidates: 'catalog-link-review:dismiss',
  linkReviewNotice: 'catalog-link-review:notice',
  markLinkReviewOffered: 'catalog-link-review:offered',
} as const;

/**
 * Whether the cost of the list replaces the product's unless the owner says otherwise: not when the product already has a
 * supplier, whose cost it carries (ADR 0113).
 *
 * @param candidate the product of the review
 * @returns true when the box «Usar el costo de la lista» starts checked
 */
export function takesListCostByDefault(candidate: LinkCandidate): boolean {
  return candidate.linkedSuppliers.length === 0;
}

/**
 * The item a candidate links to without asking which: its only one. With several lists the owner chooses.
 *
 * @param candidate the product of the review
 * @returns the item, or null when the owner has to choose
 */
export function onlyItemOf(candidate: LinkCandidate): CatalogItem | null {
  return candidate.items.length === 1 ? (candidate.items[0] ?? null) : null;
}
