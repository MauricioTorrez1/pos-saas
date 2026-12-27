import { describe, expect, it } from 'vitest';
import { canAccess, rolesRequiredFor } from './access';

describe('canAccess', () => {
  it('lets any signed-in user open a route without rules', () => {
    expect(canAccess('/dashboard', null)).toBe(true);
    expect(canAccess('/dashboard', 'cashier')).toBe(true);
  });

  it('lets the owner and the manager open the catalog, and nobody else', () => {
    expect(canAccess('/catalog', 'owner')).toBe(true);
    expect(canAccess('/catalog/new', 'manager')).toBe(true);
    expect(canAccess('/catalog', 'cashier')).toBe(false);
    expect(canAccess('/catalog', null)).toBe(false);
  });

  it('lets only the owner open the modules, the tables and the controlled sales (ADR 0157)', () => {
    expect(canAccess('/business', 'owner')).toBe(true);
    expect(canAccess('/business/controlled-sales', 'owner')).toBe(true);
    expect(canAccess('/business/tables', 'manager')).toBe(false);
    expect(canAccess('/business', 'cashier')).toBe(false);
  });

  it('lets only the owner open the settings', () => {
    expect(canAccess('/settings', 'owner')).toBe(true);
    expect(canAccess('/settings', 'manager')).toBe(false);
    expect(canAccess('/settings', 'cashier')).toBe(false);
  });

  it('lets only the owner open the accounting, like accounting.manage in the core', () => {
    expect(canAccess('/accounting', 'owner')).toBe(true);
    expect(canAccess('/accounting/trial-balance', 'owner')).toBe(true);
    expect(canAccess('/accounting', 'manager')).toBe(false);
    expect(canAccess('/accounting/export', 'cashier')).toBe(false);
  });

  it('lets only the owner open the fraud alerts, like fraud.alert.manage in the core', () => {
    expect(canAccess('/alerts', 'owner')).toBe(true);
    expect(canAccess('/alerts/settings', 'owner')).toBe(true);
    expect(canAccess('/alerts', 'manager')).toBe(false);
    expect(canAccess('/alerts/0190', 'cashier')).toBe(false);
  });

  it('lets only the owner open the analysis of the business', () => {
    expect(canAccess('/analytics', 'owner')).toBe(true);
    expect(canAccess('/analytics', 'manager')).toBe(false);
    expect(canAccess('/analytics', 'cashier')).toBe(false);
    expect(canAccess('/analytics', null)).toBe(false);
  });

  it('lets only the owner change prices in bulk, like price.change in the core', () => {
    expect(canAccess('/catalog/price-changes', 'owner')).toBe(true);
    expect(canAccess('/catalog/price-changes', 'manager')).toBe(false);
    expect(canAccess('/catalog/import', 'manager')).toBe(true);
  });

  it('does not confuse a route that only starts with the same letters', () => {
    expect(canAccess('/catalogue', null)).toBe(true);
  });
});

describe('rolesRequiredFor', () => {
  it('tells which routes need the core to be asked', () => {
    expect(rolesRequiredFor('/catalog')).toEqual(['owner', 'manager']);
    expect(rolesRequiredFor('/dashboard')).toBeNull();
  });
});
