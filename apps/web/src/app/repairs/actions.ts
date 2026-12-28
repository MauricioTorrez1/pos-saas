'use server';

import { photoLoadOf } from '@/lib/repairs/repairs';
import type { PhotoLoad } from '@/lib/repairs/types';
import { getRepairsApi } from '@/lib/server';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Asks the core for new signed addresses of the photos of an order, when the old ones are about to expire. Nothing is
 * cached: every call signs again, and the core decides whether the role may see them.
 *
 * @param orderId - The repair order.
 * @returns The photos with fresh addresses, or why there are none.
 */
export async function refreshPhotosAction(orderId: string): Promise<PhotoLoad> {
  if (!UUID_PATTERN.test(orderId)) {
    return { kind: 'error', message: 'No pudimos cargar las fotos. Recarga la página.' };
  }
  const api = await getRepairsApi();
  return photoLoadOf(await api.photos(orderId));
}
