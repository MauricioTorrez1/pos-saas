import type { Metadata } from 'next';
import { CreditNoteLists, InvoiceList } from '@/components/invoicing/invoice-list';
import { InvoicingSettingsForm } from '@/components/invoicing/invoicing-settings-form';
import { PaymentList } from '@/components/invoicing/payment-forms';
import { cfdiFailureMessage, paymentFailureMessage, settingsFailureMessage } from '@/lib/invoicing/messages';
import { getInvoicingApi, getMe } from '@/lib/server';
import { cancellationAction, creditNoteAction, replaceInvoiceAction } from './cfdi-actions';
import { registerPaymentAction } from './payment-actions';
import { settingsAction } from './settings-actions';

export const metadata: Metadata = { title: 'Facturas' };
export const dynamic = 'force-dynamic';

/**
 * Individual invoices, their cancellation, the credit notes of returns (RF-037, RF-038, ADR 0082) and the invoicing
 * settings (ADR 0093), and the payments of invoices paid later with their complements (RF-058, ADR 0094). The proxy lets
 * in the owner and the manager; only the owner sees the cancel and replace forms, and the core checks it again.
 */
export default async function InvoicesPage() {
  const [api, me] = await Promise.all([getInvoicingApi(), getMe()]);
  const [invoices, candidates, recent, settings, payments] = await Promise.all([
    api.listInvoices(),
    api.creditNoteCandidates(),
    api.recentCreditNotes(),
    api.getSettings(),
    api.listPayments(),
  ]);
  const isOwner = me.status === 'ok' && me.role === 'owner';
  const creditFailure = !candidates.ok ? candidates : !recent.ok ? recent : null;
  return (
    <>
      <div className="shell__heading">
        <h1>Facturas</h1>
        <p>
          Cancelar una factura la deja en el historial: nada se borra. Si el cliente debe aceptarla, queda en espera
          hasta que responda o pasen 72 horas; usa «Consultar cancelación» para ver si ya respondió.
        </p>
      </div>
      <section className="panel stack" aria-labelledby="invoices-title">
        <h2 id="invoices-title">Facturas recientes</h2>
        {invoices.ok ? (
          <InvoiceList
            invoices={invoices.data}
            mayCancel={isOwner}
            cancelAction={cancellationAction}
            replaceAction={replaceInvoiceAction}
            paymentAction={registerPaymentAction}
          />
        ) : (
          <p className="notice notice--danger">{cfdiFailureMessage(invoices)}</p>
        )}
      </section>
      <section className="panel stack" aria-labelledby="payments-title">
        <h2 id="payments-title">Pagos de facturas a crédito</h2>
        <p>
          Una factura a crédito (PPD) se paga después: cada pago recibido lleva su complemento de pago. Regístralo desde
          la factura en «Registrar pago».
        </p>
        {payments.ok ? (
          <PaymentList payments={payments.data} mayCancel={isOwner} cancelAction={cancellationAction} />
        ) : (
          <p className="notice notice--danger">{paymentFailureMessage(payments)}</p>
        )}
      </section>
      <section className="panel stack" aria-labelledby="credit-notes-title">
        <h2 id="credit-notes-title">Notas de crédito</h2>
        {creditFailure ? (
          <p className="notice notice--danger">{cfdiFailureMessage(creditFailure)}</p>
        ) : (
          <CreditNoteLists
            candidates={candidates.ok ? candidates.data : []}
            recent={recent.ok ? recent.data : []}
            issueAction={creditNoteAction}
          />
        )}
      </section>
      <section className="panel stack" aria-labelledby="settings-title">
        <h2 id="settings-title">Ajustes de facturación</h2>
        {settings.ok ? (
          <InvoicingSettingsForm policy={settings.data.saleInGlobalPolicy} mayChange={isOwner} action={settingsAction} />
        ) : (
          <p className="notice notice--danger">{settingsFailureMessage(settings)}</p>
        )}
      </section>
    </>
  );
}
