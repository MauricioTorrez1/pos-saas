'use server';

import { CouponError, parseCoupon } from '@pos-saas/promotions';
import { revalidatePath } from 'next/cache';
import { couponFailureErrors, couponMessageForCode, type CouponErrors } from '@/lib/promotions/coupon-form';
import { getCouponsApi } from '@/lib/server';

/** What a save answers to the form. */
export type CouponSaveOutcome = { ok: true; id: string } | { ok: false; errors: CouponErrors };

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COUPONS_PATH = '/promotions/coupons';

/** Checks the definition again on the server: the browser could have sent anything. */
function checked(definition: unknown): { ok: true; definition: unknown } | { ok: false; errors: CouponErrors } {
  try {
    return { ok: true, definition: parseCoupon(definition) };
  } catch (error) {
    if (error instanceof CouponError) {
      const { field, message } = couponMessageForCode(error.code);
      return { ok: false, errors: { [field]: message } };
    }
    throw error;
  }
}

/**
 * Creates a coupon (F3-15, ADR 0153). The page renders its UUIDv7, which the core takes as the idempotency key, so a
 * double click never creates two coupons.
 *
 * @param id - The UUIDv7 of the new coupon.
 * @param definition - The definition the form built.
 */
export async function createCouponAction(id: string, definition: unknown): Promise<CouponSaveOutcome> {
  if (!UUID_V7.test(id)) {
    return { ok: false, errors: { form: 'Recarga la página y vuelve a intentarlo.' } };
  }
  const valid = checked(definition);
  if (!valid.ok) {
    return valid;
  }
  const result = await (await getCouponsApi()).create(id, valid.definition);
  if (!result.ok) {
    return { ok: false, errors: couponFailureErrors(result) };
  }
  revalidatePath(COUPONS_PATH);
  return { ok: true, id: result.data.id };
}

/**
 * Pauses or resumes a coupon: the same definition with `active` changed, over the revision the list showed. A paused
 * coupon is refused at every register from its next claim on.
 *
 * @param id - The coupon.
 * @param revision - The revision the list showed.
 * @param active - `false` to pause, `true` to resume.
 * @returns The sentence to show when it fails.
 */
export async function setCouponActiveAction(id: string, revision: number, active: boolean): Promise<{ error: string | null }> {
  const api = await getCouponsApi();
  const listed = await api.list();
  if (!listed.ok) {
    return { error: Object.values(couponFailureErrors(listed))[0] ?? 'No se pudo cambiar el cupón.' };
  }
  const coupon = listed.data.find((candidate) => candidate.id === id);
  if (!coupon) {
    return { error: 'Este cupón ya no existe; quizá alguien lo archivó.' };
  }
  if (coupon.revision !== revision) {
    return { error: 'Alguien cambió este cupón mientras lo veías. Recarga la página para ver cómo quedó.' };
  }
  const valid = checked({ ...(coupon.definition as Record<string, unknown>), active });
  if (!valid.ok) {
    return { error: 'Este panel aún no puede cambiar este cupón.' };
  }
  const result = await api.update(id, revision, valid.definition);
  if (!result.ok) {
    return { error: Object.values(couponFailureErrors(result))[0] ?? 'No se pudo cambiar el cupón.' };
  }
  revalidatePath(COUPONS_PATH);
  return { error: null };
}

/**
 * Archives a coupon: no register can use it again, and the sales that used it keep it.
 *
 * @param id - The coupon.
 * @returns The sentence to show when it fails.
 */
export async function archiveCouponAction(id: string): Promise<{ error: string | null }> {
  const result = await (await getCouponsApi()).remove(id);
  if (!result.ok) {
    return { error: Object.values(couponFailureErrors(result))[0] ?? 'No se pudo archivar el cupón.' };
  }
  revalidatePath(COUPONS_PATH);
  return { error: null };
}
