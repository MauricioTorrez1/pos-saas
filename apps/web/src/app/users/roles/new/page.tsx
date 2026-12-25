import type { Metadata } from 'next';
import Link from 'next/link';
import { RoleForm } from '@/components/roles/role-form';
import { ROLE_LABELS } from '@/lib/identity';
import { roleFailureMessage, type RoleDraft } from '@/lib/roles/roles-api';
import { getRolesApi } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';
import { createRoleAction } from '../actions';

export const metadata: Metadata = { title: 'Nuevo rol' };
export const dynamic = 'force-dynamic';

/**
 * Creates a custom role, empty or copied from a built-in template (`?from=manager` or `?from=cashier`).
 *
 * @param props.searchParams - The template to copy, if any.
 */
export default async function NewRolePage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const result = await (await getRolesApi()).overview();
  if (!result.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        {roleFailureMessage(result)}
      </p>
    );
  }
  const template = result.data.templates.find((candidate) => candidate.copyable && candidate.key === from);
  const initial: RoleDraft = template
    ? {
        name: `${ROLE_LABELS[template.key]} (copia)`,
        baseRole: template.key === 'manager' ? 'manager' : 'cashier',
        permissions: template.permissions,
      }
    : { name: '', baseRole: 'cashier', permissions: [] };
  const ownerOnly = result.data.permissions.filter((permission) => permission.ownerOnly).map((permission) => permission.id);

  return (
    <>
      <div className="shell__heading">
        <h1>Nuevo rol</h1>
        <p>
          {template ? `Empiezas con los permisos de ${ROLE_LABELS[template.key]}. ` : ''}
          Marca lo que la persona podrá hacer. <Link href="/users/roles">Volver a los roles</Link>
        </p>
      </div>
      <section className="panel">
        <RoleForm action={createRoleAction} initial={initial} ownerOnly={ownerOnly} id={uuidv7()} submitLabel="Crear rol" />
      </section>
    </>
  );
}
