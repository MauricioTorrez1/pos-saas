import {
  LINK_REVIEW_CHANNELS,
  MAX_LINK_DECISIONS,
  type ApplyLinksRequest,
  type ApplyLinksResult,
  type DismissLinkRequest,
  type LinkCandidate,
  type LinkReviewNotice,
} from '../../shared/catalog-link-review';
import { MAX_CODE_MATCHES } from '../../shared/supplier-catalog';
import type { CatalogLinkReviewService } from './catalog-link-review-service';
import { parseUuid } from './purchasing-request';
import type { AnswerSignedInWithUser } from './supplier-catalog-ipc';

function asRecord(value: unknown, description: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected ${description}`);
  }
  return value as Record<string, unknown>;
}

function asList(value: unknown, description: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    throw new TypeError(`Expected from 1 to ${max} ${description}`);
  }
  return value;
}

/**
 * Checks the links the owner approved, as they came over the bridge.
 *
 * @param value what the screen sent
 * @returns the request, with only the fields it knows
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseApplyLinksRequest(value: unknown): ApplyLinksRequest {
  const request = asRecord(value, 'the links to write');
  return {
    decisions: asList(request.decisions, 'links', MAX_LINK_DECISIONS).map((entry) => {
      const decision = asRecord(entry, 'a link');
      if (typeof decision.takeCost !== 'boolean') {
        throw new TypeError('Expected whether the cost of the list is taken');
      }
      return { productId: parseUuid(decision.productId, 'a product'), itemId: parseUuid(decision.itemId, 'an item of a price list'), takeCost: decision.takeCost };
    }),
  };
}

/**
 * Checks the items the owner does not want linked to a product.
 *
 * @param value what the screen sent
 * @returns the request, with only the fields it knows
 * @throws TypeError if something is missing or has the wrong type
 */
export function parseDismissLinkRequest(value: unknown): DismissLinkRequest {
  const request = asRecord(value, 'the items not to link');
  return {
    productId: parseUuid(request.productId, 'a product'),
    itemIds: asList(request.itemIds, 'items', MAX_CODE_MATCHES).map((itemId) => parseUuid(itemId, 'an item of a price list')),
  };
}

/**
 * Registers the channels of the review of the products that already exist against the price lists (E1-79). Every one is
 * for the owner, because the lists carry the costs of the business (ADR 0068).
 *
 * @param answerSignedIn registers a channel that needs a person signed in
 * @param refuse builds the error for a person who may not do something
 * @param review the review
 */
export function registerLinkReviewHandlers(answerSignedIn: AnswerSignedInWithUser, refuse: (message: string) => Error, review: CatalogLinkReviewService): void {
  const answerOwner = <Result>(channel: string, respond: (argument: unknown, userId: string) => Result): void =>
    answerSignedIn(channel, (argument, user) => {
      if (user.role !== 'owner') {
        throw refuse('Only the owner links the products to the price lists');
      }
      return respond(argument, user.id);
    });
  answerOwner(LINK_REVIEW_CHANNELS.listLinkCandidates, (): LinkCandidate[] => review.candidates());
  answerOwner(LINK_REVIEW_CHANNELS.applyLinks, (value): ApplyLinksResult => review.apply(parseApplyLinksRequest(value).decisions));
  answerOwner(LINK_REVIEW_CHANNELS.dismissLinkCandidates, (value, userId): void => review.dismiss(parseDismissLinkRequest(value), userId));
  answerOwner(LINK_REVIEW_CHANNELS.linkReviewNotice, (): LinkReviewNotice => review.notice());
  answerOwner(LINK_REVIEW_CHANNELS.markLinkReviewOffered, (): void => review.markOffered());
}
