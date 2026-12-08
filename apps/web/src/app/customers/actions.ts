'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { customerFailure, customerRequestFromForm } from '@/lib/customers/customer-form';
import { EMPTY_CUSTOMER_FORM, type CustomerFormState } from '@/lib/customers/types';
import { parseLimitCents } from '@/lib/receivables/receivables';
import { getCustomersApi } from '@/lib/server';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function field(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * Creates a customer. Without the privacy checkbox it answers at once; the core checks it again.
 *
 * @param _previous - The state of the last submit, unused.
 * @param data - The form, with `idempotencyKey`.
 * @returns The messages of the form, or a redirect to the new customer.
 */
export async function createCustomerAction(_previous: CustomerFormState, data: FormData): Promise<CustomerFormState> {
  const idempotencyKey = field(data, 'idempotencyKey');
  if (!UUID_PATTERN.test(idempotencyKey)) {
    return { ...EMPTY_CUSTOMER_FORM, message: 'Recarga la página y vuelve a intentar.' };
  }
  const privacyAccepted = data.get('privacyAccepted') === 'on';
  if (!privacyAccepted) {
    return {
      errors: { privacyAccepted: 'Lee el aviso al cliente y marca que lo aceptó; sin eso no se guarda nada.' },
      message: null,
    };
  }
  const api = await getCustomersApi();
  const result = await api.create(idempotencyKey, { ...customerRequestFromForm(data), privacyAccepted });
  if (!result.ok) {
    return customerFailure(result);
  }
  revalidatePath('/customers');
  redirect(`/customers/${result.data.id}?created=1`);
}

/**
 * Saves the changes of a customer. A stale revision answers that someone else changed it.
 *
 * @param id - The customer.
 * @param _previous - The state of the last submit, unused.
 * @param data - The form, with `expectedRevision`.
 * @returns The messages of the form, or a redirect to the saved customer.
 */
export async function updateCustomerAction(id: string, _previous: CustomerFormState, data: FormData): Promise<CustomerFormState> {
  const expectedRevision = Number.parseInt(field(data, 'expectedRevision'), 10);
  if (!UUID_PATTERN.test(id) || !Number.isSafeInteger(expectedRevision)) {
    return { ...EMPTY_CUSTOMER_FORM, message: 'Recarga la página y vuelve a intentar.' };
  }
  const api = await getCustomersApi();
  const result = await api.update(id, {
    ...customerRequestFromForm(data),
    active: data.get('active') === 'on',
    expectedRevision,
  });
  if (!result.ok) {
    return customerFailure(result);
  }
  revalidatePath('/customers');
  revalidatePath(`/customers/${id}`);
  redirect(`/customers/${id}?saved=1`);
}

/**
 * Erases the personal data of a customer. Only the owner may; the core checks it.
 *
 * @param id - The customer.
 * @param expectedRevision - The revision the page showed.
 * @returns An error to show, or a redirect to the erased customer.
 */
export async function eraseCustomerAction(id: string, expectedRevision: number): Promise<{ error: string | null }> {
  if (!UUID_PATTERN.test(id)) {
    return { error: 'Ese cliente no existe.' };
  }
  const api = await getCustomersApi();
  const result = await api.erase(id, expectedRevision);
  if (!result.ok) {
    return { error: customerFailure(result).message };
  }
  revalidatePath('/customers');
  redirect(`/customers/${id}?erased=1`);
}

/**
 * Sets what a customer may owe on credit (F2-09). Only the owner may; the core checks it again and writes it in the audit
 * log.
 *
 * @param id - The customer.
 * @param expectedRevision - The revision the page showed.
 * @param _previous - The state of the last submit, unused.
 * @param data - The form, with `creditLimit` in pesos.
 * @returns An error to show, or a redirect to the customer.
 */
export async function setCreditLimitAction(id: string, expectedRevision: number, _previous: { error: string | null }, data: FormData): Promise<{ error: string | null }> {
  const creditLimitCents = parseLimitCents(field(data, 'creditLimit'));
  if (!UUID_PATTERN.test(id) || creditLimitCents === null) {
    return { error: 'Escribe el límite en pesos, por ejemplo 5000. Con 0 el cliente no compra a crédito.' };
  }
  const api = await getCustomersApi();
  const result = await api.setCreditLimit(id, expectedRevision, creditLimitCents);
  if (!result.ok) {
    return { error: customerFailure(result).message };
  }
  revalidatePath(`/customers/${id}`);
  revalidatePath('/receivables');
  redirect(`/customers/${id}?limit=1`);
}
