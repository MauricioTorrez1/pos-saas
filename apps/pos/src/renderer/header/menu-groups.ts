import type { KeyAction } from '../../shared/register-tools';

/** The menus of the top bar (E1-67), in the order they show from left to right. */
export const MENU_GROUPS = ['sale', 'customers', 'inventory', 'cash', 'owner', 'exit'] as const;
export type MenuGroupId = (typeof MENU_GROUPS)[number];

export const MENU_GROUP_LABELS: Readonly<Record<MenuGroupId, string>> = {
  sale: 'Venta',
  customers: 'Clientes',
  inventory: 'Inventario',
  cash: 'Caja',
  owner: 'Dueño',
  exit: 'Salir',
};

/** One entry of the top bar: what it opens, where it goes and its name. */
export interface MenuEntry {
  readonly action: KeyAction;
  readonly group: MenuGroupId;
  readonly label: string;
}

/** Every entry the top bar can show, in the order each menu lists them. Which ones show depends on the register. */
export const MENU_ENTRIES: readonly MenuEntry[] = [
  { action: 'salesHistory', group: 'sale', label: 'Ventas' },
  { action: 'returns', group: 'sale', label: 'Devolución' },
  { action: 'quotes', group: 'sale', label: 'Cotizaciones' },
  { action: 'layaways', group: 'sale', label: 'Apartados' },
  { action: 'repairs', group: 'sale', label: 'Reparaciones' },
  { action: 'tables', group: 'sale', label: 'Mesas' },
  { action: 'customers', group: 'customers', label: 'Clientes' },
  { action: 'receivables', group: 'customers', label: 'Por cobrar' },
  { action: 'club', group: 'customers', label: 'Club de maestros' },
  { action: 'missingItems', group: 'inventory', label: 'Faltantes' },
  { action: 'supplierOrder', group: 'inventory', label: 'Pedido a proveedor' },
  { action: 'missingCosts', group: 'inventory', label: 'Productos sin costo' },
  { action: 'receiveGoods', group: 'inventory', label: 'Recibir mercancía' },
  { action: 'transfers', group: 'inventory', label: 'Traspasos' },
  { action: 'cash', group: 'cash', label: 'Caja' },
  { action: 'admin', group: 'owner', label: 'Administración' },
  { action: 'dashboard', group: 'owner', label: 'Resumen' },
  { action: 'settings', group: 'owner', label: 'Ajustes' },
  { action: 'appearance', group: 'owner', label: 'Apariencia' },
  { action: 'signOut', group: 'exit', label: 'Salir' },
];

/**
 * What the top bar shows for a menu: a single entry is a plain button, since a menu of one only adds a click; two or more
 * are a menu.
 */
export type MenuSlot =
  | { readonly kind: 'button'; readonly group: MenuGroupId; readonly entry: MenuEntry }
  | { readonly kind: 'menu'; readonly group: MenuGroupId; readonly label: string; readonly entries: readonly MenuEntry[] };

/**
 * Groups the entries this register offers into the menus of the top bar.
 *
 * @param isAvailable whether the register offers an action, which depends on the person and on the bridges it has
 * @returns the slots of the top bar, left to right, without empty menus
 */
export function buildMenuSlots(isAvailable: (action: KeyAction) => boolean): readonly MenuSlot[] {
  return MENU_GROUPS.flatMap((group): MenuSlot[] => {
    const entries = MENU_ENTRIES.filter((entry) => entry.group === group && isAvailable(entry.action));
    const [first] = entries;
    if (first === undefined) {
      return [];
    }
    return entries.length === 1 ? [{ kind: 'button', group, entry: first }] : [{ kind: 'menu', group, label: MENU_GROUP_LABELS[group], entries }];
  });
}
