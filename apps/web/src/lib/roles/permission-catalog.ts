/**
 * The permissions of the core (`Permission` in services/core) as the roles screen shows them: grouped by module, with
 * the plain-Spanish wording of `docs/permisos.md`. A test keeps the ids here, the document and the Java enum in step.
 * Whether a permission is owner-only comes from the core (`GET /roles`), not from here.
 */

/** One permission of the checklist. */
export interface PermissionEntry {
  id: string;
  /** What it lets a person do, in plain Spanish. */
  description: string;
}

/** A group of the checklist, such as «Productos y precios». */
export interface PermissionModule {
  key: string;
  label: string;
  permissions: readonly PermissionEntry[];
}

/** The checklist, in the order the screen shows it. */
export const PERMISSION_MODULES: readonly PermissionModule[] = [
  {
    key: 'catalog',
    label: 'Productos y precios',
    permissions: [
      { id: 'product.read', description: 'Ver productos, sus códigos y sus precios' },
      { id: 'product.write', description: 'Dar de alta, editar y borrar productos (sin cambiar su precio)' },
      { id: 'catalog.import', description: 'Cargar el catálogo desde un archivo, por ejemplo el de Eleventa o un Excel' },
      { id: 'price.change', description: 'Cambiar precios, uno por uno o en bloque' },
      { id: 'storefront.manage', description: 'Encender la tienda en línea y elegir qué productos se ven en internet' },
      { id: 'pricing.settings', description: 'Cambiar los ajustes de precios, como el margen mínimo de los combos' },
      { id: 'promotion.manage', description: 'Crear, cambiar y quitar promociones, que cambian lo que cobra cada caja' },
    ],
  },
  {
    key: 'sales',
    label: 'Ventas y reportes',
    permissions: [
      { id: 'report.view', description: 'Ver los reportes de ventas y lo que aún no se puede facturar' },
      { id: 'fraud.alert.manage', description: 'Ver y revisar las alertas de posible fraude y elegir sus umbrales' },
      { id: 'controlled.sale.view', description: 'Ver las ventas con receta médica y los datos de los médicos' },
      { id: 'discrepancy.view', description: 'Ver las diferencias entre la caja y el servidor, y lo apartado en cuarentena' },
      { id: 'discrepancy.resolve', description: 'Resolver esas diferencias: aplicarlas, corregirlas o rechazarlas' },
    ],
  },
  {
    key: 'invoicing',
    label: 'Facturación',
    permissions: [
      { id: 'invoice.issue', description: 'Emitir facturas, globales, notas de crédito y complementos de pago' },
      { id: 'invoice.cancel', description: 'Cancelar facturas ante el SAT' },
      { id: 'invoice.settings', description: 'Cambiar los ajustes de facturación del negocio' },
      { id: 'accounting.manage', description: 'Ver y capturar la contabilidad: pólizas, balanza, IVA y archivos para el contador' },
    ],
  },
  {
    key: 'customers',
    label: 'Clientes y crédito',
    permissions: [
      { id: 'customer.read', description: 'Buscar clientes por nombre o teléfono, sin sus datos privados' },
      { id: 'customer.write', description: 'Dar de alta y editar clientes' },
      { id: 'customer.private.read', description: 'Ver todo el cliente: correo, datos fiscales e historial de compras' },
      { id: 'customer.erase', description: 'Borrar los datos personales de un cliente que lo pidió (no se deshace)' },
      { id: 'customer.credit', description: 'Poner o quitar el límite de crédito de un cliente' },
      { id: 'receivables.read', description: 'Ver lo que deben los clientes y su estado de cuenta' },
      { id: 'repair.photo.view', description: 'Ver las fotos de recepción de las reparaciones' },
      { id: 'repair.read', description: 'Ver las órdenes de reparación y su estado' },
    ],
  },
  {
    key: 'registers',
    label: 'Cajas y PIN',
    permissions: [
      { id: 'pin.set', description: 'Poner o cambiar PIN (un rol basado en cajero, solo el suyo)' },
      { id: 'pin.verify', description: 'Comprobar un PIN (un rol basado en cajero, solo el suyo)' },
      { id: 'register.enrollment.issue', description: 'Generar el código que registra una caja nueva' },
      { id: 'register.revoke', description: 'Dar de baja una caja perdida, robada o reemplazada' },
      { id: 'branch.manage', description: 'Dar de alta sucursales y cambiarles el nombre' },
      { id: 'business.setup', description: 'Correr el asistente por giro y ver el plan del negocio' },
      { id: 'module.manage', description: 'Encender módulos como mesas o farmacia y dibujar las mesas y las estaciones' },
    ],
  },
  {
    key: 'people',
    label: 'Personas y roles',
    permissions: [
      { id: 'user.read', description: 'Ver a las personas del negocio' },
      { id: 'user.invite', description: 'Invitar a una persona al panel' },
      { id: 'user.role.change', description: 'Cambiar el rol de una persona' },
      { id: 'user.deactivate', description: 'Dar de baja a una persona' },
      { id: 'role.manage', description: 'Crear, cambiar y borrar roles personalizados' },
      { id: 'integration.manage', description: 'Crear llaves de la API y webhooks para conectar otros sistemas' },
    ],
  },
];

/** Every permission id of the checklist, in its order. */
export const PERMISSION_IDS: readonly string[] = PERMISSION_MODULES.flatMap((module) =>
  module.permissions.map((permission) => permission.id),
);
