import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from './migrations';

/**
 * A fingerprint of every migration that reached a register in the field. The registers update by running only the
 * migrations they lack, so editing one of these would leave the stores that already ran it with another schema than a
 * new register; and the upgrade test rebuilds each old release from this same list (ADR 0105). A correction is a new
 * migration at the end. Add the fingerprint of each new migration once the installer that carries it is released.
 */
const SHIPPED_FINGERPRINTS: Readonly<Record<number, string>> = {
  1: 'cbf079855c156e94',
  2: '694f1b9221585c88',
  3: 'd678acebc2510590',
  4: '46646ce0e15a5082',
  5: 'cf0a39cf9665884a',
  6: '76c8f447ba515a2f',
  7: '3b8b604c747b81c6',
  8: '44fdcfc8434772a2',
  9: '82833e0d8dcb1181',
  10: '02452e929aa9cd68',
  11: '0a5862ad2ff31eff',
  12: 'b0778c61ea68645e',
  13: 'b71fd62cdb30a2eb',
  14: '5c15753540ba3d10',
  15: '9f05bc2f6872db04',
  16: '4ee4cf4ae7322a96',
  17: '31d664abeff60169',
  18: '04be54ed3163dc3a',
  19: '68f09e2671e26e4b',
  20: '206c723d5a193676',
  21: '2b3935e6d3a2fd9a',
  22: 'ba0b58f714a26ac0',
  23: '3a64b57befcd7de2',
  24: '08b58cbe83b3eed7',
  25: '582ee2c25b35ccd0',
  26: '32220f738494042f',
  27: 'ef273397a2e7310f',
  28: '1a5ec43182479fc2',
  29: 'd8a4d681563fd335',
  30: 'f29f0accb37d710d',
  31: 'bab486377c713c85',
  32: 'a4d85e6f79891e67',
  33: 'a51df6fb9ae632a9',
  34: '82876d5b855ddcbc',
  35: 'd59f3fec73f375e0',
  36: 'ba706e131b0edf92',
  37: 'aecca45f714b96ba',
};

function fingerprintOf(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/gu, '\n')).digest('hex').slice(0, 16);
}

describe('the migrations that already reached the stores', () => {
  it.each(Object.entries(SHIPPED_FINGERPRINTS))('keeps migration %s exactly as it shipped', (version, fingerprint) => {
    const migration = MIGRATIONS.find((candidate) => candidate.version === Number(version));
    expect(migration, `migration ${version} is gone`).toBeDefined();
    expect(fingerprintOf(migration!.sql), `migration ${version} (${migration!.name}) changed after it shipped`).toBe(fingerprint);
  });
});
