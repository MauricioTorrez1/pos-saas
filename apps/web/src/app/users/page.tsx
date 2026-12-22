import type { Metadata } from 'next';
import { DeactivateUserButton } from '@/components/users/deactivate-user-button';
import { InviteForm } from '@/components/users/invite-form';
import { ROLE_LABELS, parseRole } from '@/lib/identity';
import { getUsersApi } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';
import { userFailureMessage } from '@/lib/users/users-api';
import { deactivateUserAction, inviteUserAction } from './actions';

export const metadata: Metadata = { title: 'Personas' };
export const dynamic = 'force-dynamic';

/**
 * The people of the business and who may enter the panel (AUTH-05, ADR 0122). Only the owner reaches it; the core
 * checks it again and lists only the business of the token.
 */
export default async function UsersPage() {
  const result = await (await getUsersApi()).list();

  return (
    <>
      <div className="shell__heading">
        <h1>Personas</h1>
        <p>Invita a quien trabaja contigo. Cada persona recibe un correo para elegir su contraseña.</p>
      </div>
      <section className="panel" aria-labelledby="invite-heading">
        <h2 id="invite-heading" className="panel__label">
          Invitar a una persona
        </h2>
        <InviteForm action={inviteUserAction} idempotencyKey={uuidv7()} />
      </section>
      <section className="panel" aria-labelledby="people-heading">
        <h2 id="people-heading" className="panel__label">
          Personas del negocio
        </h2>
        {!result.ok ? (
          <p className="notice notice--danger" role="alert">
            {userFailureMessage(result)}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="table" aria-label="Personas del negocio">
              <thead>
                <tr>
                  <th scope="col">Nombre</th>
                  <th scope="col">Rol</th>
                  <th scope="col">Panel</th>
                  <th scope="col">Estado</th>
                  <th scope="col">
                    <span className="visually-hidden">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {result.data.map((user) => {
                  const role = parseRole(user.role);
                  return (
                    <tr key={user.id}>
                      <td>
                        {user.displayName}
                        {user.self && ' (tú)'}
                      </td>
                      <td>{role ? ROLE_LABELS[role] : 'Sin rol'}</td>
                      <td>{user.hasAccount ? 'Con cuenta' : 'Sin cuenta'}</td>
                      <td>{user.active ? 'Activa' : 'Dada de baja'}</td>
                      <td>
                        {user.active && !user.self && (
                          <DeactivateUserButton
                            action={deactivateUserAction.bind(null, user.id)}
                            displayName={user.displayName}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
