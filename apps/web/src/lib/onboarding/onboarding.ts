import { BUSINESS_TYPES, type BusinessType } from '../signup/signup';
import type { LimitedResource, ModuleKey, ResourceUsage, SetupRequest } from './onboarding-api';

/**
 * Every module the wizard offers, in the order the screens list them, with what it means for the owner. Tables and the
 * prescription report are turned on in «Módulos» instead (ADR 0158, ADR 0160).
 */
export const MODULES: readonly { key: ModuleKey; label: string; hint: string }[] = [
  { key: 'recipes', label: 'Recetas y extras', hint: 'Productos que se arman al venderse, como un cono con dos bolas y toppings.' },
  { key: 'traceability', label: 'Lotes y series', hint: 'Caducidades y números de serie de cada pieza.' },
  { key: 'purchasing', label: 'Compras', hint: 'Pedidos y recepciones de proveedores.' },
  { key: 'invoicing', label: 'Facturación', hint: 'Facturas CFDI, factura global y autofactura.' },
  { key: 'promotions', label: 'Promociones', hint: 'Descuentos, combos y cupones.' },
  { key: 'repairs', label: 'Reparaciones', hint: 'Órdenes de reparación y su consulta pública.' },
  { key: 'accounting', label: 'Contabilidad', hint: 'Pólizas, balanza e IVA para tu contador.' },
];

/** The modules the plans count but the owner turns on in «Módulos», not in the wizard. */
const OTHER_MODULE_LABELS: Readonly<Partial<Record<ModuleKey, string>>> = {
  dining: 'Mesas y comandas',
  pharmacy: 'Ventas con receta',
};

const RESOURCE_LABELS: Readonly<Record<LimitedResource, { one: string; many: string }>> = {
  branches: { one: 'sucursal', many: 'sucursales' },
  registers: { one: 'caja', many: 'cajas' },
  users: { one: 'persona', many: 'personas' },
  products: { one: 'producto', many: 'productos' },
};

const UNIT_LABELS: Readonly<Record<string, string>> = { piece: 'Pieza', meter: 'Metro', kilogram: 'Kilo', liter: 'Litro' };

const SHORTCUT_LABELS: Readonly<Record<string, string>> = {
  charge: 'Cobrar',
  search: 'Buscar producto',
  quantity: 'Cantidad',
  price_check: 'Consultar precio',
  modifiers: 'Extras',
  cash_in: 'Entrada de efectivo',
  cash_out: 'Salida de efectivo',
};

/** The resources in the order the plan page shows them. */
export const RESOURCES: readonly LimitedResource[] = ['branches', 'registers', 'users', 'products'];

/**
 * Says the name of a resource.
 *
 * @param resource - What a plan counts.
 * @param count - How many, to pick singular or plural.
 * @returns Such as «cajas».
 */
export function resourceLabel(resource: LimitedResource, count: number): string {
  return count === 1 ? RESOURCE_LABELS[resource].one : RESOURCE_LABELS[resource].many;
}

/**
 * Says the Spanish name of a module.
 *
 * @param key - The module.
 * @returns Such as «Recetas y extras».
 */
export function moduleLabel(key: ModuleKey): string {
  return MODULES.find((module) => module.key === key)?.label ?? OTHER_MODULE_LABELS[key] ?? key;
}

/**
 * Says the Spanish name of a business type.
 *
 * @param type - The type.
 * @returns Such as «Heladería o nevería».
 */
export function businessTypeLabel(type: BusinessType): string {
  return BUSINESS_TYPES.find((option) => option.type === type)?.label ?? type;
}

/**
 * Says a unit in Spanish.
 *
 * @param unit - The base unit, such as `kilogram`.
 * @returns Such as «Kilo».
 */
export function unitLabel(unit: string): string {
  return UNIT_LABELS[unit] ?? unit;
}

/**
 * Says what a shortcut of the register does.
 *
 * @param action - The action, such as `charge`.
 * @returns Such as «Cobrar».
 */
export function shortcutLabel(action: string): string {
  return SHORTCUT_LABELS[action] ?? action;
}

/**
 * Says how much of a resource the business uses against its plan.
 *
 * @param resource - What is counted.
 * @param usage - The count and the limit.
 * @returns Such as «2 de 1 cajas (excedido)» or «340 productos, sin límite».
 */
export function usageText(resource: LimitedResource, usage: ResourceUsage): string {
  if (usage.limit === null) {
    return `${usage.used.toLocaleString('es-MX')} ${resourceLabel(resource, usage.used)}, sin límite`;
  }
  const text = `${usage.used.toLocaleString('es-MX')} de ${usage.limit.toLocaleString('es-MX')} ${resourceLabel(resource, usage.limit)}`;
  return usage.exceeded ? `${text} (excedido)` : text;
}

/**
 * Says a limit of a plan.
 *
 * @param resource - What is counted.
 * @param limit - The limit, or null for none.
 * @returns Such as «3 cajas» or «Sin límite».
 */
export function limitText(resource: LimitedResource, limit: number | null): string {
  return limit === null ? 'Sin límite' : `${limit.toLocaleString('es-MX')} ${resourceLabel(resource, limit)}`;
}

/**
 * Turns a `402 plan_limit_reached` answer into a Spanish message, or `null` for any other answer. Every admin screen
 * that adds a branch, a register, a person or a product uses it, so the owner always reads the same words.
 *
 * @param status - The HTTP status.
 * @param problem - The problem body.
 * @returns Such as «Tu plan Gratis permite 1 caja. Cambia de plan para agregar más.», or `null`.
 */
export function planLimitMessage(status: number, problem: Record<string, unknown>): string | null {
  if (status !== 402 && problem.code !== 'plan_limit_reached') {
    return null;
  }
  const resource = RESOURCES.find((candidate) => candidate === problem.resource);
  const limit = typeof problem.limit === 'number' ? problem.limit : null;
  const plan = typeof problem.plan === 'string' ? planName(problem.plan) : 'actual';
  if (resource === undefined || limit === null) {
    return `Tu plan ${plan} ya no permite agregar más. Revisa «Plan» para cambiarlo.`;
  }
  return `Tu plan ${plan} permite ${limitText(resource, limit).toLowerCase()}. Cambia de plan para agregar más. Las ventas siguen igual.`;
}

function planName(code: string): string {
  switch (code) {
    case 'free':
      return 'Gratis';
    case 'basic':
      return 'Básico';
    case 'pro':
      return 'Pro';
    default:
      return 'Interno';
  }
}

/**
 * Reads the setup wizard form.
 *
 * @param form - `businessType`, the checked `modules` and `ticketHeader`.
 * @returns The request, or the Spanish text of the problem.
 */
export function readSetupForm(form: FormData): { request: SetupRequest } | { problem: string } {
  const businessType = BUSINESS_TYPES.find((option) => option.type === form.get('businessType'))?.type;
  if (businessType === undefined) {
    return { problem: 'Elige el giro de tu negocio.' };
  }
  const header = String(form.get('ticketHeader') ?? '').trim();
  if (header.length > 400) {
    return { problem: 'El encabezado del ticket lleva hasta 400 letras.' };
  }
  const request: SetupRequest = { businessType };
  if (form.get('customModules') === 'on') {
    const chosen = form.getAll('modules').map(String);
    request.modules = MODULES.map((module) => module.key).filter((key) => chosen.includes(key));
  }
  if (header !== '') {
    request.ticketHeader = header;
  }
  return { request };
}
