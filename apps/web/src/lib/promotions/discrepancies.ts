import { formatCents } from '@pos-saas/money';
import type { Discrepancy, DiscrepancyFilter, RuleAmount } from './promotions-api';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATES = ['pending', 'reviewed', 'all'] as const;

/** The review states the screen filters by, with their Spanish label. */
export const STATE_LABELS: Record<NonNullable<DiscrepancyFilter['state']>, string> = {
  pending: 'Por revisar',
  reviewed: 'Revisadas',
  all: 'Todas',
};

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

/**
 * Reads the filters of «Ventas con descuento distinto» from the address. Anything malformed is dropped, so a typed
 * address never turns into an error of the core.
 *
 * @param params - The search parameters of the page.
 * @returns The filter to send to the core; pending sales when no state is given.
 */
export function parseDiscrepancyFilter(params: RawParams): Required<Pick<DiscrepancyFilter, 'state'>> & DiscrepancyFilter {
  const from = first(params.from);
  const to = first(params.to);
  const registerId = first(params.register).toLowerCase();
  const state = first(params.state);
  const filter: Required<Pick<DiscrepancyFilter, 'state'>> & DiscrepancyFilter = {
    state: (STATES as readonly string[]).includes(state) ? (state as DiscrepancyFilter['state'] & string) : 'pending',
  };
  if (DAY.test(from)) {
    filter.from = from;
  }
  if (DAY.test(to)) {
    filter.to = to;
  }
  if (filter.from && filter.to && filter.from > filter.to) {
    [filter.from, filter.to] = [filter.to, filter.from];
  }
  if (UUID.test(registerId)) {
    filter.registerId = registerId;
  }
  return filter;
}

/**
 * The registers that charged some flagged sale, for the register filter. The core has no list of registers for the
 * panel, and a register without flagged sales would only filter down to nothing.
 *
 * @param sales - Flagged sales of every state.
 * @returns One option per register, by name.
 */
export function registerOptions(sales: readonly Discrepancy[]): { id: string; name: string }[] {
  const byId = new Map<string, string>();
  for (const sale of sales) {
    byId.set(sale.registerId, sale.registerName ?? `Caja ${sale.registerId.slice(-4)}`);
  }
  return [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

/**
 * Names a rule behind an amount, with its revision: the owner may have changed the rule since.
 *
 * @param rule - The rule and its amount.
 * @returns For example «3x2 en brochas · versión 2».
 */
export function describeRule(rule: RuleAmount): string {
  const name = rule.ruleName ?? 'Promoción que ya no existe';
  return rule.ruleRevision === null ? name : `${name} · versión ${rule.ruleRevision}`;
}

/**
 * What the register gave beyond the rules (positive) or short of them (negative), signed, in pesos.
 *
 * @param appliedCents - What the register took off.
 * @param expectedCents - What the rules take off.
 * @returns For example «+$10.00» when the customer got $10.00 more than the rules give.
 */
export function formatDifference(appliedCents: number, expectedCents: number): string {
  const difference = appliedCents - expectedCents;
  if (difference === 0) {
    return formatCents(0);
  }
  return `${difference > 0 ? '+' : '−'}${formatCents(Math.abs(difference))}`;
}

/**
 * The date and time of a sale as the store reads it, in Mexico City.
 *
 * @param iso - An ISO 8601 moment.
 */
export function formatMoment(iso: string): string {
  return new Intl.DateTimeFormat('es-MX', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Mexico_City',
  }).format(new Date(iso));
}
