/**
 * The one rule every report of sales follows for a cancelled sale (E1-68, ADR 0098).
 *
 * Cancelling a charged sale is recorded as a return of all of it (ADR 0061): the sale stays `completed` and is never
 * erased, and its money and products come back through `sale_return`. So a report that adds up the completed sales and
 * subtracts the returns gets the right net, but still counts the cancelled sale as a ticket, in the gross sales, in the
 * best sellers and in each way of payment.
 *
 * The rule: a sale whose returns made before the end of the period give back all of it is a cancelled sale of that
 * period. It counts on neither side, neither as a sale nor as a return; it is counted apart as a cancellation. A sale
 * cancelled after the period ended stays in that period as it was when the period closed (and its cash cut counted it),
 * and its refund counts as a return in the period it was made, the same as any other return.
 */

/**
 * SQL that is true when a sale was given back whole before a moment. It takes one parameter: that moment, in ISO 8601 UTC.
 *
 * @param sale the alias of the `sale` table in the query
 * @returns a boolean SQL expression
 */
export function cancelledSaleSql(sale: string): string {
  return `((SELECT coalesce(sum(cancel_r.total_cents), 0) FROM sale_return cancel_r WHERE cancel_r.sale_id = ${sale}.id AND cancel_r.occurred_at < ?) >= ${sale}.total_cents)`;
}

/**
 * SQL that is true when a return belongs to a sale that was cancelled in the same window: the sale falls inside it and was
 * given back whole before its end. Its parameters, in order: those of `saleWindow`, then the end of the window.
 *
 * @param saleReturn the alias of the `sale_return` table in the query
 * @param saleWindow a condition on the alias `s` that says the sale falls inside the window, with its own parameters
 * @returns a boolean SQL expression
 */
export function returnOfCancelledSaleSql(saleReturn: string, saleWindow: string): string {
  return `EXISTS (SELECT 1 FROM sale s WHERE s.id = ${saleReturn}.sale_id AND ${saleWindow} AND ${cancelledSaleSql('s')})`;
}

/** The moment that counts for a sale: the business day it was captured for (E1-60), or else when it was charged. */
export const SALE_MOMENT = 'coalesce(s.business_at, s.resolved_at)';

/** The condition that puts a sale of alias `s` inside a stretch of time. Parameters: from, then to, in ISO 8601 UTC. */
export const SALE_IN_RANGE = `${SALE_MOMENT} >= ? AND ${SALE_MOMENT} < ?`;
