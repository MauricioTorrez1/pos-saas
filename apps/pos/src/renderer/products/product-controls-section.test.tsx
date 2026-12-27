import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProductControls, TraceabilityApi } from '../../shared/traceability';
import { ProductControlsSection } from './ProductControlsSection';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const CONTROLS: ProductControls = {
  productId: 'p-1',
  productName: 'Paracetamol 500 mg',
  unit: 'piece',
  tracking: 'lot',
  ageRestricted: false,
  prescription: 'none',
  stockMilli: 10_000,
  lots: [{ lotId: 'lot-1', code: 'L-27', expiresOn: '2026-12-27', quantityMilli: 10_000 }],
  serialsInStock: [],
  untrackedMilli: 0,
};

function api(): Pick<TraceabilityApi, 'controlsOf' | 'setControls' | 'registerStock'> {
  return {
    controlsOf: vi.fn(async () => CONTROLS),
    setControls: vi.fn(),
    registerStock: vi.fn(),
  } as unknown as Pick<TraceabilityApi, 'controlsOf' | 'setControls' | 'registerStock'>;
}

describe('ProductControlsSection (F4-16)', () => {
  it('marks the lots by the day of the business, not by the time zone of the PC', async () => {
    // 01:40 UTC on the 28th is still the 27th in Mexico. A PC on UTC would call the lot of the 27th expired, while the
    // register still sells it today.
    vi.useFakeTimers({ now: new Date('2026-12-28T01:40:00Z'), toFake: ['Date'] });
    // The PC on UTC: the day it would read with its own clock.
    vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (this: Date) {
      return this.toISOString().slice(0, 10);
    });

    render(<ProductControlsSection api={api()} productId="p-1" unit="piece" isOwner ownerPin="" />);

    expect((await screen.findByText(/Lote L-27/u)).textContent).toContain('caduca el 2026-12-27');
  });
});
