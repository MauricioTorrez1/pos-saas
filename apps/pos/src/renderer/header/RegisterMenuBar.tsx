import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';

import type { KeyAction } from '../../shared/register-tools';
import type { MenuGroupId, MenuSlot } from './menu-groups';

interface RegisterMenuBarProps {
  readonly slots: readonly MenuSlot[];
  /** The key of an action as the screen shows it, such as `Mayús F4`. */
  readonly keyLabel: (action: KeyAction) => string;
  /** Runs the action of an entry. */
  readonly onChoose: (action: KeyAction) => void;
  /** Called when a menu opens or closes, so the sale screen leaves the keyboard to it while it is open. */
  readonly onOpenChange?: (isOpen: boolean) => void;
  /** Called when a menu closes without choosing, so the keyboard goes back to the lookup box. */
  readonly onDismiss?: () => void;
}

/** Where the focus lands when a menu opens: its first entry or its last one. */
type OpenAt = 'first' | 'last';

/**
 * The menus of the top bar (E1-67). An entry alone is a plain button; two or more share a menu that opens with a click,
 * Enter or the down arrow, moves with the arrows, Home and End, jumps to the next menu with left and right, and closes
 * with Esc or a click outside. Every entry shows its key, which keeps working without the menu.
 *
 * @param props.slots the buttons and menus, left to right
 * @param props.keyLabel the key of each action, as the screen shows it
 * @param props.onChoose runs the action of the chosen entry
 * @param props.onOpenChange tells when a menu opens or closes
 * @param props.onDismiss called when a menu closes without a choice
 * @returns the menus
 */
export function RegisterMenuBar({ slots, keyLabel, onChoose, onOpenChange, onDismiss }: RegisterMenuBarProps): ReactElement {
  const [open, setOpen] = useState<{ readonly group: MenuGroupId; readonly at: OpenAt } | null>(null);
  const barRef = useRef<HTMLElement>(null);

  useEffect(() => onOpenChange?.(open !== null), [open, onOpenChange]);

  useEffect(() => {
    if (open === null) {
      return undefined;
    }
    const items = barRef.current?.querySelectorAll<HTMLElement>(`[data-menu='${open.group}'] [role='menuitem']`);
    items?.[open.at === 'first' ? 0 : items.length - 1]?.focus();
    const closeOnOutsideClick = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || barRef.current?.contains(event.target) !== true) {
        setOpen(null);
        onDismiss?.();
      }
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    return () => document.removeEventListener('pointerdown', closeOnOutsideClick);
  }, [open, onDismiss]);

  const menuGroups = slots.filter((slot) => slot.kind === 'menu').map((slot) => slot.group);

  const close = (): void => {
    setOpen(null);
    onDismiss?.();
  };

  const choose = (action: KeyAction): void => {
    setOpen(null);
    onChoose(action);
  };

  /** Opens the menu next to the given one, to the left or to the right, wrapping around the ends. */
  const openNeighbor = (group: MenuGroupId, step: 1 | -1): void => {
    const index = menuGroups.indexOf(group);
    const next = menuGroups[(index + step + menuGroups.length) % menuGroups.length];
    if (next !== undefined) {
      setOpen({ group: next, at: 'first' });
    }
  };

  const handleTriggerKey = (group: MenuGroupId, event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpen({ group, at: 'first' });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen({ group, at: 'last' });
    }
  };

  const handleMenuKey = (group: MenuGroupId, event: KeyboardEvent<HTMLUListElement>): void => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[role='menuitem']"));
    const current = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (index: number): void => items[(index + items.length) % items.length]?.focus();
    switch (event.key) {
      case 'ArrowDown':
        focusAt(current + 1);
        break;
      case 'ArrowUp':
        focusAt(current - 1);
        break;
      case 'Home':
        focusAt(0);
        break;
      case 'End':
        focusAt(items.length - 1);
        break;
      case 'ArrowRight':
        openNeighbor(group, 1);
        break;
      case 'ArrowLeft':
        openNeighbor(group, -1);
        break;
      case 'Escape':
      case 'Tab':
        close();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <nav ref={barRef} className="register-menus" aria-label="Menú principal">
      {slots.map((slot) =>
        slot.kind === 'button' ? (
          <button key={slot.group} type="button" className="header-button" tabIndex={-1} onClick={() => choose(slot.entry.action)}>
            {slot.entry.label} <kbd>{keyLabel(slot.entry.action)}</kbd>
          </button>
        ) : (
          <div key={slot.group} className="register-menu" data-menu={slot.group}>
            <button
              type="button"
              className="header-button"
              tabIndex={-1}
              aria-haspopup="menu"
              aria-expanded={open?.group === slot.group}
              onClick={() => (open?.group === slot.group ? close() : setOpen({ group: slot.group, at: 'first' }))}
              onKeyDown={(event) => handleTriggerKey(slot.group, event)}
            >
              {slot.label}
              <span className="register-menu-caret" aria-hidden="true">
                ▾
              </span>
            </button>
            {open?.group === slot.group && (
              <ul className="register-menu-list" role="menu" aria-label={slot.label} onKeyDown={(event) => handleMenuKey(slot.group, event)}>
                {slot.entries.map((entry) => (
                  <li key={entry.action} role="none">
                    <button type="button" role="menuitem" tabIndex={-1} className="register-menu-item" onClick={() => choose(entry.action)}>
                      <span>{entry.label}</span>{' '}
                      <kbd>{keyLabel(entry.action)}</kbd>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ),
      )}
    </nav>
  );
}
