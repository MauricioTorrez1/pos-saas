import { SupabaseAuthError } from './supabase-auth';

/** What an authentication form shows after a submit. */
export interface AuthFormState {
  message: string | null;
  severity: 'ok' | 'warn' | 'danger';
}

/** State of a form that was never submitted. */
export const EMPTY_AUTH_FORM: AuthFormState = { message: null, severity: 'warn' };

const BY_CODE: Record<string, string> = {
  // The same text for a wrong password and an unknown address, so the form does not tell which accounts exist.
  invalid_credentials: 'El correo o la contraseña no son correctos.',
  email_not_confirmed: 'Tu correo aún no está confirmado. Abre el enlace de tu invitación.',
  captcha_failed: 'No pudimos comprobar que eres una persona. Inténtalo de nuevo.',
  over_request_rate_limit: 'Demasiados intentos. Espera unos minutos y vuelve a intentarlo.',
  over_email_send_rate_limit: 'Ya enviamos un correo hace poco. Espera unos minutos antes de pedir otro.',
  mfa_verification_failed: 'El código no es correcto o ya venció. Escribe el que muestra tu app ahora.',
  mfa_challenge_expired: 'El código tardó demasiado. Escribe el que muestra tu app ahora.',
  weak_password: 'La contraseña no cumple las reglas: 12 caracteres o más, con minúsculas, mayúsculas, números y símbolos.',
  same_password: 'La contraseña nueva debe ser distinta de la anterior.',
  insufficient_aal: 'Confirma tu código de verificación antes de cambiar la contraseña.',
  reauthentication_needed: 'Por seguridad, cierra sesión y vuelve a entrar antes de cambiar la contraseña.',
  otp_expired: 'El enlace ya venció o ya se usó. Pide uno nuevo.',
  user_banned: 'Tu cuenta está desactivada. Habla con el dueño del negocio.',
};

/**
 * Turns a failed call to Supabase Auth into a notice in Spanish.
 *
 * Unknown errors give a generic text: the code of Supabase never reaches the screen as is.
 *
 * @param error - Whatever the call threw.
 */
export function authErrorState(error: unknown): AuthFormState {
  if (error instanceof SupabaseAuthError) {
    const text = BY_CODE[error.code];
    if (text) {
      return { message: text, severity: 'danger' };
    }
    if (error.status === 429) {
      return { message: BY_CODE.over_request_rate_limit ?? '', severity: 'danger' };
    }
    if (error.status === 403) {
      // The token hook refuses an account without a link to an active user (ADR 0118).
      return { message: 'Tu cuenta no está activa en ningún negocio. Habla con el dueño.', severity: 'danger' };
    }
  }
  return { message: 'El servicio de inicio de sesión no responde. Inténtalo en unos minutos.', severity: 'danger' };
}

/**
 * Builds a notice for a field the user filled in wrong, before calling Supabase.
 *
 * @param text - What to fix, in Spanish.
 */
export function invalidInput(text: string): AuthFormState {
  return { message: text, severity: 'danger' };
}
