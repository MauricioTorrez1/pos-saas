import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Aviso de privacidad de la facturación',
  robots: { index: false, follow: false },
};

/**
 * Simplified privacy notice of the self-invoicing portal (ADR 0087, LFPDPPP). The business that sold is the one
 * responsible for the data; the owner must review this text with their accountant before publishing the portal.
 */
export default function PrivacyNoticePage() {
  return (
    <main className="home">
      <article className="home__card home__card--wide stack" aria-labelledby="notice-title">
        <h1 id="notice-title" className="home__title">
          Aviso de privacidad simplificado
        </h1>
        <p>
          <strong>Responsable.</strong> El negocio que te vendió, cuyo nombre aparece en tu ticket y en la factura, es responsable de
          los datos que escribes aquí.
        </p>
        <p>
          <strong>Datos que tratamos.</strong> Tu RFC, nombre o razón social, régimen fiscal, código postal fiscal, uso del CFDI y,
          si lo das, tu correo electrónico.
        </p>
        <p>
          <strong>Para qué.</strong> Únicamente para emitir y enviarte la factura (CFDI) de tu compra, como lo exigen el Código Fiscal
          de la Federación y el SAT. No los usamos para publicidad.
        </p>
        <p>
          <strong>Con quién se comparten.</strong> Con el proveedor autorizado de certificación (PAC) que timbra la factura y con el
          SAT, que la recibe. Con nadie más.
        </p>
        <p>
          <strong>Cuánto tiempo.</strong> El sistema guarda tu RFC con la factura durante el plazo que exige la ley fiscal (cinco años).
          El nombre, el régimen, el código postal y el correo quedan en la factura timbrada y en el PAC, no en otra base del negocio.
        </p>
        <p>
          <strong>Tus derechos (ARCO).</strong> Para acceder, rectificar, cancelar u oponerte al uso de tus datos, pide en la tienda el
          medio de contacto del responsable. Una factura ya timbrada solo se corrige cancelándola y emitiendo otra.
        </p>
        <p>
          <a href="/factura">Volver a facturar</a>
        </p>
      </article>
    </main>
  );
}
