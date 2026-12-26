import { useState, type FormEvent, type ReactElement } from 'react';

import type { HeldCoupon, PosApi } from '../../shared/pos-api';
import { Modal } from '../ui/Modal';

/** Longest code the cashier may type: codes have at most 24 characters, plus room for stray spaces. */
const MAX_TYPED_CODE_LENGTH = 40;

const CLAIM_FAILURE = 'No se pudo revisar el cupón. Cobra sin cupón o inténtalo de nuevo.';

/** What the coupon field needs. */
export interface CouponFieldProps {
  readonly posApi: Pick<PosApi, 'claimCoupon' | 'releaseCoupon'>;
  /** The customer of the sale, which a coupon with a limit per buyer needs. */
  readonly customerId: string | null;
  /** The coupon the sale holds, or null. */
  readonly coupon: HeldCoupon | null;
  /** Told when the sale takes a coupon or lets it go. */
  readonly onCouponChange: (coupon: HeldCoupon | null) => void;
  /** Told when the cashier is done with the coupon, so the keyboard goes back to the lookup box. */
  readonly onDone?: () => void;
}

/**
 * The coupon of the sale (F3-15, ADR 0153). The cashier opens a small dialog, types the code the customer says, and the
 * register asks the core to set a use aside. A refused coupon leaves the sale as it was, with the reason in words the
 * cashier can repeat to the customer. A dialog keeps the keyboard, so the scanner does not write in the lookup box.
 *
 * @param props - See {@link CouponFieldProps}.
 * @returns The coupon the sale holds with a way to take it off, or the button that opens the dialog.
 */
export function CouponField({ posApi, customerId, coupon, onCouponChange, onDone }: CouponFieldProps): ReactElement | null {
  const [isOpen, setIsOpen] = useState(false);
  if (posApi.claimCoupon === undefined) {
    return null;
  }
  const claimCoupon = posApi.claimCoupon;

  const remove = (): void => {
    if (coupon === null) {
      return;
    }
    onCouponChange(null);
    posApi.releaseCoupon?.(coupon.redemptionId).catch(() => undefined);
    onDone?.();
  };
  const close = (): void => {
    setIsOpen(false);
    // After the dialog is gone, so the lookup box can take the keyboard back.
    window.setTimeout(() => onDone?.());
  };

  return (
    <p className="sale-coupon" aria-label="Cupón de la venta">
      {coupon === null ? (
        <button type="button" className="button" tabIndex={-1} onClick={() => setIsOpen(true)}>
          Aplicar cupón
        </button>
      ) : (
        <>
          Cupón {coupon.code} · {coupon.name}
          {coupon.offline && <span className="sale-coupon-offline"> · aceptado sin internet</span>}{' '}
          <button type="button" className="button" tabIndex={-1} onClick={remove}>
            Quitar cupón
          </button>
        </>
      )}
      {isOpen && (
        <CouponDialog
          claim={(code) => claimCoupon({ code, ...(customerId === null ? {} : { customerId }) })}
          onHeld={(held) => {
            onCouponChange(held);
            close();
          }}
          onClose={close}
        />
      )}
    </p>
  );
}

interface CouponDialogProps {
  readonly claim: (code: string) => ReturnType<NonNullable<PosApi['claimCoupon']>>;
  readonly onHeld: (coupon: HeldCoupon) => void;
  readonly onClose: () => void;
}

/** Asks for the code; Enter applies it and Esc gives up. */
function CouponDialog({ claim, onHeld, onClose }: CouponDialogProps): ReactElement {
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);

  const apply = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (code.trim() === '' || isChecking) {
      return;
    }
    setIsChecking(true);
    setMessage(null);
    try {
      const result = await claim(code);
      if (result.status === 'held') {
        onHeld(result.coupon);
        return;
      }
      setMessage(result.message);
    } catch {
      setMessage(CLAIM_FAILURE);
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <Modal title="Cupón de la venta" className="cash" onClose={onClose}>
      <form onSubmit={(event) => void apply(event)}>
        <label className="field">
          <span>Código del cupón</span>
          <input
            className="sale-coupon-input"
            type="text"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={MAX_TYPED_CODE_LENGTH}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        {message !== null && (
          <p className="notice" role="alert">
            {message}
          </p>
        )}
        <div className="payment-actions">
          <button type="button" className="button" tabIndex={-1} onClick={onClose}>
            Cancelar <kbd>Esc</kbd>
          </button>
          <button type="submit" className="button button-primary" disabled={isChecking || code.trim() === ''}>
            {isChecking ? 'Revisando…' : 'Aplicar'} <kbd>Enter</kbd>
          </button>
        </div>
      </form>
    </Modal>
  );
}
