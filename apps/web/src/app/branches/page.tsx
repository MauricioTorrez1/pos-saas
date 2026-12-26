import type { Metadata } from 'next';
import { branchFailureOf, branchFailureText } from '@/lib/branches/branches';
import { getBranchesApi, getMe } from '@/lib/server';
import { RegisterCodeForm } from '@/components/branches/register-code-form';
import { createBranchAction, issueRegisterCodeAction, renameBranchAction } from './actions';

export const metadata: Metadata = { title: 'Sucursales' };
export const dynamic = 'force-dynamic';

interface BranchesPageProps {
  searchParams: Promise<{ created?: string; renamed?: string; failed?: string }>;
}

/**
 * The branches of the business with their registers (F4-05, ADR 0151). The owner adds a branch or renames one; its code
 * never changes, because the registers and the reports name it. A register joins a branch when it is enrolled.
 */
export default async function BranchesPage({ searchParams }: BranchesPageProps) {
  const params = await searchParams;
  const [result, me] = await Promise.all([(await getBranchesApi()).list(), getMe()]);
  const isOwner = me.status === 'ok' && me.role === 'owner';
  // register.enrollment.issue: the owner and the manager add registers (ADR 0043).
  const canAddRegisters = me.status === 'ok' && (me.role === 'owner' || me.role === 'manager');

  return (
    <>
      <div className="shell__heading">
        <h1>Sucursales</h1>
        <p>
          Cada sucursal tiene sus cajas, su existencia y sus cortes. Lo que no tiene caja, como una compra capturada en el
          panel, cuenta en la sucursal principal.
        </p>
      </div>

      {params.created && (
        <p className="notice notice--ok" role="status">
          Sucursal {params.created} dada de alta. Para que una caja venda ahí, enrólala con un código de esa sucursal.
        </p>
      )}
      {params.renamed && (
        <p className="notice notice--ok" role="status">
          Nombre guardado.
        </p>
      )}
      {params.failed && (
        <p className="notice notice--danger" role="alert">
          {branchFailureText(params.failed)}
        </p>
      )}

      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {branchFailureText(branchFailureOf(result.status))}
        </p>
      ) : (
        <ul className="stack" aria-label="Sucursales">
          {result.data.map((branch) => (
            <li key={branch.id} className="panel stack" data-testid="branch-row">
              <p className="panel__label">
                {branch.code}
                {branch.main ? ' · Principal' : ''}
              </p>
              <p className="panel__value">{branch.name}</p>
              <p className="panel__detail">
                {branch.registers.length === 0
                  ? 'Sin cajas todavía.'
                  : branch.registers
                      .map((register) => `${register.name} (${register.code})${register.revoked ? ', dada de baja' : register.enrolled ? '' : ', sin enrolar'}`)
                      .join(' · ')}
              </p>
              {isOwner && (
                <form action={renameBranchAction} className="form form--inline">
                  <input type="hidden" name="id" value={branch.id} />
                  <label className="field">
                    <span>Nuevo nombre de {branch.code}</span>
                    <input name="name" defaultValue={branch.name} maxLength={80} required />
                  </label>
                  <button type="submit" className="button button--quiet">
                    Cambiar nombre
                  </button>
                </form>
              )}
              {canAddRegisters && <RegisterCodeForm action={issueRegisterCodeAction} branchId={branch.id} branchCode={branch.code} />}
            </li>
          ))}
        </ul>
      )}

      {isOwner && (
        <form action={createBranchAction} className="panel stack" aria-label="Nueva sucursal">
          <h2 className="panel__label">Nueva sucursal</h2>
          <label className="field">
            <span>Clave (hasta 10 letras o números, no cambia)</span>
            <input name="code" maxLength={10} pattern="[A-Za-z0-9]{1,10}" required />
          </label>
          <label className="field">
            <span>Nombre</span>
            <input name="name" maxLength={80} required />
          </label>
          <button type="submit" className="button">
            Dar de alta
          </button>
        </form>
      )}
    </>
  );
}
