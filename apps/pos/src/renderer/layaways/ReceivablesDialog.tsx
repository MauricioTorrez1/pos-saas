import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import type { AccountsApi, AgingReport } from '../../shared/accounts';
import { Modal } from '../ui/Modal';

interface ReceivablesDialogProps {
  readonly api: AccountsApi;
  readonly onClose: () => void;
}

/**
 * What the customers owe, by age (F2-10): 0–30, 31–60, 61–90 and more than 90 days, with the customers over their
 * limit marked. It reads the copy of the accounts this register has.
 *
 * @param props.api the bridge of the accounts
 * @param props.onClose closes the dialog
 * @returns the dialog
 */
export function ReceivablesDialog({ api, onClose }: ReceivablesDialogProps): ReactElement {
  const [report, setReport] = useState<AgingReport | null>(null);

  useEffect(() => {
    let isCurrent = true;
    api
      .aging()
      .then((found) => isCurrent && setReport(found))
      .catch(() => isCurrent && setReport({ asOf: '', rows: [], totals: { upTo30Cents: 0, upTo60Cents: 0, upTo90Cents: 0, over90Cents: 0 } }));
    return () => {
      isCurrent = false;
    };
  }, [api]);

  return (
    <Modal title="Por cobrar" className="customers" onClose={onClose}>
      {report === null ? (
        <p className="empty">Cargando…</p>
      ) : report.rows.length === 0 ? (
        <p className="empty">Nadie debe nada.</p>
      ) : (
        <table className="customer-history" aria-label="Antigüedad de saldos">
          <thead>
            <tr>
              <th>Cliente</th>
              <th>0 a 30</th>
              <th>31 a 60</th>
              <th>61 a 90</th>
              <th>Más de 90</th>
              <th>Saldo</th>
              <th>Límite</th>
            </tr>
          </thead>
          <tbody>
            {report.rows.map((row) => (
              <tr key={row.customerId} data-over-limit={row.overLimit || undefined}>
                <td>
                  {row.name}
                  {row.overLimit && <span className="customer-badge"> · Pasa su límite</span>}
                </td>
                <td>{formatCents(row.buckets.upTo30Cents)}</td>
                <td>{formatCents(row.buckets.upTo60Cents)}</td>
                <td>{formatCents(row.buckets.upTo90Cents)}</td>
                <td>{formatCents(row.buckets.over90Cents)}</td>
                <td>
                  <strong>{formatCents(row.balanceCents)}</strong>
                </td>
                <td>{formatCents(row.creditLimitCents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td>{formatCents(report.totals.upTo30Cents)}</td>
              <td>{formatCents(report.totals.upTo60Cents)}</td>
              <td>{formatCents(report.totals.upTo90Cents)}</td>
              <td>{formatCents(report.totals.over90Cents)}</td>
              <td>
                <strong>
                  {formatCents(report.totals.upTo30Cents + report.totals.upTo60Cents + report.totals.upTo90Cents + report.totals.over90Cents)}
                </strong>
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      )}
      <div className="order-actions">
        <button type="button" className="button" onClick={onClose}>
          Cerrar <kbd>Esc</kbd>
        </button>
      </div>
    </Modal>
  );
}
