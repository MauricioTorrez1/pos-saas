import type { Metadata } from 'next';
import { CustomerForm } from '@/components/customers/customer-form';
import { uuidv7 } from '@/lib/uuid7';
import { createCustomerAction } from '../actions';

export const metadata: Metadata = { title: 'Nuevo cliente' };
export const dynamic = 'force-dynamic';

/** Creates a customer. The key rendered here makes a double submit create one customer only. */
export default function NewCustomerPage() {
  return (
    <>
      <div className="shell__heading">
        <h1>Nuevo cliente</h1>
        <p>Solo el nombre es obligatorio. Lee el aviso de privacidad al cliente antes de guardar.</p>
      </div>
      <section className="panel">
        <CustomerForm action={createCustomerAction} idempotencyKey={uuidv7()} />
      </section>
    </>
  );
}
