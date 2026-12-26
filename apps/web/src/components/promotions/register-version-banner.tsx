/** The first register version that understands promotion rules (F3-10, ADR 0141). */
export const MIN_REGISTER_VERSION = '0.2.43';

/**
 * Warns the owner that a register older than {@link MIN_REGISTER_VERSION} stops syncing when it receives the first
 * rule: its pull halts on an entity type it does not know (ADR 0048). The panel cannot see the registers' versions, so
 * the warning always shows.
 */
export function RegisterVersionBanner() {
  return (
    <p className="notice" role="note" data-testid="register-version-banner">
      <strong>Antes de tu primera promoción, actualiza todas las cajas a la versión {MIN_REGISTER_VERSION} o más nueva.</strong> Una caja
      más vieja deja de recibir cambios del catálogo en cuanto recibe una promoción. Cada caja muestra su versión al pie de
      su lista de atajos de teclado.
    </p>
  );
}
