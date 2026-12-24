import type { StatementSync } from 'node:sqlite';

import { cardFolioRegisterSegment, deriveCardFolioPrefix, formatCardFolio } from '../../shared/card-folio';
import type { LocalStore } from './local-store';

const PREFIX_SETTING = 'card_folio_prefix';
/** The register code until the core gives one (ADR 0027): the same `T1` the sale folio uses. */
const PROVISIONAL_REGISTER_CODE = 'T1';

/** Where the book reads the name of the business and the code of this register, which live in other stores. */
export interface CardFolioIdentity {
  /** The name of the business, from the appearance (ADR 0024). Read only the first time, to make the prefix. */
  readonly businessName: () => string;
  /** The code the core gave this register (E1-82), or null while it is not connected. */
  readonly registerCode: () => string | null;
}

const NO_IDENTITY: CardFolioIdentity = { businessName: () => '', registerCode: () => null };

/**
 * Gives each card payment its local folio (E1-83, ADR 0126). The prefix is made once from the name of the business and
 * kept in `register_setting`, so renaming the business later does not change it; the owner can change it on purpose.
 * The counter is the highest one this register already gave, to a sale or to a repair delivery, plus one, read inside the
 * transaction that writes the payment, so two payments never get the same folio, and changing the prefix never starts it again.
 */
export class CardFolioBook {
  readonly #tenantId: string;
  readonly #identity: CardFolioIdentity;
  readonly #readPrefix: StatementSync;
  readonly #keepPrefix: StatementSync;
  readonly #replacePrefix: StatementSync;
  readonly #highestSequence: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business of this register
   * @param identity where the name of the business and the code of the register come from
   */
  constructor(store: LocalStore, tenantId: string, identity: CardFolioIdentity = NO_IDENTITY) {
    this.#tenantId = tenantId;
    this.#identity = identity;
    this.#readPrefix = store.prepare('SELECT value FROM register_setting WHERE tenant_id = ? AND name = ?');
    this.#keepPrefix = store.prepare('INSERT INTO register_setting (tenant_id, name, value) VALUES (?, ?, ?) ON CONFLICT (tenant_id, name) DO NOTHING');
    this.#replacePrefix = store.prepare(
      'INSERT INTO register_setting (tenant_id, name, value) VALUES (?, ?, ?) ON CONFLICT (tenant_id, name) DO UPDATE SET value = excluded.value',
    );
    // The counter is the last seven characters; the prefix and the register before it may have changed over time. A card
    // that paid a repair delivery takes its folio from the same counter as the sales (F2-23b, ADR 0138).
    this.#highestSequence = store.prepare(`
      SELECT coalesce(max(CAST(substr(local_folio, 7) AS INTEGER)), 0) AS highest FROM (
        SELECT local_folio FROM payment WHERE tenant_id = ?1 AND local_folio IS NOT NULL
        UNION ALL
        SELECT local_folio FROM repair_payment WHERE tenant_id = ?1 AND local_folio IS NOT NULL
      )
    `);
  }

  /**
   * Reads the prefix, and keeps the one made from the name of the business the first time it is asked for.
   *
   * @returns the four characters, such as `TLAP`
   */
  prefix(): string {
    const saved = this.#readPrefix.get(this.#tenantId, PREFIX_SETTING) as { value: string } | undefined;
    if (saved !== undefined) {
      return saved.value;
    }
    const derived = deriveCardFolioPrefix(this.#identity.businessName());
    this.#keepPrefix.run(this.#tenantId, PREFIX_SETTING, derived);
    return derived;
  }

  /**
   * Replaces the prefix. The counter goes on from where it was, so no folio is ever repeated.
   *
   * @param prefix four letters or digits in upper case, already checked with `parseCardFolioPrefix`
   */
  setPrefix(prefix: string): void {
    this.#replacePrefix.run(this.#tenantId, PREFIX_SETTING, prefix);
  }

  /**
   * Says which folio the next card payment will get, so the cashier can type it in the terminal before charging.
   *
   * @returns the folio, such as `TLAPC10000001`
   */
  peek(): string {
    const { highest } = this.#highestSequence.get(this.#tenantId) as { highest: number };
    const registerCode = this.#identity.registerCode() ?? PROVISIONAL_REGISTER_CODE;
    return formatCardFolio(this.prefix(), cardFolioRegisterSegment(registerCode), highest + 1);
  }
}
