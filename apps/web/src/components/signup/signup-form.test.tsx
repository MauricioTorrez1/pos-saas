// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignupForm, type SignupActions } from './signup-form';

afterEach(cleanup);

const SIGNUP_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c99';
const solve = async () => '0';

function actions(overrides: Partial<SignupActions> = {}): SignupActions {
  return {
    requestChallenge: vi.fn(async () => ({ ok: true as const, value: { challenge: 'c', bits: 0 } })),
    signUp: vi.fn(async () => ({ ok: true as const, value: { tenantId: SIGNUP_ID, slug: 'heladeria-rosa', replayed: false } })),
    ...overrides,
  };
}

function fill(): void {
  fireEvent.change(screen.getByLabelText('Tu nombre'), { target: { value: 'Rosa Torres' } });
  fireEvent.change(screen.getByLabelText('Tu correo'), { target: { value: 'rosa@example.com' } });
  fireEvent.change(screen.getByLabelText('Nombre del negocio'), { target: { value: 'Heladería Rosa' } });
  fireEvent.click(screen.getByLabelText(/Heladería o nevería/u));
}

describe('SignupForm', () => {
  it('suggests the address from the name, solves the challenge and says to check the e-mail', async () => {
    const fake = actions();
    render(<SignupForm actions={fake} idempotencyKey={SIGNUP_ID} solve={solve} />);

    fill();
    expect((screen.getByLabelText('Dirección corta') as HTMLInputElement).value).toBe('heladeria-rosa');
    fireEvent.click(screen.getByRole('button', { name: 'Crear mi negocio' }));

    expect(await screen.findByText('¡Listo! Tu negocio ya existe')).toBeTruthy();
    expect(screen.getByText('rosa@example.com')).toBeTruthy();
    expect(screen.getByText(/app de autenticación/u)).toBeTruthy();
    expect(fake.signUp).toHaveBeenCalledWith(
      SIGNUP_ID,
      expect.objectContaining({ slug: 'heladeria-rosa', businessType: 'ice_cream' }),
      '',
      { challenge: 'c', solution: '0' },
    );
  });

  it('keeps an address the visitor typed when the name changes', () => {
    render(<SignupForm actions={actions()} idempotencyKey={SIGNUP_ID} solve={solve} />);

    fireEvent.change(screen.getByLabelText('Dirección corta'), { target: { value: 'mi-nieve' } });
    fireEvent.change(screen.getByLabelText('Nombre del negocio'), { target: { value: 'Otra cosa' } });

    expect((screen.getByLabelText('Dirección corta') as HTMLInputElement).value).toBe('mi-nieve');
  });

  it('checks the form before asking for a challenge', async () => {
    const fake = actions();
    render(<SignupForm actions={fake} idempotencyKey={SIGNUP_ID} solve={solve} />);

    fireEvent.click(screen.getByRole('button', { name: 'Crear mi negocio' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Escribe tu nombre (hasta 80 letras).');
    expect(fake.requestChallenge).not.toHaveBeenCalled();
  });

  it('says in Spanish that the address is taken', async () => {
    const fake = actions({
      signUp: vi.fn(async () => ({ ok: false as const, problem: { code: 'slug_taken', fieldErrors: [], providerMessage: null } })),
    });
    render(<SignupForm actions={fake} idempotencyKey={SIGNUP_ID} solve={solve} />);

    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Crear mi negocio' }));

    expect((await screen.findByRole('alert')).textContent).toBe('Otro negocio ya usa esa dirección. Elige otra.');
  });
});
