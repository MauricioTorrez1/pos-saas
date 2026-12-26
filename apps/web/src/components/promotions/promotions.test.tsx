// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_RULE_FORM, type PickedProduct } from '@/lib/promotions/rule-form';
import type { SaveOutcome } from '@/app/promotions/actions';
import { RegisterVersionBanner } from './register-version-banner';
import { RuleForm } from './rule-form';
import { RuleRowActions } from './rule-row-actions';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  push.mockReset();
});

const HAMMER: PickedProduct = { id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a01', name: 'Martillo', unitPrice: '150.0000', unit: 'piece' };

function renderForm(save = vi.fn(async (_definition: unknown): Promise<SaveOutcome> => ({ ok: true, id: 'x' }))) {
  const search = vi.fn(async () => ({ products: [HAMMER], error: null }));
  render(<RuleForm initial={EMPTY_RULE_FORM} today="2027-06-15" others={[]} save={save} search={search} submitLabel="Crear promoción" doneHref="/promotions?saved=1" />);
  return { save, search };
}

async function pickHammer() {
  fireEvent.change(screen.getByLabelText('Buscar productos'), { target: { value: 'martillo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Agregar Martillo' }));
}

// The first render of the form loads the evaluator and React DOM; a busy runner needs more than the default 5 s.
describe('RuleForm', { timeout: 20_000 }, () => {
  it('shows the price of the sample as the owner types, and saves a definition without JSON', async () => {
    const { save } = renderForm();
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Martillos al 15%' } });
    fireEvent.change(screen.getByLabelText('Descuento (%)'), { target: { value: '15' } });
    await pickHammer();

    const preview = await screen.findByTestId('rule-preview');
    expect(preview.textContent).toContain('$150.00');
    expect(preview.textContent).toContain('$127.50');
    expect(preview.textContent).toContain('Ahorra $22.50');

    fireEvent.click(screen.getByRole('button', { name: 'Crear promoción' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/promotions?saved=1'));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ target: { kind: 'products', productIds: [HAMMER.id] }, action: { type: 'percent_off', percentBp: 1500 } }));
  });

  it('keeps the owner on the form with the message of the core next to its field', async () => {
    const save = vi.fn(async (_definition: unknown): Promise<SaveOutcome> => ({ ok: false, errors: { priority: 'La prioridad es un número entero del 0 al 1000.' } }));
    renderForm(save);
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Martillos' } });
    fireEvent.click(screen.getByLabelText(/Precio especial/));
    fireEvent.change(screen.getByLabelText('Precio especial con IVA ($)'), { target: { value: '99.90' } });
    await pickHammer();
    fireEvent.click(screen.getByRole('button', { name: 'Crear promoción' }));
    expect(await screen.findByText('La prioridad es un número entero del 0 al 1000.')).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it('does not call the core while a field is wrong', async () => {
    const { save } = renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Crear promoción' }));
    expect(await screen.findByText(/Escribe un nombre/)).toBeTruthy();
    expect(screen.getByText('Busca y agrega al menos un producto.')).toBeTruthy();
    expect(screen.getByText(/porcentaje del 0.01 al 100/)).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it('asks for codes and a sample product when the rule is for brands', () => {
    renderForm();
    fireEvent.click(screen.getByLabelText(/Marcas/));
    expect(screen.getByRole('textbox', { name: 'Marcas' })).toBeTruthy();
    expect(screen.getByLabelText('Producto de ejemplo')).toBeTruthy();
  });
});

describe('RuleRowActions', () => {
  it('pauses, and archives only after asking', async () => {
    const setActive = vi.fn(async () => ({ error: null }));
    const archive = vi.fn(async () => ({ error: 'Esta promoción ya no existe; quizá alguien la archivó.' }));
    render(<RuleRowActions id="r" name="Martillos" editable toggle="pause" setActive={setActive} archive={archive} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pausar Martillos' }));
    await waitFor(() => expect(setActive).toHaveBeenCalledWith(false));
    const archiveButton = screen.getByRole('button', { name: 'Archivar Martillos' }) as HTMLButtonElement;
    await waitFor(() => expect(archiveButton.disabled).toBe(false));

    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    window.confirm = confirm;
    fireEvent.click(screen.getByRole('button', { name: 'Archivar Martillos' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(archive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Archivar Martillos' }));
    await waitFor(() => expect(archive).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('offers only archiving for a rule this panel cannot edit', () => {
    render(<RuleRowActions id="r" name="3x2" editable={false} toggle="pause" setActive={vi.fn()} archive={vi.fn()} />);
    expect(screen.queryByText('Editar')).toBeNull();
    expect(screen.queryByText('Pausar')).toBeNull();
    expect(screen.getByRole('button', { name: 'Archivar 3x2' })).toBeTruthy();
  });
});

describe('RegisterVersionBanner', () => {
  it('names the first register version that understands promotions', () => {
    render(<RegisterVersionBanner />);
    expect(screen.getByTestId('register-version-banner').textContent).toContain('0.2.44');
  });
});
