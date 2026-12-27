import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_KEYMAP, comboLabel, type KeyAction } from '../../shared/register-tools';
import { CompactNotice } from '../ui/CompactNotice';
import { buildMenuSlots, MENU_ENTRIES } from './menu-groups';
import { RegisterMenuBar } from './RegisterMenuBar';

afterEach(cleanup);

const keyLabel = (action: KeyAction): string => comboLabel(DEFAULT_KEYMAP[action]);

describe('the menus of the top bar (E1-67)', () => {
  it('groups what the owner has into sale, customers, inventory, cash, owner and exit', () => {
    const slots = buildMenuSlots(() => true);

    expect(slots.map((slot) => (slot.kind === 'menu' ? `${slot.label}: ${slot.entries.map((entry) => entry.label).join(', ')}` : slot.entry.label))).toEqual([
      'Venta: Ventas, Devolución, Cotizaciones, Apartados, Reparaciones, Mesas',
      'Clientes: Clientes, Por cobrar, Club de maestros',
      'Inventario: Faltantes, Pedido a proveedor, Productos sin costo, Recibir mercancía, Traspasos',
      'Caja',
      'Dueño: Administración, Resumen, Ajustes, Apariencia',
      'Salir',
    ]);
  });

  it('turns a menu of one entry into a plain button and leaves out empty menus', () => {
    const cashierHas = new Set<KeyAction>(['returns', 'customers', 'cash', 'signOut']);
    const slots = buildMenuSlots((action) => cashierHas.has(action));

    expect(slots).toEqual([
      { kind: 'button', group: 'sale', entry: MENU_ENTRIES.find((entry) => entry.action === 'returns') },
      { kind: 'button', group: 'customers', entry: MENU_ENTRIES.find((entry) => entry.action === 'customers') },
      { kind: 'button', group: 'cash', entry: MENU_ENTRIES.find((entry) => entry.action === 'cash') },
      { kind: 'button', group: 'exit', entry: MENU_ENTRIES.find((entry) => entry.action === 'signOut') },
    ]);
  });

  it('lists every entry once, and each one has a key of its own', () => {
    const actions = MENU_ENTRIES.map((entry) => entry.action);

    expect(new Set(actions).size).toBe(actions.length);
    expect(new Set(actions.map((action) => DEFAULT_KEYMAP[action])).size).toBe(actions.length);
  });

  function renderBar(): { onChoose: ReturnType<typeof vi.fn<(action: KeyAction) => void>>; onDismiss: ReturnType<typeof vi.fn<() => void>> } {
    const onChoose = vi.fn<(action: KeyAction) => void>();
    const onDismiss = vi.fn<() => void>();
    render(<RegisterMenuBar slots={buildMenuSlots(() => true)} keyLabel={keyLabel} onChoose={onChoose} onDismiss={onDismiss} />);
    return { onChoose, onDismiss };
  }

  it('shows the key of each entry and runs the one chosen with a click', () => {
    const { onChoose } = renderBar();

    fireEvent.click(screen.getByRole('button', { name: 'Venta' }));
    const menu = screen.getByRole('menu', { name: 'Venta' });
    expect(within(menu).getByRole('menuitem', { name: 'Ventas Mayús F4' })).toBeDefined();
    expect(within(menu).getByRole('menuitem', { name: 'Apartados Mayús F6' })).toBeDefined();
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Cotizaciones/ }));

    expect(onChoose).toHaveBeenCalledExactlyOnceWith('quotes');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('moves with the arrows, Home and End, jumps to the next menu, and closes with Esc', () => {
    const { onChoose, onDismiss } = renderBar();
    const trigger = screen.getByRole('button', { name: 'Dueño' });

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu', { name: 'Dueño' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.textContent).toContain('Administración');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('Resumen');
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement?.textContent).toContain('Apariencia');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toContain('Administración');
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement?.textContent).toContain('Apariencia');

    fireEvent.keyDown(menu, { key: 'ArrowRight' });
    expect(screen.getByRole('menu', { name: 'Venta' })).toBeDefined();
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Venta' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('menu', { name: 'Dueño' })).toBeDefined();

    fireEvent.keyDown(screen.getByRole('menu', { name: 'Dueño' }), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('closes when the person clicks outside', () => {
    const { onDismiss } = renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'Inventario' }));

    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole('menu')).toBeNull();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('runs a plain button at once', () => {
    const { onChoose } = renderBar();

    fireEvent.click(screen.getByRole('button', { name: 'Caja F3' }));

    expect(onChoose).toHaveBeenCalledExactlyOnceWith('cash');
  });
});

describe('the compact notice (E1-67)', () => {
  it('keeps the details behind «ver más» and can be closed when it is not critical', () => {
    const onDismiss = vi.fn<() => void>();
    render(<CompactNotice tone="warning" label="Retiro sugerido" text="Hay mucho efectivo." details="Haz un retiro parcial." onDismiss={onDismiss} />);
    const notice = screen.getByRole('status', { name: 'Retiro sugerido' });

    expect(within(notice).getByText('Haz un retiro parcial.', { exact: false }).hidden).toBe(true);
    fireEvent.click(within(notice).getByRole('button', { name: 'ver más' }));
    expect(within(notice).getByText('Haz un retiro parcial.', { exact: false }).hidden).toBe(false);
    expect(within(notice).getByRole('button', { name: 'ver menos' }).getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(within(notice).getByRole('button', { name: 'Cerrar aviso' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('shows a critical notice whole and never offers to close it', () => {
    render(<CompactNotice tone="critical" label="Captura atrasada" text="Capturando ventas del martes." details="No cobres aquí las de hoy." onDismiss={() => undefined} />);
    const notice = screen.getByRole('status', { name: 'Captura atrasada' });

    expect(notice.getAttribute('data-tone')).toBe('critical');
    expect(within(notice).getByText('No cobres aquí las de hoy.', { exact: false }).hidden).toBe(false);
    expect(within(notice).queryByRole('button', { name: 'ver más' })).toBeNull();
    expect(within(notice).queryByRole('button', { name: 'Cerrar aviso' })).toBeNull();
  });

  it('offers its action with the key that does the same', () => {
    const onClick = vi.fn<() => void>();
    render(<CompactNotice tone="critical" label="Caja sin abrir" text="La caja no está abierta." action={{ label: 'Abrir caja', keyLabel: 'F3', onClick }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Abrir caja F3' }));

    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
