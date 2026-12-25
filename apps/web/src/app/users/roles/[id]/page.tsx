import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RoleForm } from '@/components/roles/role-form';
import { roleFailureMessage } from '@/lib/roles/roles-api';
import { getRolesApi } from '@/lib/server';
import { updateRoleAction } from '../actions';

export const metadata: Metadata = { title: 'Editar rol' };
export const dynamic = 'force-dynamic';

/**
 * Changes a custom role. The people who have it get the new permissions on their next request.
 *
 * @param props.params - The id of the role.
 */
export default async function EditRolePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await (await getRolesApi()).overview();
  if (!result.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        {roleFailureMessage(result)}
      </p>
    );
  }
  const role = result.data.roles.find((candidate) => candidate.id === id);
  if (!role) {
    notFound();
  }
  const ownerOnly = result.data.permissions.filter((permission) => permission.ownerOnly).map((permission) => permission.id);

  return (
    <>
      <div className="shell__heading">
        <h1>Editar «{role.name}»</h1>
        <p>
          {role.people === 1 ? 'Una persona tiene' : `${role.people} personas tienen`} este rol; el cambio les aplica en su
          siguiente acción. <Link href="/users/roles">Volver a los roles</Link>
        </p>
      </div>
      <section className="panel">
        <RoleForm
          action={updateRoleAction.bind(null, role.id)}
          initial={{ name: role.name, baseRole: role.baseRole, permissions: role.permissions }}
          ownerOnly={ownerOnly}
          submitLabel="Guardar cambios"
        />
      </section>
    </>
  );
}
