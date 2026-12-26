import type { Metadata } from 'next';
import { failureOf, failureText } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { changeAccountAction, createAccountAction } from '../actions';
import { Notices } from '../notices';

export const metadata: Metadata = { title: 'Catálogo de cuentas' };
export const dynamic = 'force-dynamic';

interface AccountsPageProps {
  searchParams: Promise<{ created?: string; changed?: string; failed?: string }>;
}

function okNotice(params: { created?: string; changed?: string }): string | null {
  if (params.created) {
    return 'Cuenta agregada.';
  }
  return params.changed ? 'Cuenta guardada.' : null;
}

/**
 * The chart of accounts of the business, each under its SAT grouping code (F5-12). The accounts the automatic entries
 * use come already made; the owner adds the rest and can rename any of them.
 */
export default async function AccountsPage({ searchParams }: AccountsPageProps) {
  const params = await searchParams;
  const api = await getAccountingApi();
  const [accounts, satCodes] = await Promise.all([api.accounts(), api.satCodes()]);

  return (
    <>
      <div className="shell__heading">
        <h1>Catálogo de cuentas</h1>
        <p>
          Cada cuenta se reporta al SAT con su código agrupador. Las cuentas de nivel 1 agrupan; las de nivel 2 reciben los
          movimientos.
        </p>
      </div>
      <Notices ok={okNotice(params)} failed={params.failed} />

      <form action={createAccountAction} className="panel stack" aria-label="Agregar cuenta">
        <h2 className="panel__label">Agregar cuenta</h2>
        <div className="form__actions">
          <label className="field">
            <span>Número de cuenta</span>
            <input name="number" required maxLength={20} placeholder="601.01" />
          </label>
          <label className="field">
            <span>Nombre</span>
            <input name="name" required maxLength={120} />
          </label>
          <label className="field">
            <span>Código agrupador del SAT</span>
            <input name="satCode" required list="sat-codes" maxLength={10} placeholder="601.45" />
          </label>
        </div>
        {satCodes.ok && (
          <datalist id="sat-codes">
            {satCodes.data
              .filter((code) => code.level === 2)
              .map((code) => (
                <option key={code.code} value={code.code}>
                  {code.name}
                </option>
              ))}
          </datalist>
        )}
        <p>
          <button type="submit" className="button">
            Agregar cuenta
          </button>
        </p>
      </form>

      {!accounts.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(accounts.status))}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="table" aria-label="Cuentas">
            <thead>
              <tr>
                <th>Número</th>
                <th>Código SAT</th>
                <th>Nivel</th>
                <th>Naturaleza</th>
                <th>Nombre y estado</th>
              </tr>
            </thead>
            <tbody>
              {accounts.data.map((account) => (
                <tr key={account.id} data-testid="account-row">
                  <td>{account.number}</td>
                  <td>{account.satCode}</td>
                  <td>{account.level}</td>
                  <td>{account.nature === 'D' ? 'Deudora' : 'Acreedora'}</td>
                  <td>
                    <form action={changeAccountAction} className="form__actions">
                      <input type="hidden" name="id" value={account.id} />
                      <input name="name" defaultValue={account.name} required maxLength={120} aria-label={`Nombre de ${account.number}`} />
                      <label>
                        <input
                          type="checkbox"
                          name="active"
                          defaultChecked={account.active}
                          disabled={account.systemKey !== null || account.level === 1}
                        />{' '}
                        Activa
                      </label>
                      {(account.systemKey !== null || account.level === 1) && account.active && (
                        <input type="hidden" name="active" value="on" />
                      )}
                      <button type="submit" className="button button--quiet">
                        Guardar
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
