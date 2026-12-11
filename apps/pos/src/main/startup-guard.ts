/**
 * Guards around the start of the register (ADR 0108).
 *
 * Two copies of the register started at once (the installer opening it while the owner double-clicks the shortcut)
 * used to migrate the same database at the same time: one finished, the other failed on a busy schema and showed a
 * scary error. Only the first copy keeps running now; a later one hands over to it and quits before touching the database.
 */

/** The part of Electron's `app` the single-instance guard needs, so a test can stand in for it. */
export interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', listener: () => void): unknown;
}

/** The part of a window the guard brings forward. */
export interface FocusableWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/**
 * Claims the right to be the only running register.
 *
 * @param app Electron's `app`, or a stand-in
 * @param currentWindow the window to bring forward when someone opens the register again, if it already exists
 * @returns true when this process is the only register and may open the database; false when another one runs, so this
 *   process must quit without opening anything
 */
export function claimSingleInstance(app: SingleInstanceApp, currentWindow: () => FocusableWindow | undefined): boolean {
  if (!app.requestSingleInstanceLock()) {
    return false;
  }
  app.on('second-instance', () => {
    const window = currentWindow();
    if (window === undefined) {
      return;
    }
    if (window.isMinimized()) {
      window.restore();
    }
    window.show();
    window.focus();
  });
  return true;
}

/**
 * Describes a startup error with every cause under it, so support sees the real reason and not only its wrapper.
 *
 * @param error what was thrown
 * @returns one line per error, from the outermost to the original cause
 */
export function describeStartupError(error: unknown): string {
  const lines: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !seen.has(current) && lines.length < 5) {
    seen.add(current);
    lines.push(current instanceof Error ? current.message : String(current));
    current = current instanceof Error ? current.cause : undefined;
  }
  return lines.map((line, index) => (index === 0 ? line : `Causa: ${line}`)).join('\n');
}
