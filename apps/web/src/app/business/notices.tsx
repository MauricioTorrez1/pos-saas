/** What a failed change of the modules or the tables says. */
const FAILURES: Readonly<Record<string, string>> = {
  invalid: 'Revisa los datos: el nombre va de 1 a 40 caracteres, de 1 a 30 lugares, y no puede haber dos mesas con el mismo nombre o en la misma casilla.',
  forbidden: 'Solo el dueño cambia los módulos y las mesas.',
  plan: 'Tu plan no incluye ese módulo. Revisa los planes para encenderlo.',
  offline: 'No pudimos hablar con el servidor. Intenta de nuevo en un momento.',
  failed: 'No se pudo guardar. Intenta de nuevo.',
};

/** Shows whether the last change was saved. */
export function Notices({ saved, failed }: { saved?: string; failed?: string }) {
  return (
    <>
      {saved && (
        <p className="notice notice--ok" role="status">
          Guardado. Las cajas lo reciben en su siguiente sincronización.
        </p>
      )}
      {failed && (
        <p className="notice notice--danger" role="alert">
          {FAILURES[failed] ?? FAILURES.failed}
        </p>
      )}
    </>
  );
}
