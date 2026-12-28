import type { CoreResult } from '../catalog/core-api';
import type { PhotoLoad, RepairPhoto, RepairPhotoListing } from './types';

/** How long before a signed address expires the gallery asks for new ones, so a photo never breaks while it is open. */
export const REFRESH_MARGIN_MS = 30_000;
/** The shortest wait between two refreshes, so a clock that is off never makes the gallery ask in a loop. */
export const MIN_REFRESH_DELAY_MS = 5_000;

/**
 * Turns the answer of `GET /repairs/{id}/photos` into what the gallery shows. A 403 means the role does not include
 * `repair.photo.view`, so the gallery is not shown at all; any other failure is explained in plain words.
 *
 * @param result - The answer of the core.
 * @returns The photos, or why there are none.
 */
export function photoLoadOf(result: CoreResult<RepairPhotoListing>): PhotoLoad {
  if (result.ok) {
    return { kind: 'ok', listing: { photos: result.data.photos, erasedAt: result.data.erasedAt ?? null } };
  }
  if (result.status === 403) {
    return { kind: 'forbidden' };
  }
  if (result.status === 503) {
    return { kind: 'error', message: 'El almacén de fotos no responde ahora. Intenta de nuevo en unos minutos.' };
  }
  if (result.status === 0) {
    return { kind: 'error', message: 'No pudimos conectar con el servidor. Revisa tu conexión e intenta de nuevo.' };
  }
  return { kind: 'error', message: 'No pudimos cargar las fotos. Intenta de nuevo.' };
}

/**
 * How long to wait before asking for new signed addresses: until the first one is about to expire.
 *
 * @param photos - The photos on screen.
 * @param now - The current time in milliseconds.
 * @returns The delay in milliseconds, or `null` when there is nothing to refresh.
 */
export function refreshDelay(photos: readonly RepairPhoto[], now: number): number | null {
  if (photos.length === 0) {
    return null;
  }
  const firstExpiry = Math.min(...photos.map((photo) => Date.parse(photo.urlExpiresAt)));
  if (!Number.isFinite(firstExpiry)) {
    return MIN_REFRESH_DELAY_MS;
  }
  return Math.max(firstExpiry - REFRESH_MARGIN_MS - now, MIN_REFRESH_DELAY_MS);
}

/**
 * Tells whether a signed address no longer works, so a click never opens a broken photo.
 *
 * @param photo - The photo.
 * @param now - The current time in milliseconds.
 * @returns `true` when the address expired or expires within the margin.
 */
export function isExpired(photo: RepairPhoto, now: number): boolean {
  const expiry = Date.parse(photo.urlExpiresAt);
  return !Number.isFinite(expiry) || expiry - REFRESH_MARGIN_MS <= now;
}
