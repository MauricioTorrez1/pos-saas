/**
 * The one rule every report of sales follows for a cancelled sale (E1-68, ADR 0100).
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
  return `((SELECT coalesce(sum(cancel_r.total_cents), 0) FROM sale_return cancel_r WHERE cancel_r.sale_id = ${sale}.id AND ${returnMomentSql('cancel_r')} < ?) >= ${sale}.total_cents)`;
}

/**
 * The moment a return counts on (E1-74, ADR 0107). A return made in a live drawer counts when it was made. A return made
 * while capturing a past day (E1-60) belongs to that day, like the sales of the capture: its time of day moved to the
 * business day of its cash session. Without this, a sale rung up and cancelled in yesterday's capture stayed in yesterday
 * and its refund landed today, so today showed a negative net.
 *
 * Mexico City has kept UTC−6 all year since 2022 and a capture only reaches a few days back, so moving the local time with
 * a fixed six hours is exact for every business day the register can capture.
 *
 * @param saleReturn the alias of the `sale_return` table in the query
 * @returns an SQL expression giving an ISO 8601 UTC moment
 */
export function returnMomentSql(saleReturn: string): string {
  return `coalesce((SELECT strftime('%Y-%m-%dT%H:%M:%fZ', rc.business_day || 'T' || strftime('%H:%M:%f', ${saleReturn}.occurred_at, '-6 hours'), '+6 hours')
                    FROM cash_session rc WHERE rc.id = ${saleReturn}.cash_session_id AND rc.business_day IS NOT NULL), ${saleReturn}.occurred_at)`;
}

/** The condition that puts a return of alias `r` inside a stretch of time. Parameters: from, then to, in ISO 8601 UTC. */
export const RETURN_IN_RANGE = `${returnMomentSql('r')} >= ? AND ${returnMomentSql('r')} < ?`;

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

/**
 * The moment a sale counts on, for a sale of any alias: the day of its latest move (E1-74, ADR 0107), or else the business
 * day it was captured for (E1-60), or else when it was charged. The sale row is never edited; a move is its own record.
 *
 * The `IN` list is not correlated, so SQLite builds it once per query and a sale that never moved costs one probe of it;
 * a lookup per sale made a year of «Resumen» a third slower.
 *
 * @param sale the alias of the `sale` table in the query
 * @returns an SQL expression giving an ISO 8601 UTC moment
 */
export function saleMomentSql(sale: string): string {
  return `CASE WHEN ${sale}.id IN (SELECT sale_id FROM sale_day_current) THEN (SELECT dc.business_at FROM sale_day_current dc WHERE dc.sale_id = ${sale}.id) ELSE coalesce(${sale}.business_at, ${sale}.resolved_at) END`;
}

/** The moment that counts for a sale of alias `s`. */
export const SALE_MOMENT = saleMomentSql('s');

/** The condition that puts a sale of alias `s` inside a stretch of time. Parameters: from, then to, in ISO 8601 UTC. */
export const SALE_IN_RANGE = `${SALE_MOMENT} >= ? AND ${SALE_MOMENT} < ?`;
