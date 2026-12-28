import type { AppRole } from './identity';

interface RouteRule {
  prefix: string;
  roles: readonly AppRole[];
}

/**
 * Routes that need a role, the most specific first. A path that matches no rule needs only a valid session.
 * They mirror the permission table of the core (ADR 0042): the manager edits the catalog and imports it, only the
 * owner changes prices in bulk. Hiding a screen is a courtesy; the core still answers 403.
 */
const ROUTE_RULES: readonly RouteRule[] = [
  { prefix: '/catalog/price-changes', roles: ['owner'] },
  // Reading a paper catalog spends money on the Claude API, so only the owner may (ADR 0069).
  { prefix: '/catalog/paper', roles: ['owner'] },
  { prefix: '/catalog', roles: ['owner', 'manager'] },
  // invoice.issue: the owner and the manager (ADR 0080).
  { prefix: '/invoices', roles: ['owner', 'manager'] },
  { prefix: '/settings', roles: ['owner'] },
  // business.setup: the setup wizard and the plan shape the whole business, so only the owner (ADR 0156).
  { prefix: '/setup', roles: ['owner'] },
  { prefix: '/plan', roles: ['owner'] },
  // storefront.manage: turning the storefront on publishes the business on the internet, so only the owner (ADR 0155).
  { prefix: '/storefront', roles: ['owner'] },
  // promotion.manage: a rule changes what every register charges, so only the owner (ADR 0141).
  { prefix: '/promotions', roles: ['owner'] },
  // fraud.alert.manage: the alerts speak about the staff, so only the owner sees them (ADR 0146).
  { prefix: '/alerts', roles: ['owner'] },
  // accounting.manage: the books and the files for the accountant are the owner's (ADR 0150).
  { prefix: '/accounting', roles: ['owner'] },
  // The analytics service answers only owners; the screen follows it («Análisis», ADR 0114, ADR 0116).
  { prefix: '/analytics', roles: ['owner'] },
  // user.read, user.invite and user.deactivate: only the owner manages who enters the panel (AUTH-05).
  { prefix: '/users', roles: ['owner'] },
  // customer.private.read: the owner and the manager read and change customers; only the owner erases (ADR 0092).
  { prefix: '/customers', roles: ['owner', 'manager'] },
  // report.view: the owner and the manager see the branches, their stock and transfers; only the owner creates one
  // (branch.manage), which the core checks (ADR 0151).
  { prefix: '/branches', roles: ['owner', 'manager'] },
  // module.manage and controlled.sale.view: the modules, the map of tables and the sales with a prescription are the
  // owner's (ADR 0158).
  { prefix: '/business', roles: ['owner'] },
  // integration.manage: only the owner creates API keys and webhooks (ADR 0157).
  { prefix: '/integrations', roles: ['owner'] },
  // repair.read: the owner and the manager follow the repair orders; the photos also need repair.photo.view (ADR 0167).
  { prefix: '/repairs', roles: ['owner', 'manager'] },
  // receivables.read: the owner and the manager see what customers owe (ADR 0097).
  { prefix: '/receivables', roles: ['owner', 'manager'] },
];

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Finds the roles a route needs.
 *
 * @param pathname - Path of the request, for example `/catalog/new`.
 * @returns The roles that may open it, or `null` when any signed-in user may.
 */
export function rolesRequiredFor(pathname: string): readonly AppRole[] | null {
  return ROUTE_RULES.find((candidate) => matchesPrefix(pathname, candidate.prefix))?.roles ?? null;
}

/**
 * Decides whether a user may open a route.
 *
 * @param pathname - Path of the request, for example `/catalog/new`.
 * @param role - Role of the user according to the core, or `null` when it has none.
 * @returns `true` if the route needs no role or the user has one of the roles it needs.
 */
export function canAccess(pathname: string, role: AppRole | null): boolean {
  const required = rolesRequiredFor(pathname);
  return required === null || (role !== null && required.includes(role));
}
