import { lineAmountCents, MoneyError, quantityOf, type Quantity } from '@pos-saas/money';

import { businessDateOf } from './business-date';
import { distributeCents } from './discount-distribution';
import { GROUP_ACTIONS, parsePromotionRule, PromotionError, type PromotionAction, type PromotionRuleDefinition } from './promotion-rule';

/** A rule as it is stored: its id and its definition, which may be one this register must skip. */
export interface StoredPromotionRule {
  readonly id: string;
  readonly definition: unknown;
}

/** A line of the sale as the evaluator reads it. */
export interface PromotionLine {
  readonly lineId: string;
  readonly productId: string;
  /** From the catalog; null when the product has none, so no rule of categories applies. */
  readonly categoryCode: string | null;
  /** From the catalog; null when the product has none, so no rule of brands applies. */
  readonly brand: string | null;
  readonly unitPriceE4: number;
  readonly quantity: Quantity;
}

/** When the sale happens and where the business is. */
export interface PromotionMoment {
  /** ISO 8601 with seconds and `Z` or an offset. */
  readonly at: string;
  /** The IANA time zone of the business: `America/Mexico_City`. */
  readonly timeZone: string;
}

/** One rule that took something off a line. */
export interface AppliedRule {
  readonly ruleId: string;
  readonly discountCents: number;
}

/** What the promotions did to one line. */
export interface EvaluatedLine {
  readonly lineId: string;
  /** The first rule that applied, or null when none did. */
  readonly ruleId: string | null;
  /** Every rule that took something off, in the order they applied: the one that does not stack first (ADR 0144). */
  readonly applied: readonly AppliedRule[];
  /** The line before any promotion: quantity × unit price, rounded half up (ADR 0011). */
  readonly baseAmountCents: number;
  /** The sum of `applied`. */
  readonly discountCents: number;
  /** What the line costs now: base minus discount, never below zero. */
  readonly amountCents: number;
}

/** The result of an evaluation. */
export interface PromotionEvaluation {
  /** One per line, in the order of the lines. */
  readonly lines: readonly EvaluatedLine[];
  readonly totalDiscountCents: number;
  /** Rules whose definition this register cannot use (a later version, an unknown action), in the order they came. */
  readonly skippedRuleIds: readonly string[];
}

interface UsableRule {
  readonly id: string;
  readonly definition: PromotionRuleDefinition;
}

interface Candidate {
  readonly id: string;
  readonly priority: number;
  readonly discountCents: number;
}

/** A line while the rules are applied to it. */
interface WorkLine {
  readonly line: PromotionLine;
  readonly index: number;
  readonly baseCents: number;
  /** Whether a rule that does not stack already has it. */
  taken: boolean;
  discountCents: number;
  readonly applied: AppliedRule[];
}

/** What a rule of a group does to one of the lines it takes part in; the discount may be zero. */
interface GroupShare {
  readonly work: WorkLine;
  readonly discountCents: number;
}

const BASIS_POINTS = 10_000n;
const HALF_BASIS_POINT_UNIT = 5_000n;
const MILLI_PER_UNIT = 1000;
const SCALE_PER_CENT = 100_000n;
const HALF_CENT = 50_000n;
const MAX_LONG = 2n ** 63n - 1n;

function isInForce(definition: PromotionRuleDefinition, businessDate: string, unlocked: ReadonlySet<string>, id: string): boolean {
  return (
    definition.active &&
    (definition.couponOnly !== true || unlocked.has(id)) &&
    (definition.validFrom === null || businessDate >= definition.validFrom) &&
    (definition.validUntil === null || businessDate <= definition.validUntil)
  );
}

function targets(definition: PromotionRuleDefinition, line: PromotionLine): boolean {
  const { target } = definition;
  switch (target.kind) {
    case 'all':
      return true;
    case 'products':
      return target.productIds.includes(line.productId);
    case 'categories':
      return line.categoryCode !== null && target.categoryCodes.includes(line.categoryCode);
    default:
      return line.brand !== null && target.brands.includes(line.brand);
  }
}

/** Turns a safe integer into cents, failing as Java does when a sum passes the range both languages share. */
function safe(value: bigint, description: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new MoneyError('overflow', `${description} exceeds the supported range`);
  }
  return Number(value);
}

/** The amount of a quantity at a price, rounded half up (ADR 0011), for a part of a line that need not be whole pieces. */
function amountOf(unitPriceE4: number, milli: number): number {
  const rounded = BigInt(unitPriceE4) * BigInt(milli) + HALF_CENT;
  if (rounded > MAX_LONG) {
    throw new MoneyError('overflow', `${unitPriceE4} times ${milli} exceeds the supported range`);
  }
  return Number(rounded / SCALE_PER_CENT);
}

function percentOf(cents: number, percentBp: number): number {
  return Number((BigInt(cents) * BigInt(percentBp) + HALF_BASIS_POINT_UNIT) / BASIS_POINTS);
}

function tierPriceOf(action: Extract<PromotionAction, { type: 'volume_price' }>, quantityMilli: number): number | null {
  let price: number | null = null;
  for (const tier of action.tiers) {
    if (quantityMilli >= tier.minQuantityMilli) {
      price = tier.unitPriceE4;
    }
  }
  return price;
}

/**
 * The discount of a rule that does not stack on one line, rounded once and half up (ADR 0141). The Java twin,
 * `PromotionEvaluator`, computes it with the same integers.
 */
function exclusiveDiscountOf(action: PromotionAction, line: PromotionLine, baseCents: number, productQuantityMilli: number): number {
  switch (action.type) {
    case 'percent_off':
      return percentOf(baseCents, action.percentBp);
    case 'amount_off':
      // An amount off at least the price leaves the line free; below it the product never passes the line.
      return action.amountPerUnitE4 >= line.unitPriceE4 ? baseCents : Math.min(baseCents, lineAmountCents(action.amountPerUnitE4, line.quantity));
    case 'price_override':
      return action.unitPriceE4 >= line.unitPriceE4 ? 0 : baseCents - lineAmountCents(action.unitPriceE4, line.quantity);
    case 'volume_price': {
      const tierPriceE4 = tierPriceOf(action, productQuantityMilli);
      return tierPriceE4 === null || tierPriceE4 >= line.unitPriceE4 ? 0 : baseCents - lineAmountCents(tierPriceE4, line.quantity);
    }
    default:
      return 0;
  }
}

/** The discount of a rule that stacks on one line, over what the line still costs. */
function stackedDiscountOf(action: PromotionAction, line: PromotionLine, remainingCents: number): number {
  if (action.type === 'percent_off') {
    return percentOf(remainingCents, action.percentBp);
  }
  if (action.type === 'amount_off') {
    return action.amountPerUnitE4 >= line.unitPriceE4 ? remainingCents : Math.min(remainingCents, lineAmountCents(action.amountPerUnitE4, line.quantity));
  }
  return 0;
}

function wins(candidate: Candidate, best: Candidate | null): boolean {
  if (best === null || candidate.priority !== best.priority) {
    return best === null || candidate.priority > best.priority;
  }
  if (candidate.discountCents !== best.discountCents) {
    return candidate.discountCents > best.discountCents;
  }
  return candidate.id < best.id;
}

/**
 * Buy X, pay Y (3x2): the whole units of the lines are lined up from the dearest to the cheapest (the first line first
 * on a tie) and taken in groups of X; the last X − Y units of each group are free. Units left out of a whole group
 * pay. A line with units in a group takes part, even when none of its units is free.
 */
function buyXPayYShares(action: Extract<PromotionAction, { type: 'buy_x_pay_y' }>, lines: readonly WorkLine[]): GroupShare[] {
  const { buyQuantity: buy, payQuantity: pay } = action;
  const ordered = lines
    .filter((work) => work.line.quantity.milli >= MILLI_PER_UNIT)
    .sort((first, second) => second.line.unitPriceE4 - first.line.unitPriceE4 || first.index - second.index);
  const units = safe(
    ordered.reduce((total, work) => total + BigInt(Math.floor(work.line.quantity.milli / MILLI_PER_UNIT)), 0n),
    'the units of a buy-X-pay-Y',
  );
  const grouped = Math.floor(units / buy) * buy;
  const freeBefore = (position: number): number => Math.floor(position / buy) * (buy - pay) + Math.max(0, (position % buy) - pay);
  const shares: GroupShare[] = [];
  let position = 0;
  for (const work of ordered) {
    const start = position;
    position += Math.floor(work.line.quantity.milli / MILLI_PER_UNIT);
    if (start >= grouped) {
      break;
    }
    const free = freeBefore(Math.min(position, grouped)) - freeBefore(start);
    const paid = amountOf(work.line.unitPriceE4, work.line.quantity.milli - free * MILLI_PER_UNIT);
    shares.push({ work, discountCents: work.baseCents - paid });
  }
  return shares;
}

/**
 * A combo at one price: as many whole combos as the lines allow, each item taken from its lines in the order of the
 * ticket. The discount is what those quantities cost minus the combos at their price, spread over the lines in
 * proportion to what each one put in (largest remainder, ADR 0144).
 */
function bundleShares(action: Extract<PromotionAction, { type: 'bundle_price' }>, lines: readonly WorkLine[]): GroupShare[] {
  let bundles: number | null = null;
  for (const item of action.items) {
    const available = lines.filter((work) => work.line.productId === item.productId).reduce((total, work) => total + work.line.quantity.milli, 0);
    const fits = Math.floor(available / item.quantityMilli);
    bundles = bundles === null ? fits : Math.min(bundles, fits);
  }
  if (bundles === null || bundles === 0) {
    return [];
  }
  const consumed: { work: WorkLine; amountCents: number }[] = [];
  for (const item of action.items) {
    let needed = bundles * item.quantityMilli;
    for (const work of lines.filter((candidate) => candidate.line.productId === item.productId)) {
      if (needed === 0) {
        break;
      }
      const taken = Math.min(needed, work.line.quantity.milli);
      needed -= taken;
      consumed.push({ work, amountCents: taken === work.line.quantity.milli ? work.baseCents : amountOf(work.line.unitPriceE4, taken) });
    }
  }
  consumed.sort((first, second) => first.work.index - second.work.index);
  const regular = consumed.reduce((total, part) => total + BigInt(part.amountCents), 0n);
  const discount = regular - BigInt(safe(BigInt(bundles) * BigInt(action.bundlePriceCents), 'the price of the combos'));
  if (discount <= 0n) {
    return [];
  }
  const shares = distributeCents(Number(discount), consumed.map((part) => part.amountCents));
  return consumed.map((part, index) => ({ work: part.work, discountCents: shares[index]! }));
}

/**
 * A discount on the sale, or on the lines of a target: a percentage or an amount of what they add up to, once they
 * reach the minimum, spread over them in proportion to what each one costs (largest remainder, ADR 0144).
 */
function orderShares(
  action: Extract<PromotionAction, { type: 'order_percent_off' | 'order_amount_off' }>,
  lines: readonly WorkLine[],
  weightOf: (work: WorkLine) => number,
): GroupShare[] {
  const eligible = lines.filter((work) => weightOf(work) > 0);
  const weights = eligible.map(weightOf);
  const sum = safe(
    weights.reduce((total, weight) => total + BigInt(weight), 0n),
    'the amount of the sale',
  );
  if (sum === 0 || sum < action.minOrderCents) {
    return [];
  }
  const discount = action.type === 'order_percent_off' ? percentOf(sum, action.percentBp) : Math.min(action.amountCents, sum);
  if (discount === 0) {
    return [];
  }
  const shares = distributeCents(discount, weights);
  return eligible.map((work, index) => ({ work, discountCents: shares[index]! }));
}

function groupShares(definition: PromotionRuleDefinition, lines: readonly WorkLine[], weightOf: (work: WorkLine) => number): GroupShare[] {
  const { action } = definition;
  switch (action.type) {
    case 'buy_x_pay_y':
      return buyXPayYShares(action, lines);
    case 'bundle_price':
      return bundleShares(action, lines);
    case 'order_percent_off':
    case 'order_amount_off':
      return orderShares(action, lines, weightOf);
    default:
      return [];
  }
}

function apply(work: WorkLine, ruleId: string, discountCents: number): void {
  if (discountCents > 0) {
    work.applied.push({ ruleId, discountCents });
    work.discountCents += discountCents;
  }
}

function quantitiesByProduct(lines: readonly PromotionLine[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const line of lines) {
    const total = (totals.get(line.productId) ?? 0) + line.quantity.milli;
    if (!Number.isSafeInteger(total)) {
      throw new MoneyError('overflow', `the quantity of ${line.productId} exceeds the supported range`);
    }
    totals.set(line.productId, total);
  }
  return totals;
}

function usableRules(rules: readonly StoredPromotionRule[]): { usable: UsableRule[]; skipped: string[] } {
  const usable: UsableRule[] = [];
  const skipped: string[] = [];
  for (const rule of rules) {
    try {
      usable.push({ id: rule.id, definition: parsePromotionRule(rule.definition) });
    } catch (error) {
      if (!(error instanceof PromotionError)) {
        throw error;
      }
      skipped.push(rule.id);
    }
  }
  return { usable, skipped };
}

function byPriorityThenId(first: UsableRule, second: UsableRule): number {
  if (first.definition.priority !== second.definition.priority) {
    return second.definition.priority - first.definition.priority;
  }
  return first.id < second.id ? -1 : first.id > second.id ? 1 : 0;
}

/**
 * The rules that do not stack, one priority at a time from the highest. At each priority the rules of a group go
 * first, by id, over the lines no rule has yet; then each line still free takes the best rule of its own at that
 * priority: the larger discount, then the smaller id. A rule that gives nothing takes no line.
 */
function applyExclusive(rules: readonly UsableRule[], work: readonly WorkLine[], quantities: ReadonlyMap<string, number>): void {
  const priorities = [...new Set(rules.map((rule) => rule.definition.priority))].sort((first, second) => second - first);
  for (const priority of priorities) {
    const atPriority = rules.filter((rule) => rule.definition.priority === priority);
    for (const { id, definition } of atPriority.filter((rule) => GROUP_ACTIONS.has(rule.definition.action.type))) {
      const free = work.filter((candidate) => !candidate.taken && targets(definition, candidate.line));
      const shares = groupShares(definition, free, (candidate) => candidate.baseCents);
      if (shares.some((share) => share.discountCents > 0)) {
        for (const share of shares) {
          share.work.taken = true;
          apply(share.work, id, share.discountCents);
        }
      }
    }
    const lineRules = atPriority.filter((rule) => !GROUP_ACTIONS.has(rule.definition.action.type));
    for (const candidateLine of work.filter((candidate) => !candidate.taken)) {
      let best: Candidate | null = null;
      const productQuantity = quantities.get(candidateLine.line.productId) ?? 0;
      for (const { id, definition } of lineRules) {
        if (!targets(definition, candidateLine.line) || productQuantity < definition.condition.minQuantityMilli) {
          continue;
        }
        const candidate = { id, priority, discountCents: exclusiveDiscountOf(definition.action, candidateLine.line, candidateLine.baseCents, productQuantity) };
        if (candidate.discountCents > 0 && wins(candidate, best)) {
          best = candidate;
        }
      }
      if (best !== null) {
        candidateLine.taken = true;
        apply(candidateLine, best.id, best.discountCents);
      }
    }
  }
}

/** The rules that stack, from the highest priority and then by id, each over what every line still costs. */
function applyStacked(rules: readonly UsableRule[], work: readonly WorkLine[], quantities: ReadonlyMap<string, number>): void {
  for (const { id, definition } of [...rules].sort(byPriorityThenId)) {
    const targeted = work.filter((candidate) => targets(definition, candidate.line));
    if (GROUP_ACTIONS.has(definition.action.type)) {
      for (const share of groupShares(definition, targeted, (candidate) => candidate.baseCents - candidate.discountCents)) {
        apply(share.work, id, share.discountCents);
      }
      continue;
    }
    for (const candidate of targeted) {
      if ((quantities.get(candidate.line.productId) ?? 0) >= definition.condition.minQuantityMilli) {
        apply(candidate, id, stackedDiscountOf(definition.action, candidate.line, candidate.baseCents - candidate.discountCents));
      }
    }
  }
}

/**
 * Applies the promotions in force to a sale without internet (F3-11, F3-13, ADR 0141, ADR 0144). First the rules that
 * do not stack: each line gets at most one of them, the highest priority first; at one priority a rule of a group
 * (3x2, combo, a discount on the sale) goes before the rules of single lines, and among those the larger discount and
 * then the smaller id win. Then the rules that stack, each over what the lines still cost. A discount of a group is
 * spread over its lines in whole cents, so every line, its VAT and the ticket add up. The core runs the same rules on
 * the same lines (F3-12) and gets the same cents, as the shared cases prove.
 *
 * @param rules - Every stored rule of the business; paused, expired and unusable ones are filtered here.
 * @param lines - The lines of the sale that promotions may touch, in the order of the ticket.
 * @param moment - When the sale happens, which picks the business day in the time zone of the business.
 * @param unlockedRuleIds - The rules the coupon of the sale unlocks (F3-15, ADR 0153). A rule marked `couponOnly`
 *   applies only when it is here; with none, such a rule never applies.
 * @returns Each line with its rules and discount, the total discount, and the rules that were skipped.
 * @throws {PromotionError} `invalid_moment` or `invalid_time_zone`.
 * @throws {MoneyError} When a line is invalid: `fractional_piece`, `negative_input` or `overflow`.
 */
export function evaluatePromotions(
  rules: readonly StoredPromotionRule[],
  lines: readonly PromotionLine[],
  moment: PromotionMoment,
  unlockedRuleIds: readonly string[] = [],
): PromotionEvaluation {
  const businessDate = businessDateOf(moment.at, moment.timeZone);
  const checkedLines = lines.map((line) => ({ ...line, quantity: quantityOf(line.quantity.milli, line.quantity.unit) }));
  const work: WorkLine[] = checkedLines.map((line, index) => ({
    line,
    index,
    baseCents: lineAmountCents(line.unitPriceE4, line.quantity),
    taken: false,
    discountCents: 0,
    applied: [],
  }));
  const quantities = quantitiesByProduct(checkedLines);
  const { usable, skipped } = usableRules(rules);
  const unlocked = new Set(unlockedRuleIds);
  const inForce = usable.filter((rule) => isInForce(rule.definition, businessDate, unlocked, rule.id));

  applyExclusive(
    inForce.filter((rule) => !rule.definition.stackable),
    work,
    quantities,
  );
  applyStacked(
    inForce.filter((rule) => rule.definition.stackable),
    work,
    quantities,
  );

  const evaluated = work.map(
    (current): EvaluatedLine => ({
      lineId: current.line.lineId,
      ruleId: current.applied[0]?.ruleId ?? null,
      applied: current.applied,
      baseAmountCents: current.baseCents,
      discountCents: current.discountCents,
      amountCents: current.baseCents - current.discountCents,
    }),
  );
  return {
    lines: evaluated,
    totalDiscountCents: evaluated.reduce((total, line) => total + line.discountCents, 0),
    skippedRuleIds: skipped,
  };
}
