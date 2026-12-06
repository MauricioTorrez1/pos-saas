import type { ComparisonGroup } from './supplier-catalog';

/** A list older than this many days is flagged as stale in the comparator (E1-65, ADR 0087). */
export const STALE_LIST_DAYS = 90;

const MILLISECONDS_PER_DAY = 86_400_000;

/** How the comparator orders its groups. */
export type ComparisonSort = 'savings' | 'name';

/** What the owner narrows the comparator to. */
export interface ComparisonFilter {
  readonly sort: ComparisonSort;
  /** Only the groups where this supplier has an offer; null for every supplier. */
  readonly supplierId: string | null;
  /** Only the groups where the cheapest offer costs less than what the product costs today. */
  readonly onlyWorthChanging: boolean;
}

/** The supplier that is cheapest in more groups than any other. */
export interface BestSupplier {
  readonly supplierId: string;
  readonly supplierName: string;
  /** In how many groups it is the cheapest. */
  readonly cheapestCount: number;
}

/** The figures at the top of the comparator. */
export interface ComparisonSummary {
  /** The groups tied to a product or to a group of equivalent products. */
  readonly productCount: number;
  /** How many of them have a cost today to compare against. */
  readonly withCurrentCostCount: number;
  /** How many of them cost less today with another supplier. */
  readonly worthChangingCount: number;
  /** What buying one unit of each of those from the cheapest saves against today's cost, with VAT, in millionths of a peso. */
  readonly savingsWithVatE6: number;
  readonly bestSupplier: BestSupplier | null;
}

/** A supplier that appears in the comparison, for the filter. */
export interface ComparedSupplier {
  readonly supplierId: string;
  readonly supplierName: string;
}

function isUnlinked(group: ComparisonGroup): boolean {
  return group.productId === null && group.equivalenceGroupId === null;
}

/**
 * Says how much one unit saves buying from the cheapest supplier instead of at today's cost, with VAT.
 *
 * @param group a comparison group
 * @returns the savings in millionths of a peso, zero when the cheapest is not cheaper, or null without a cost today
 */
export function savingsPerUnitE6(group: ComparisonGroup): number | null {
  const cheapest = group.options[0];
  if (group.currentCostWithVatE6 === null || cheapest === undefined) {
    return null;
  }
  return Math.max(0, group.currentCostWithVatE6 - cheapest.item.baseUnitCostWithVatE6);
}

/**
 * Says how far apart the cheapest and the most expensive offers of a group are, with VAT.
 *
 * @param group a comparison group
 * @returns the gap in millionths of a peso
 */
export function spreadE6(group: ComparisonGroup): number {
  const last = group.options[group.options.length - 1];
  return last === undefined ? 0 : last.differenceE6;
}

/**
 * Sums up a comparison for the top of the screen: how many products, how many are worth buying elsewhere and what that
 * saves per unit, and the supplier that is cheapest most often (ties go to the one whose name sorts first).
 *
 * @param groups the groups of the comparison
 * @returns the summary
 */
export function summarizeComparison(groups: readonly ComparisonGroup[]): ComparisonSummary {
  const linked = groups.filter((group) => !isUnlinked(group));
  let worthChangingCount = 0;
  let withCurrentCostCount = 0;
  let savingsWithVatE6 = 0;
  const wins = new Map<string, BestSupplier>();
  for (const group of linked) {
    const savings = savingsPerUnitE6(group);
    if (savings !== null) {
      withCurrentCostCount += 1;
    }
    if (savings !== null && savings > 0) {
      worthChangingCount += 1;
      savingsWithVatE6 += savings;
    }
    for (const option of group.options.filter((candidate) => candidate.isCheapest)) {
      const previous = wins.get(option.item.supplierId);
      wins.set(option.item.supplierId, { supplierId: option.item.supplierId, supplierName: option.item.supplierName, cheapestCount: (previous?.cheapestCount ?? 0) + 1 });
    }
  }
  const bestSupplier = [...wins.values()].sort((left, right) => right.cheapestCount - left.cheapestCount || left.supplierName.localeCompare(right.supplierName))[0] ?? null;
  return { productCount: linked.length, withCurrentCostCount, worthChangingCount, savingsWithVatE6, bestSupplier };
}

/**
 * Lists the suppliers that appear in a comparison, by name, for the filter.
 *
 * @param groups the groups of the comparison
 * @returns each supplier once
 */
export function suppliersOf(groups: readonly ComparisonGroup[]): ComparedSupplier[] {
  const byId = new Map<string, ComparedSupplier>();
  for (const option of groups.flatMap((group) => group.options)) {
    byId.set(option.item.supplierId, { supplierId: option.item.supplierId, supplierName: option.item.supplierName });
  }
  return [...byId.values()].sort((left, right) => left.supplierName.localeCompare(right.supplierName));
}

function titleOf(group: ComparisonGroup): string {
  return group.productName ?? group.equivalenceName ?? '';
}

/**
 * Narrows and orders the groups as the owner asked. By savings puts first what saves the most against today's cost, then
 * the widest gap between suppliers; the items without a product always go last.
 *
 * @param groups the groups of the comparison
 * @param filter the order and the filters
 * @returns the groups to show
 */
export function arrangeComparison(groups: readonly ComparisonGroup[], filter: ComparisonFilter): ComparisonGroup[] {
  return groups
    .filter((group) => filter.supplierId === null || group.options.some((option) => option.item.supplierId === filter.supplierId))
    .filter((group) => !filter.onlyWorthChanging || (savingsPerUnitE6(group) ?? 0) > 0)
    .sort((left, right) => {
      const unlinkedOrder = Number(isUnlinked(left)) - Number(isUnlinked(right));
      if (unlinkedOrder !== 0) {
        return unlinkedOrder;
      }
      if (filter.sort === 'savings') {
        const bySavings = (savingsPerUnitE6(right) ?? -1) - (savingsPerUnitE6(left) ?? -1);
        if (bySavings !== 0) {
          return bySavings;
        }
        const bySpread = spreadE6(right) - spreadE6(left);
        if (bySpread !== 0) {
          return bySpread;
        }
      }
      return titleOf(left).localeCompare(titleOf(right));
    });
}

/**
 * Says whether a list is older than {@link STALE_LIST_DAYS} days, counting whole calendar days.
 *
 * @param listDate the day of the list as YYYY-MM-DD
 * @param today today as YYYY-MM-DD
 * @returns true when the list is stale
 */
export function isStaleList(listDate: string, today: string): boolean {
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${listDate}T00:00:00Z`)) / MILLISECONDS_PER_DAY;
  return Number.isFinite(days) && days > STALE_LIST_DAYS;
}

/**
 * Writes today's date as the lists write theirs, in the time of the register.
 *
 * @param now the moment
 * @returns the day as YYYY-MM-DD
 */
export function localDay(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${String(now.getFullYear())}-${month}-${day}`;
}
