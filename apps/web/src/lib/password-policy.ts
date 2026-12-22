/** The policy Terraform sets in Supabase (ADR 0118): 12 or more characters with all four kinds. */
export const MIN_PASSWORD_LENGTH = 12;

/** Supabase rejects longer ones (bcrypt reads at most 72 bytes). */
export const MAX_PASSWORD_LENGTH = 72;

/** Why a password breaks the policy, or `null` when it meets it. */
export type PasswordProblem = 'too_short' | 'too_long' | 'missing_lowercase' | 'missing_uppercase' | 'missing_digit' | 'missing_symbol';

/**
 * Checks a new password against the same rules Supabase applies, so the form can say what is wrong before
 * the call. Supabase still enforces them; this only gives a clearer message.
 *
 * @param password - The new password.
 * @returns The first rule it breaks, or `null`.
 */
export function passwordProblem(password: string): PasswordProblem | null {
  if ([...password].length < MIN_PASSWORD_LENGTH) {
    return 'too_short';
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_LENGTH) {
    return 'too_long';
  }
  if (!/[a-z]/.test(password)) {
    return 'missing_lowercase';
  }
  if (!/[A-Z]/.test(password)) {
    return 'missing_uppercase';
  }
  if (!/\d/.test(password)) {
    return 'missing_digit';
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'missing_symbol';
  }
  return null;
}

/** Spanish text of each problem, for the form. */
export const PASSWORD_PROBLEM_TEXT: Record<PasswordProblem, string> = {
  too_short: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.`,
  too_long: `La contraseña es demasiado larga (máximo ${MAX_PASSWORD_LENGTH} caracteres sin acentos).`,
  missing_lowercase: 'Agrega al menos una letra minúscula.',
  missing_uppercase: 'Agrega al menos una letra mayúscula.',
  missing_digit: 'Agrega al menos un número.',
  missing_symbol: 'Agrega al menos un símbolo, como ! ? # o %.',
};
