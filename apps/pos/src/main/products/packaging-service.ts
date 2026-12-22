import type { StatementSync } from 'node:sqlite';

import {
  MAX_PACKAGINGS_PER_PRODUCT,
  problemWithPackaging,
  type ProductPackaging,
  type RemovePackagingResult,
  type SavePackagingRequest,
  type SavePackagingResult,
} from '../../shared/packaging';
import type { UserSummary } from '../../shared/auth';
import type { AuditLog } from '../audit/audit-log';
import { isRefusal, OwnerGate } from '../auth/owner-gate';
import type { AuthService } from '../auth/auth-service';
import type { LocalStore } from '../local-store/local-store';
import type { ProductCatalog } from '../local-store/product-catalog';
import type { ProductReader } from './product-reader';
import { uuidV7 } from '../uuid-v7';

/**
 * The packagings of the products (E1-71, ADR 0106): a package of 100 screws, a box of 500. Changing them is a change of the
 * catalog, so it follows the rule of the owner (ADR 0047) and goes to the audit log. They are settings of this register,
 * like the price lists of the club; a sale line keeps the name and the size of its package, so removing one never changes
 * a past sale.
 */
export class PackagingService {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #auth: Pick<AuthService, 'currentUser'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #gate: OwnerGate;
  readonly #catalog: Pick<ProductCatalog, 'findById' | 'packagingsOf'>;
  readonly #reader: Pick<ProductReader, 'codeOwner'>;
  readonly #insert: StatementSync;
  readonly #update: StatementSync;
  readonly #remove: StatementSync;
  readonly #find: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business whose packagings these are
   * @param auth who is signed in and who can approve with a PIN
   * @param audit where every change and refusal is written
   * @param catalog the products and their packagings
   * @param reader who owns a barcode, among products and packagings
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>,
    audit: Pick<AuditLog, 'record'>,
    catalog: Pick<ProductCatalog, 'findById' | 'packagingsOf'>,
    reader: Pick<ProductReader, 'codeOwner'>,
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#auth = auth;
    this.#audit = audit;
    this.#gate = new OwnerGate(auth, audit);
    this.#catalog = catalog;
    this.#reader = reader;
    this.#insert = store.prepare(`
      INSERT INTO product_packaging (id, tenant_id, product_id, name, units_milli, barcode, package_price_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#update = store.prepare(`
      UPDATE product_packaging SET name = ?, units_milli = ?, barcode = ?, package_price_cents = ?
      WHERE tenant_id = ? AND id = ? AND product_id = ?
    `);
    this.#remove = store.prepare('DELETE FROM product_packaging WHERE tenant_id = ? AND id = ?');
    this.#find = store.prepare('SELECT product_id, name FROM product_packaging WHERE tenant_id = ? AND id = ?');
  }

  /**
   * Lists the packagings of a product.
   *
   * @param productId the UUIDv7 of the product
   * @returns its packagings, smallest first
   */
  list(productId: string): ProductPackaging[] {
    return this.#catalog.packagingsOf(productId);
  }

  /**
   * Adds or changes a packaging. Nothing is written unless all of it is valid and an owner approved it.
   *
   * @param request the packaging as it should be
   * @returns the packagings of the product afterwards, or why nothing was written
   * @throws Error if nobody is signed in
   */
  save(request: SavePackagingRequest): SavePackagingResult {
    const user = this.#requireUser();
    const product = this.#catalog.findById(request.productId, { includeInactive: true });
    if (product === null) {
      return { status: 'not_found' };
    }
    const existing = this.#catalog.packagingsOf(product.id);
    const current = request.packagingId === undefined ? null : (existing.find((packaging) => packaging.id === request.packagingId) ?? null);
    if (request.packagingId !== undefined && current === null) {
      return { status: 'not_found' };
    }
    const problem = problemWithPackaging(request, product.unit) ?? this.#problemWithSize(request, existing, current);
    if (problem !== null) {
      return { status: 'invalid', message: problem };
    }
    const barcode = request.barcode?.trim() ?? null;
    if (barcode !== null && barcode !== current?.barcode) {
      // The product's own code, or another presentation's, may be repeated: the scan then asks which one (E1-85).
      const owner = this.#reader.codeOwner(barcode);
      if (owner !== null && owner.productId !== product.id) {
        return { status: 'duplicate_code', code: barcode, ownerName: owner.productName };
      }
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'product.packaging_denied',
      entity: 'product',
      entityId: product.id,
      deniedDetail: `tried to save the packaging «${request.name.trim()}» of ${product.name}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const name = request.name.trim();
    const detail = `${name}: ${request.unitsMilli} thousandths of ${product.unit}, barcode ${barcode ?? 'none'}, package price ${request.packagePriceCents ?? 'units at the product price'} cents; approved by ${approval.ownerId}`;
    this.#store.transaction(() => {
      if (current === null) {
        const id = uuidV7();
        this.#insert.run(id, this.#tenantId, product.id, name, request.unitsMilli, barcode, request.packagePriceCents, new Date().toISOString());
        this.#audit.record({ userId: user.id, action: 'product.packaging_added', entity: 'product', entityId: product.id, detail: `${product.name} · ${detail}` });
      } else {
        this.#update.run(name, request.unitsMilli, barcode, request.packagePriceCents, this.#tenantId, current.id, product.id);
        this.#audit.record({ userId: user.id, action: 'product.packaging_changed', entity: 'product', entityId: product.id, detail: `${product.name} · ${detail}` });
      }
    });
    return { status: 'saved', packagings: this.#catalog.packagingsOf(product.id) };
  }

  /**
   * Removes a packaging. The sales that sold it keep its name and size on their lines.
   *
   * @param request the packaging and the PIN, when a cashier asks
   * @returns the packagings of the product afterwards, or why nothing was removed
   * @throws Error if nobody is signed in
   */
  remove(request: { readonly packagingId: string; readonly ownerPin?: string }): RemovePackagingResult {
    const user = this.#requireUser();
    const row = this.#find.get(this.#tenantId, request.packagingId) as { product_id: string; name: string } | undefined;
    if (row === undefined) {
      return { status: 'not_found' };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'product.packaging_denied',
      entity: 'product',
      entityId: row.product_id,
      deniedDetail: `tried to remove the packaging «${row.name}»`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    this.#store.transaction(() => {
      this.#remove.run(this.#tenantId, request.packagingId);
      this.#audit.record({
        userId: user.id,
        action: 'product.packaging_removed',
        entity: 'product',
        entityId: row.product_id,
        detail: `${row.name}; approved by ${approval.ownerId}`,
      });
    });
    return { status: 'removed', packagings: this.#catalog.packagingsOf(row.product_id) };
  }

  /** Two packagings of a product with the same size would be the same choice twice. */
  #problemWithSize(request: SavePackagingRequest, existing: readonly ProductPackaging[], current: ProductPackaging | null): string | null {
    const others = existing.filter((packaging) => packaging.id !== current?.id);
    if (current === null && others.length >= MAX_PACKAGINGS_PER_PRODUCT) {
      return `Un producto lleva hasta ${MAX_PACKAGINGS_PER_PRODUCT} presentaciones.`;
    }
    const sameSize = others.find((packaging) => packaging.unitsMilli === request.unitsMilli);
    return sameSize === undefined ? null : `«${sameSize.name}» ya trae esa cantidad. Cámbiala o edita esa presentación.`;
  }

  #requireUser(): UserSummary {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('Changing a packaging needs a person signed in');
    }
    return user;
  }
}
