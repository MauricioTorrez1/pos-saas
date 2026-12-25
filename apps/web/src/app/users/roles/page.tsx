import type { Metadata } from 'next';
import Link from 'next/link';
import { RemoveRoleButton } from '@/components/roles/remove-role-button';
import { ROLE_LABELS } from '@/lib/identity';
import { roleFailureMessage } from '@/lib/roles/roles-api';
import { getRolesApi } from '@/lib/server';
import { removeRoleAction } from './actions';

export const metadata: Metadata = { title: 'Roles' };
export const dynamic = 'force-dynamic';

function permissionCount(count: number): string {
  return count === 1 ? '1 permiso' : `${count} permisos`;
}

function peopleCount(count: number): string {
  return count === 1 ? '1 persona' : `${count} personas`;
}

/**
 * The roles of the business (F4-07, ADR 0142): the three of always, read-only, and the custom ones of the owner. Only
 * the owner reaches it; the core checks it again (`role.manage`).
 */
export default async function RolesPage() {
  const result = await (await getRolesApi()).overview();

  return (
    <>
      <div className="shell__heading">
        <h1>Roles</h1>
        <p>
          Crea un rol a la medida, por ejemplo «Cajero de fin de semana», eligiendo qué puede hacer. Después dáselo a
          una persona en <Link href="/users">Personas</Link>. Los cambios aplican en su siguiente acción.
        </p>
      </div>
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {roleFailureMessage(result)}
        </p>
      ) : (
        <>
          <section className="panel" aria-labelledby="templates-heading">
            <h2 id="templates-heading" className="panel__label">
              Roles de siempre
            </h2>
            <p className="field__hint">No se pueden cambiar. Cópialos para empezar un rol nuevo.</p>
            <div className="table-wrap">
              <table className="table" aria-label="Roles de siempre">
                <thead>
                  <tr>
                    <th scope="col">Rol</th>
                    <th scope="col">Permisos</th>
                    <th scope="col">
                      <span className="visually-hidden">Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.templates.map((template) => (
                    <tr key={template.key}>
                      <td>{ROLE_LABELS[template.key]}</td>
                      <td>{template.key === 'owner' ? 'Todos' : permissionCount(template.permissions.length)}</td>
                      <td>
                        {template.copyable ? (
                          <Link href={`/users/roles/new?from=${template.key}`} className="button button--quiet">
                            Copiar
                          </Link>
                        ) : (
                          'Solo hay un dueño de todo'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="panel" aria-labelledby="custom-heading">
            <h2 id="custom-heading" className="panel__label">
              Roles de tu negocio
            </h2>
            <p>
              <Link href="/users/roles/new" className="button">
                Crear un rol
              </Link>
            </p>
            {result.data.roles.length === 0 ? (
              <p className="field__hint">Todavía no tienes roles propios.</p>
            ) : (
              <div className="table-wrap">
                <table className="table" aria-label="Roles de tu negocio">
                  <thead>
                    <tr>
                      <th scope="col">Nombre</th>
                      <th scope="col">Se basa en</th>
                      <th scope="col">Permisos</th>
                      <th scope="col">Personas</th>
                      <th scope="col">
                        <span className="visually-hidden">Acciones</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.roles.map((role) => (
                      <tr key={role.id}>
                        <td>{role.name}</td>
                        <td>{ROLE_LABELS[role.baseRole]}</td>
                        <td>{permissionCount(role.permissions.length)}</td>
                        <td>{peopleCount(role.people)}</td>
                        <td>
                          <Link href={`/users/roles/${role.id}`} className="button button--quiet">
                            Editar
                          </Link>
                          <RemoveRoleButton action={removeRoleAction.bind(null, role.id)} name={role.name} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
