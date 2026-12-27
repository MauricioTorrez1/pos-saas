import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StatementSync } from 'node:sqlite';

import type { UserSummary } from '../../shared/auth';
import {
  MAX_REPAIR_PHOTO_BYTES,
  MAX_REPAIR_PHOTOS,
  repairPhotoExtension,
  sniffRepairPhotoType,
  type AddRepairPhotoRequest,
  type AddRepairPhotoResult,
  type RepairPhotoSummary,
  type RepairPhotoType,
  type RepairPhotoUploadStatus,
} from '../../shared/repair-photos';
import { FINAL_REPAIR_STATUSES, type RepairOrder } from '../../shared/repairs';
import type { LocalStore } from '../local-store/local-store';
import { uuidV7 } from '../uuid-v7';

/** The folder, inside the data of the app, where the photos are kept. */
export const REPAIR_PHOTOS_FOLDER = 'repair-photos';

/** The longest reason of a failed upload the register keeps. */
const MAX_ERROR_LENGTH = 300;

/** What the book needs besides the database. */
export interface RepairPhotoBookDependencies {
  /** The folder of the photos, such as `<userData>/repair-photos`. */
  readonly directory: string;
  /** Finds an order, to refuse photos of an unknown or closed one. */
  readonly orders: { get(orderId: string): RepairOrder | null };
  readonly now?: () => Date;
}

/** A photo that still has to reach the core, with what the upload needs. */
export interface PendingRepairPhoto {
  readonly id: string;
  readonly orderId: string;
  readonly contentType: RepairPhotoType;
  readonly sha256: string;
  readonly takenAt: string;
  readonly takenBy: string;
  readonly attempts: number;
}

interface PhotoRow {
  readonly id: string;
  readonly order_id: string;
  readonly file_name: string;
  readonly content_type: RepairPhotoType;
  readonly size_bytes: number;
  readonly sha256: string;
  readonly taken_at: string;
  readonly taken_by: string;
  readonly taken_by_name: string | null;
  readonly upload_status: RepairPhotoUploadStatus;
  readonly attempts: number;
}

/**
 * The photos of the repair orders in this register (F2-18, ADR 0164). Each file is written whole to its folder before its
 * row exists, so a row always has its file; the row is the queue the uploader reads. A photo is never changed or deleted:
 * only its upload status moves.
 */
export class RepairPhotoBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #directory: string;
  readonly #orders: RepairPhotoBookDependencies['orders'];
  readonly #now: () => Date;
  readonly #insert: StatementSync;
  readonly #byOrder: StatementSync;
  readonly #byId: StatementSync;
  readonly #count: StatementSync;
  readonly #pending: StatementSync;
  readonly #setStatus: StatementSync;
  readonly #setFailure: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business of this register
   * @param deps the folder of the files and the orders
   */
  constructor(store: LocalStore, tenantId: string, { directory, orders, now = () => new Date() }: RepairPhotoBookDependencies) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#directory = directory;
    this.#orders = orders;
    this.#now = now;
    this.#insert = store.prepare(`
      INSERT INTO repair_photo (id, tenant_id, order_id, file_name, content_type, size_bytes, sha256, taken_at, taken_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const select = `
      SELECT p.id, p.order_id, p.file_name, p.content_type, p.size_bytes, p.sha256, p.taken_at, p.taken_by, u.name AS taken_by_name,
        p.upload_status, p.attempts
      FROM repair_photo p LEFT JOIN app_user u ON u.id = p.taken_by
      WHERE p.tenant_id = ?`;
    this.#byOrder = store.prepare(`${select} AND p.order_id = ? ORDER BY p.taken_at, p.id`);
    this.#byId = store.prepare(`${select} AND p.id = ?`);
    this.#count = store.prepare('SELECT count(*) AS photos FROM repair_photo WHERE tenant_id = ? AND order_id = ?');
    this.#pending = store.prepare(`${select} AND p.upload_status = 'pending' ORDER BY p.attempts, p.taken_at LIMIT ?`);
    this.#setStatus = store.prepare('UPDATE repair_photo SET upload_status = ?, uploaded_at = ?, last_error = ? WHERE tenant_id = ? AND id = ?');
    this.#setFailure = store.prepare('UPDATE repair_photo SET attempts = attempts + 1, last_error = ? WHERE tenant_id = ? AND id = ?');
  }

  /**
   * Keeps a photo the screen already compressed. Its real type is read from its bytes; the size and the count are limited
   * like in the core, so a photo the register keeps is one the core accepts.
   *
   * @param request the order, the declared type and the file
   * @param user who is signed in
   * @returns the photo, or why it was not kept
   */
  add(request: AddRepairPhotoRequest, user: UserSummary): AddRepairPhotoResult {
    const order = this.#orders.get(request.orderId);
    if (order === null) {
      return { status: 'invalid', message: 'La orden no existe.' };
    }
    if (FINAL_REPAIR_STATUSES.includes(order.status)) {
      return { status: 'order_closed' };
    }
    const problem = this.#problemOf(request);
    if (problem !== null) {
      return { status: 'invalid', message: problem };
    }
    if (this.#countOf(request.orderId) >= MAX_REPAIR_PHOTOS) {
      return { status: 'too_many' };
    }
    const id = uuidV7(this.#now().getTime());
    const fileName = `${id}.${repairPhotoExtension(request.contentType)}`;
    const folder = join(this.#directory, request.orderId);
    const path = join(folder, fileName);
    mkdirSync(folder, { recursive: true });
    // Written to a temporary name and renamed, so a cut leaves no half photo under the real name.
    writeFileSync(`${path}.part`, request.bytes);
    renameSync(`${path}.part`, path);
    const sha256 = createHash('sha256').update(request.bytes).digest('hex');
    try {
      this.#store.transaction(() => {
        // Counted again inside the transaction, so two quick taps never pass the limit together.
        if (this.#countOf(request.orderId) >= MAX_REPAIR_PHOTOS) {
          throw new TooManyPhotos();
        }
        this.#insert.run(id, this.#tenantId, request.orderId, fileName, request.contentType, request.bytes.length, sha256,
          this.#now().toISOString(), user.id);
      });
    } catch (error) {
      rmSync(path, { force: true });
      if (error instanceof TooManyPhotos) {
        return { status: 'too_many' };
      }
      throw error;
    }
    return { status: 'added', photo: this.#summary(this.#byId.get(this.#tenantId, id) as unknown as PhotoRow) };
  }

  /**
   * @param orderId the repair order
   * @returns its photos, oldest first
   */
  list(orderId: string): RepairPhotoSummary[] {
    return (this.#byOrder.all(this.#tenantId, orderId) as unknown as PhotoRow[]).map((row) => this.#summary(row));
  }

  /**
   * @param photoId the photo
   * @returns its file, or null if the register has no such photo or lost its file
   */
  read(photoId: string): Uint8Array | null {
    const row = this.#byId.get(this.#tenantId, photoId) as unknown as PhotoRow | undefined;
    if (row === undefined) {
      return null;
    }
    const path = join(this.#directory, row.order_id, row.file_name);
    return existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
  }

  /**
   * @param limit the most photos to return
   * @returns the photos that still wait for the core, those tried least first
   */
  pending(limit: number): PendingRepairPhoto[] {
    return (this.#pending.all(this.#tenantId, limit) as unknown as PhotoRow[]).map((row) => ({
      id: row.id,
      orderId: row.order_id,
      contentType: row.content_type,
      sha256: row.sha256,
      takenAt: row.taken_at,
      takenBy: row.taken_by,
      attempts: row.attempts,
    }));
  }

  /** @param photoId a photo the core now keeps */
  markUploaded(photoId: string): void {
    this.#setStatus.run('uploaded', this.#now().toISOString(), null, this.#tenantId, photoId);
  }

  /**
   * Stops trying a photo the core will never accept, and keeps why.
   *
   * @param photoId the photo
   * @param reason what the core answered
   */
  markRejected(photoId: string, reason: string): void {
    this.#setStatus.run('rejected', null, reason.slice(0, MAX_ERROR_LENGTH), this.#tenantId, photoId);
  }

  /**
   * Counts a failed try; the photo stays pending.
   *
   * @param photoId the photo
   * @param reason why it failed
   */
  markFailedAttempt(photoId: string, reason: string): void {
    this.#setFailure.run(reason.slice(0, MAX_ERROR_LENGTH), this.#tenantId, photoId);
  }

  #problemOf({ contentType, bytes }: AddRepairPhotoRequest): string | null {
    if (bytes.length === 0) {
      return 'La foto está vacía.';
    }
    if (bytes.length > MAX_REPAIR_PHOTO_BYTES) {
      return 'La foto pesa más de 2 MB.';
    }
    if (sniffRepairPhotoType(bytes) !== contentType) {
      return 'El archivo no es una foto JPEG, PNG o WebP.';
    }
    return null;
  }

  #countOf(orderId: string): number {
    return Number((this.#count.get(this.#tenantId, orderId) as { photos: number | bigint }).photos);
  }

  #summary(row: PhotoRow): RepairPhotoSummary {
    return {
      id: row.id,
      orderId: row.order_id,
      contentType: row.content_type,
      sizeBytes: row.size_bytes,
      takenAt: row.taken_at,
      takenByName: row.taken_by_name ?? 'Usuario',
      uploadStatus: row.upload_status,
    };
  }
}

/** Thrown inside the transaction to undo it when the order filled up meanwhile. */
class TooManyPhotos extends Error {}

