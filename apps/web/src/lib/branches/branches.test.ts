import { describe, expect, it } from 'vitest';
import { branchFailureOf, businessToday, formatMilli, parseTransferFilter, readBranchForm, readBranchName, readRegisterForm, summaryRange, transferStatusLabel } from './branches';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  Object.entries(fields).forEach(([name, value]) => data.set(name, value));
  return data;
}

describe('the branch screens', () => {
  it('reads a new branch with its code in capitals and refuses a code or name that the core would refuse', () => {
    expect(readBranchForm(form({ code: ' norte ', name: ' Sucursal norte ' }))).toEqual({ code: 'NORTE', name: 'Sucursal norte' });
    expect(readBranchForm(form({ code: 'NOR-TE', name: 'Norte' }))).toBeNull();
    expect(readBranchForm(form({ code: 'SUCURSALNORTE', name: 'Norte' }))).toBeNull();
    expect(readBranchForm(form({ code: 'NORTE', name: '   ' }))).toBeNull();
    expect(readBranchName(form({ name: 'x'.repeat(81) }))).toBeNull();
    expect(readBranchName(form({ name: ' Centro ' }))).toBe('Centro');
    expect(readRegisterForm(form({ registerCode: 't2', registerName: ' Caja 2 ' }))).toEqual({ registerCode: 'T2', registerName: 'Caja 2' });
    expect(readRegisterForm(form({ registerCode: 'T 2', registerName: 'Caja 2' }))).toBeNull();
  });

  it('says what failed and the state of a transfer', () => {
    expect(branchFailureOf(403)).toBe('forbidden');
    expect(branchFailureOf(409)).toBe('code_taken');
    expect(branchFailureOf(422)).toBe('invalid');
    expect(branchFailureOf(0)).toBe('unavailable');
    expect(transferStatusLabel('received_with_differences')).toBe('Recibido con diferencias');
    expect(parseTransferFilter('sent')).toBe('sent');
    expect(parseTransferFilter('deleted')).toBeNull();
  });

  it('shows quantities whole for pieces and with three decimals for what is measured, never through a float sum', () => {
    expect(formatMilli(12_000, 'piece')).toBe('12 pza');
    expect(formatMilli(-3_500, 'kilogram')).toBe('-3.500 kg');
    expect(formatMilli(1_234_000, 'piece')).toBe('1,234 pza');
    expect(formatMilli(250, 'meter')).toBe('0.250 m');
  });

  it('uses this month so far when the summary has no valid range', () => {
    expect(summaryRange(undefined, 'ayer', '2026-12-26')).toEqual({ from: '2026-12-01', to: '2026-12-26' });
    expect(summaryRange('2026-11-01', '2026-11-30', '2026-12-26')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(businessToday(new Date('2026-12-27T03:00:00Z'))).toBe('2026-12-26');
  });
});
