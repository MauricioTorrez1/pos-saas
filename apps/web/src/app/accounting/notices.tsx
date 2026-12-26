import { failureText } from '@/lib/accounting/accounting';

/**
 * Shows what the last action did: a success sentence, or why it failed.
 *
 * @param props.ok - The success sentence, or `null`.
 * @param props.failed - The `failed` search parameter.
 * @param props.problem - A problem of the form, already in Spanish.
 */
export function Notices({ ok, failed, problem }: { ok?: string | null; failed?: string; problem?: string }) {
  return (
    <>
      {ok && (
        <p className="notice notice--ok" role="status">
          {ok}
        </p>
      )}
      {(failed || problem) && (
        <p className="notice notice--danger" role="alert">
          {problem ?? failureText(failed)}
        </p>
      )}
    </>
  );
}
