import type { BusinessSetup } from '../../shared/dining';
import { SyncTransportError } from '../sync/sync-transport';

/** How the register asks the core for the setup of its modules. */
export interface BusinessSetupTransport {
  /**
   * @returns the modules, the tables of this branch and the kitchen stations
   * @throws SyncTransportError if there was no usable answer: 404 while the core predates V57
   */
  businessSetup(): Promise<BusinessSetup>;
}

/**
 * Reads the setup of the modules whole and replaces the copy of the register (ADR 0157). A core that predates it answers
 * 404: the register keeps what it had, so the core and the registers can be updated in any order.
 */
export class BusinessSetupPuller {
  readonly #transport: BusinessSetupTransport;
  readonly #save: (setup: BusinessSetup) => void;

  /**
   * @param transport how to reach the core
   * @param save where the setup is written
   */
  constructor(transport: BusinessSetupTransport, save: (setup: BusinessSetup) => void) {
    this.#transport = transport;
    this.#save = save;
  }

  /**
   * Reads and saves the setup once.
   *
   * @returns why it failed, or null when it was saved or the core does not have it yet. It never throws.
   */
  async pull(): Promise<Error | null> {
    try {
      this.#save(await this.#transport.businessSetup());
      return null;
    } catch (error) {
      if (error instanceof SyncTransportError && error.status === 404) {
        return null;
      }
      return error instanceof Error ? error : new Error(String(error));
    }
  }
}
