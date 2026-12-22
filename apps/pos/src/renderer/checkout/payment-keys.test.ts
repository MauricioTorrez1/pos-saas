import { describe, expect, it } from 'vitest';

import { isTypingTarget, paymentKeyAction } from './payment-keys';

const plain = { ctrlKey: false, altKey: false, metaKey: false };

describe('paymentKeyAction', () => {
  it.each([
    ['E', 'cash'],
    ['e', 'cash'],
    ['T', 'card'],
    ['t', 'card'],
    ['S', 'transfer'],
    ['s', 'transfer'],
  ] as const)('chooses a method with %s', (key, method) => {
    expect(paymentKeyAction({ key, ...plain })).toEqual({ kind: 'select', method });
  });

  it('starts the cash with a digit or a point', () => {
    expect(paymentKeyAction({ key: '5', ...plain })).toEqual({ kind: 'cash_digit', text: '5' });
    expect(paymentKeyAction({ key: '.', ...plain })).toEqual({ kind: 'cash_digit', text: '.' });
  });

  it('ignores other keys and anything pressed with Ctrl, Alt or the Windows key', () => {
    expect(paymentKeyAction({ key: 'x', ...plain })).toBeNull();
    expect(paymentKeyAction({ key: 'F5', ...plain })).toBeNull();
    expect(paymentKeyAction({ key: 'e', ...plain, ctrlKey: true })).toBeNull();
    expect(paymentKeyAction({ key: 't', ...plain, altKey: true })).toBeNull();
    expect(paymentKeyAction({ key: 's', ...plain, metaKey: true })).toBeNull();
  });
});

describe('isTypingTarget', () => {
  it('says the text and number boxes are being typed in', () => {
    for (const type of ['text', 'number', 'search']) {
      const input = document.createElement('input');
      input.type = type;
      expect(isTypingTarget(input)).toBe(true);
    }
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    expect(isTypingTarget(document.createElement('select'))).toBe(true);
  });

  it('says a button, a checkbox or nothing is not a box', () => {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    expect(isTypingTarget(document.createElement('button'))).toBe(false);
    expect(isTypingTarget(checkbox)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
