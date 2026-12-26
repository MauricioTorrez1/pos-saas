import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ClaimCouponRequest, ClaimCouponResult, HeldCoupon } from '../../shared/pos-api';
import { CouponField } from './CouponField';

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

const HELD: HeldCoupon = {
  redemptionId: '0194f000-0000-7000-8000-00000000d001',
  code: 'VERANO10',
  name: 'Verano 10%',
  rules: [],
  unlockedRuleIds: [],
  offline: false,
};

/** The field with the state the sale screen keeps. */
function Harness({ claim, release }: { claim: (request: ClaimCouponRequest) => Promise<ClaimCouponResult>; release: (id: string) => Promise<void> }): ReactElement {
  const [coupon, setCoupon] = useState<HeldCoupon | null>(null);
  return <CouponField posApi={{ claimCoupon: claim, releaseCoupon: release }} customerId={null} coupon={coupon} onCouponChange={setCoupon} />;
}

describe('CouponField (F3-15)', () => {
  it('holds the coupon the cashier typed and gives it back when it is taken off', async () => {
    const claim = vi.fn(async (): Promise<ClaimCouponResult> => ({ status: 'held', coupon: HELD }));
    const release = vi.fn(async () => undefined);
    render(<Harness claim={claim} release={release} />);

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar cupón' }));
    fireEvent.change(screen.getByLabelText('Código del cupón'), { target: { value: 'verano10' } });
    fireEvent.click(screen.getByRole('button', { name: /^Aplicar\s*Enter$/ }));

    expect(await screen.findByText(/Cupón VERANO10 · Verano 10%/)).toBeTruthy();
    expect(claim).toHaveBeenCalledWith({ code: 'verano10' });
    expect(screen.queryByLabelText('Código del cupón')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar cupón' }));
    await waitFor(() => expect(release).toHaveBeenCalledWith(HELD.redemptionId));
    expect(screen.getByRole('button', { name: 'Aplicar cupón' })).toBeTruthy();
  });

  it('shows why a coupon was refused and keeps the sale without one', async () => {
    const message = 'Sin internet no se puede usar un cupón de un solo uso. Cobra sin cupón o espera a que vuelva la conexión.';
    render(<Harness claim={async () => ({ status: 'refused', reason: 'offline_single_use', message })} release={async () => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar cupón' }));
    fireEvent.change(screen.getByLabelText('Código del cupón'), { target: { value: 'REGALO' } });
    fireEvent.click(screen.getByRole('button', { name: /^Aplicar\s*Enter$/ }));

    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByRole('button', { name: 'Quitar cupón' })).toBeNull();
  });

  it('is not shown by a register that cannot claim coupons', () => {
    const { container } = render(<CouponField posApi={{}} customerId={null} coupon={null} onCouponChange={() => undefined} />);

    expect(container.innerHTML).toBe('');
  });
});
