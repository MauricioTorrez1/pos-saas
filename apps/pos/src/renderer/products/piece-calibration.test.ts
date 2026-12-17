import { describe, expect, it } from 'vitest';

import { readCalibration } from './PieceCalibration';

describe('calibrating the weight of a piece (E1-75)', () => {
  it('turns 100 nails that weigh 1.2 kg into one of 0.012 kg', () => {
    expect(readCalibration('100', '1.2', 'kilogram')).toEqual({ unitsMilli: 12, message: 'Cada pieza pesa 0.012 kg.' });
  });

  it('warns when the rounding to the gram is rough', () => {
    const read = readCalibration('100', '0.35', 'kilogram');

    expect(read).toMatchObject({ unitsMilli: 4 });
    expect(typeof read === 'string' ? read : read.message).toContain('aproximada');
  });

  it.each([
    ['', '1.2', 'cuántas piezas'],
    ['2.5', '1.2', 'cuántas piezas'],
    ['100', 'abc', 'lo que pesaron'],
    ['100', '0', 'mayor que cero'],
    ['1000', '0.001', 'menos de 0.001'],
  ])('explains what is wrong with %j pieces weighing %j', (pieces, weight, problem) => {
    expect(readCalibration(pieces, weight, 'kilogram')).toEqual(expect.stringContaining(problem));
  });
});
