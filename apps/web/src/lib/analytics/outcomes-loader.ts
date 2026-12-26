import type { CombosPart, ForecastPart, PromotionsPart } from '@/components/analytics/outcomes-section';
import { businessToday } from '../promotions/rule-status';
import type { PromotionsApi } from '../promotions/promotions-api';
import type { AnalyticsApi } from './analytics-api';
import type { NameLookup } from './mapping';
import { COMBO_FOLLOW_DAYS, comboSuggestionDay, toComboOutcomes, toForecastAccuracy, toPromotionOutcomes } from './outcomes';
import { readMinMargin, type PricingSettingsApi } from './pricing-settings-api';

/**
 * Names of the promotion rules by id, from the core. A rule archived since is missing, and the screen says so.
 *
 * @param promotions - Client of the core's promotions.
 */
async function ruleNames(promotions: Pick<PromotionsApi, 'list'>): Promise<Map<string, string>> {
  const listed = await promotions.list();
  const names = new Map<string, string>();
  if (listed.ok) {
    for (const rule of listed.data) {
      const name = (rule.definition as { name?: unknown } | null)?.name;
      if (typeof name === 'string') {
        names.set(rule.id, name);
      }
    }
  }
  return names;
}

/**
 * Loads the three parts of «Resultados» in parallel (F5-09, ADR 0143); each one fails or waits on its own.
 *
 * @param api - Client of the analytics service with the session token.
 * @param namesPromise - Product names from the core, already on their way.
 * @param pricing - The owner's minimum margin, which the combos were suggested with.
 * @param promotions - The core's promotions, to name the rules.
 * @param suggestedOn - The suggestion day the owner asked for in the address, or empty.
 * @param today - The business day; today in Mexico City when omitted.
 */
export async function loadOutcomes(
  api: Pick<AnalyticsApi, 'forecastOutcomes' | 'comboOutcomes' | 'promotionOutcomes'>,
  namesPromise: Promise<NameLookup>,
  pricing: PricingSettingsApi,
  promotions: Pick<PromotionsApi, 'list'>,
  suggestedOn: string,
  today: string = businessToday(),
): Promise<{ forecast: ForecastPart; combos: CombosPart; promotions: PromotionsPart }> {
  const day = comboSuggestionDay(today, suggestedOn);
  const margin = await readMinMargin(pricing);
  const [forecast, combos, promoted, names, rules] = await Promise.all([
    api.forecastOutcomes(),
    api.comboOutcomes(day, margin.basisPoints),
    api.promotionOutcomes(),
    namesPromise,
    ruleNames(promotions),
  ]);
  return {
    forecast: forecast.ok ? { ok: true, ...toForecastAccuracy(forecast.data) } : forecast,
    combos: combos.ok
      ? {
          ok: true,
          suggestedOn: combos.data.summary.suggested_on,
          followDays: combos.data.summary.follow_window.days || COMBO_FOLLOW_DAYS,
          complete: combos.data.summary.window_complete,
          ...toComboOutcomes(combos.data, names),
        }
      : combos,
    promotions: promoted.ok
      ? {
          ok: true,
          rows: toPromotionOutcomes(promoted.data, rules),
          noData: promoted.data.summary.status === 'no_promotion_data' ? (promoted.data.summary.message ?? '') : null,
        }
      : promoted,
  };
}
