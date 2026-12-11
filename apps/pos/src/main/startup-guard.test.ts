import { describe, expect, it, vi } from 'vitest';

import { claimSingleInstance, describeStartupError, type FocusableWindow, type SingleInstanceApp } from './startup-guard';

function fakeApp(gotLock: boolean): SingleInstanceApp & { fireSecondInstance: () => void } {
  let listener: (() => void) | undefined;
  return {
    requestSingleInstanceLock: () => gotLock,
    on: (_event, handler) => {
      listener = handler;
    },
    fireSecondInstance: () => listener?.(),
  };
}

function fakeWindow(minimized: boolean): FocusableWindow {
  return { isMinimized: () => minimized, restore: vi.fn(), show: vi.fn(), focus: vi.fn() };
}

describe('claimSingleInstance', () => {
  it('lets the first register run', () => {
    expect(claimSingleInstance(fakeApp(true), () => undefined)).toBe(true);
  });

  it('tells a second register to quit, so it never migrates the database the first one is migrating', () => {
    const app = fakeApp(false);
    const on = vi.spyOn(app, 'on');

    expect(claimSingleInstance(app, () => undefined)).toBe(false);
    expect(on).not.toHaveBeenCalled();
  });

  it('brings the running register forward, restored, when someone opens it again', () => {
    const app = fakeApp(true);
    const window = fakeWindow(true);
    claimSingleInstance(app, () => window);

    app.fireSecondInstance();

    expect(window.restore).toHaveBeenCalled();
    expect(window.show).toHaveBeenCalled();
    expect(window.focus).toHaveBeenCalled();
  });

  it('ignores a second opening that arrives before the window exists', () => {
    const app = fakeApp(true);
    claimSingleInstance(app, () => undefined);

    expect(() => app.fireSecondInstance()).not.toThrow();
  });
});

describe('describeStartupError', () => {
  it('shows the original cause under the migration that failed', () => {
    const error = new Error('Migration 32 (create_customers) failed and was undone', { cause: new Error('database is locked') });

    expect(describeStartupError(error)).toBe('Migration 32 (create_customers) failed and was undone\nCausa: database is locked');
  });

  it('describes something that is not an error', () => {
    expect(describeStartupError('disk full')).toBe('disk full');
  });

  it('stops on a cause that points back to itself', () => {
    const error = new Error('loop');
    (error as { cause?: unknown }).cause = error;

    expect(describeStartupError(error)).toBe('loop');
  });
});
