'use server';

import { revalidatePath } from 'next/cache';
import { parsePercentToBasisPoints } from '@/lib/analytics/margin';
import { createPricingSettingsApi } from '@/lib/analytics/pricing-settings-api';
import type { MarginActionState } from '@/lib/analytics/margin-state';
import { getConfig, requireSession } from '@/lib/server';

/**
 * Saves the owner's minimum margin in the core (ADR 0136), so every combo of «Análisis» respects it. Only the owner
 * holds `pricing.settings`; the core answers 403 to anyone else and audits each change.
 *
 * Fields: `minMargin`, a percentage between 0 and 90 with up to two decimals.
 */
export async function marginAction(_previous: MarginActionState, data: FormData): Promise<MarginActionState> {
  const raw = data.get('minMargin');
  const basisPoints = typeof raw === 'string' ? parsePercentToBasisPoints(raw) : null;
  if (basisPoints === null) {
    return { saved: null, error: 'Escribe un porcentaje entre 0 y 90, con dos decimales como máximo (por ejemplo 15 o 17.5).' };
  }
  const session = await requireSession();
  const saved = await createPricingSettingsApi(getConfig(), session.accessToken).change(basisPoints);
  if (!saved.ok) {
    return {
      saved: null,
      error:
        saved.status === 403
          ? 'Solo el dueño puede cambiar el margen mínimo.'
          : 'No se pudo guardar el margen. Intenta de nuevo en un momento.',
    };
  }
  revalidatePath('/analytics');
  return { saved: saved.data.minMarginBasisPoints, error: null };
}
