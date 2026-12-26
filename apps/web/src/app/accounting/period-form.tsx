import type { Period } from '@/lib/accounting/accounting';

/**
 * Picks the range of days a screen shows. It submits with GET, so the range stays in the URL and can be shared.
 *
 * @param props.action - The screen to reload, such as `/accounting/trial-balance`.
 * @param props.period - The range shown now.
 */
export function PeriodForm({ action, period }: { action: string; period: Period }) {
  return (
    <form method="get" action={action} className="form__actions" aria-label="Periodo">
      <label className="field">
        <span>Desde</span>
        <input type="date" name="from" defaultValue={period.from} required />
      </label>
      <label className="field">
        <span>Hasta</span>
        <input type="date" name="to" defaultValue={period.to} required />
      </label>
      <button type="submit" className="button button--quiet">
        Ver periodo
      </button>
    </form>
  );
}
