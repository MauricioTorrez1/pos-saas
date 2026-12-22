import type { Metadata } from 'next';
import { AuthCard, AuthForm } from '@/components/auth/auth-form';
import { confirmEmailLinkAction } from '../actions';

export const metadata: Metadata = { title: 'Confirmar enlace' };
export const dynamic = 'force-dynamic';

interface ConfirmProps {
  searchParams: Promise<{ token_hash?: string | string[]; type?: string | string[] }>;
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

/**
 * Where the links of the invitation and password-reset e-mails land. It spends the single-use token only on a
 * click: mail scanners open every link, and a GET that verified it would leave the person with a dead link.
 */
export default async function ConfirmPage({ searchParams }: ConfirmProps) {
  const params = await searchParams;
  const type = first(params.type);
  const invite = type === 'invite';
  return (
    <AuthCard
      title={invite ? 'Bienvenido' : 'Elige una contraseña nueva'}
      lead={
        invite
          ? 'Te invitaron al panel del negocio. Continúa para elegir tu contraseña.'
          : 'Continúa para elegir una contraseña nueva para tu cuenta.'
      }
    >
      <AuthForm action={confirmEmailLinkAction} submitLabel="Continuar">
        <input type="hidden" name="type" value={type} />
        <input type="hidden" name="tokenHash" value={first(params.token_hash)} />
      </AuthForm>
    </AuthCard>
  );
}
