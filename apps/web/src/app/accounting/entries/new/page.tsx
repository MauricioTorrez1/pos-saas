import type { Metadata } from 'next';
import Link from 'next/link';
import { businessToday, ENTRY_FORM_LINES, ENTRY_KINDS, failureOf, failureText } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { recordEntryAction } from '../../actions';
import { Notices } from '../../notices';

export const metadata: Metadata = { title: 'Capturar póliza' };
export const dynamic = 'force-dynamic';

interface NewEntryPageProps {
  searchParams: Promise<{ problem?: string; failed?: string }>;
}

const ROWS = Array.from({ length: ENTRY_FORM_LINES }, (_, index) => index + 1);

/**
 * Types an entry by hand (F5-12): what the register does not post by itself, such as rent, card fees or the deposits of
 * a layaway. Only active accounts of level 2 take amounts, and debits must equal credits.
 */
export default async function NewEntryPage({ searchParams }: NewEntryPageProps) {
  const params = await searchParams;
  const result = await (await getAccountingApi()).accounts();

  return (
    <>
      <div className="shell__heading">
        <h1>Capturar póliza</h1>
        <p>Cada renglón lleva un cargo o un abono. La póliza se guarda solo si los cargos suman lo mismo que los abonos.</p>
      </div>
      <Notices failed={params.failed} problem={params.problem} />
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
      ) : (
        <form action={recordEntryAction} className="panel stack">
          <div className="form__actions">
            <label className="field">
              <span>Fecha</span>
              <input type="date" name="date" defaultValue={businessToday()} required />
            </label>
            <label className="field">
              <span>Tipo de póliza</span>
              <select name="kind" defaultValue="expense">
                {ENTRY_KINDS.map(({ kind, label }) => (
                  <option key={kind} value={kind}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Concepto</span>
              <input name="description" required maxLength={300} />
            </label>
          </div>
          <div className="table-wrap">
            <table className="table" aria-label="Renglones">
              <thead>
                <tr>
                  <th>Cuenta</th>
                  <th>Cargo ($)</th>
                  <th>Abono ($)</th>
                  <th>Concepto del renglón</th>
                </tr>
              </thead>
              <tbody>
                {ROWS.map((row) => (
                  <tr key={row}>
                    <td>
                      <select name={`account-${row}`} defaultValue="" aria-label={`Cuenta del renglón ${row}`}>
                        <option value="">—</option>
                        {result.data
                          .filter((account) => account.level === 2 && account.active)
                          .map((account) => (
                            <option key={account.id} value={account.id}>
                              {account.number} {account.name}
                            </option>
                          ))}
                      </select>
                    </td>
                    <td>
                      <input name={`debit-${row}`} inputMode="decimal" aria-label={`Cargo del renglón ${row}`} />
                    </td>
                    <td>
                      <input name={`credit-${row}`} inputMode="decimal" aria-label={`Abono del renglón ${row}`} />
                    </td>
                    <td>
                      <input name={`memo-${row}`} maxLength={300} aria-label={`Concepto del renglón ${row}`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="form__actions">
            <button type="submit" className="button">
              Guardar póliza
            </button>
            <Link className="button button--quiet" href="/accounting">
              Cancelar
            </Link>
          </p>
        </form>
      )}
    </>
  );
}
