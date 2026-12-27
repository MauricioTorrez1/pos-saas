import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import { MAX_REPAIR_PHOTO_BYTES, MAX_REPAIR_PHOTOS, sniffRepairPhotoType } from '../../shared/repair-photos';
import type { RepairOrder, RepairStatus } from '../../shared/repairs';
import { LocalStore } from '../local-store/local-store';
import { RepairPhotoBook, type PendingRepairPhoto } from './repair-photo-book';
import { HttpPhotoUploadTransport, PhotoUploadError, RepairPhotoUploader, type PhotoUploadAnswer, type PhotoUploadTransport } from './repair-photo-uploader';
import { parseAddRepairPhotoRequest } from './repairs-ipc';

const TENANT = 'tenant-a';
const ORDER = '0190f0d0-0000-7000-8000-0000000000a1';
const CASHIER: UserSummary = { id: '0190f0d0-0000-7000-8000-000000000002', name: 'Ana', role: 'cashier' };
const SECRET = 'tenant-a.device-secret';

/** A tiny JPEG: the start marker, one empty segment and the end. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

let directory: string;
let store: LocalStore;
let status: RepairStatus;
let book: RepairPhotoBook;

function orderWith(current: RepairStatus): RepairOrder {
  return { id: ORDER, status: current } as RepairOrder;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'repair-photos-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  store.prepare("INSERT INTO app_user (id, tenant_id, name, role, pin_hash, created_at) VALUES (?, ?, 'Ana', 'cashier', 'x', '2026-01-01T00:00:00.000Z')").run(CASHIER.id, TENANT);
  store
    .prepare(
      `INSERT INTO repair_order (id, tenant_id, folio, idempotency_key, customer_name, customer_phone, device, reported_fault, deposit_cents, received_by, received_at)
       VALUES (?, ?, 'TLAP-RC1-00001', 'key', 'Rosa', '5512345678', 'Taladro', 'No enciende', 0, ?, '2026-12-27T16:00:00.000Z')`,
    )
    .run(ORDER, TENANT, CASHIER.id);
  status = 'received';
  book = new RepairPhotoBook(store, TENANT, {
    directory: join(directory, 'repair-photos'),
    orders: { get: (orderId) => (orderId === ORDER ? orderWith(status) : null) },
  });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('RepairPhotoBook (F2-18, ADR 0164)', () => {
  it('keeps the file in its own folder, outside the database, and the row waits to be uploaded', () => {
    const result = book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG }, CASHIER);

    expect(result.status).toBe('added');
    const photo = result.status === 'added' ? result.photo : null;
    expect(photo).toMatchObject({ orderId: ORDER, contentType: 'image/jpeg', sizeBytes: JPEG.length, takenByName: 'Ana', uploadStatus: 'pending' });
    const file = join(directory, 'repair-photos', ORDER, `${photo!.id}.jpg`);
    expect(readFileSync(file)).toEqual(Buffer.from(JPEG));
    expect(readdirSync(join(directory, 'repair-photos', ORDER)).some((name) => name.endsWith('.part'))).toBe(false);
    expect(book.read(photo!.id)).toEqual(JPEG);
    expect(book.list(ORDER)).toEqual([photo]);
    const pending = book.pending(10);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pending[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
  });

  it('refuses what is not a photo, what lies about its type and what weighs too much', () => {
    expect(book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: new Uint8Array() }, CASHIER)).toEqual({ status: 'invalid', message: 'La foto está vacía.' });
    expect(book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: PNG }, CASHIER).status).toBe('invalid');
    expect(book.add({ orderId: ORDER, contentType: 'image/png', bytes: new TextEncoder().encode('<svg/>') }, CASHIER).status).toBe('invalid');
    const big = new Uint8Array(MAX_REPAIR_PHOTO_BYTES + 1);
    big.set(JPEG);
    expect(book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: big }, CASHIER)).toEqual({ status: 'invalid', message: 'La foto pesa más de 2 MB.' });
    expect(book.list(ORDER)).toEqual([]);
  });

  it('keeps at most ten photos per order, and none on a closed or unknown order', () => {
    for (let index = 0; index < MAX_REPAIR_PHOTOS; index += 1) {
      expect(book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG }, CASHIER).status).toBe('added');
    }
    expect(book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG }, CASHIER)).toEqual({ status: 'too_many' });

    status = 'delivered';
    expect(book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG }, CASHIER)).toEqual({ status: 'order_closed' });
    expect(book.add({ orderId: 'nope', contentType: 'image/jpeg', bytes: JPEG }, CASHIER).status).toBe('invalid');
  });

  it('never changes nor deletes a photo; only its upload status moves', () => {
    const result = book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG }, CASHIER);
    const id = result.status === 'added' ? result.photo.id : '';

    expect(() => store.prepare('DELETE FROM repair_photo WHERE id = ?').run(id)).toThrow(/never deleted/);
    expect(() => store.prepare("UPDATE repair_photo SET sha256 = ? WHERE id = ?").run('0'.repeat(64), id)).toThrow(/never changes/);
    book.markUploaded(id);
    expect(book.list(ORDER)[0]!.uploadStatus).toBe('uploaded');
    expect(book.pending(10)).toEqual([]);
  });

  it('says it has no file for a photo it does not know', () => {
    expect(book.read('0190f0d0-0000-7000-8000-0000000000ff')).toBeNull();
  });
});

describe('RepairPhotoUploader', () => {
  function addPhoto(): string {
    const result = book.add({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG }, CASHIER);
    return result.status === 'added' ? result.photo.id : '';
  }

  function transport(answer: (photo: PendingRepairPhoto) => PhotoUploadAnswer | Error): PhotoUploadTransport & { calls: PendingRepairPhoto[] } {
    const calls: PendingRepairPhoto[] = [];
    return {
      calls,
      upload: (photo) => {
        calls.push(photo);
        const outcome = answer(photo);
        return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome);
      },
    };
  }

  it('marks a stored photo as uploaded and never sends it again', async () => {
    const id = addPhoto();
    const core = transport(() => ({ kind: 'stored' }));

    expect(await new RepairPhotoUploader(book, core).pushPending()).toEqual({ uploaded: 1, failure: null });
    expect(await new RepairPhotoUploader(book, core).pushPending()).toEqual({ uploaded: 0, failure: null });
    expect(core.calls.map((photo) => photo.id)).toEqual([id]);
    expect(book.list(ORDER)[0]!.uploadStatus).toBe('uploaded');
  });

  it('keeps waiting while the core does not have the order, and stops trying a photo the core refuses', async () => {
    const waiting = addPhoto();
    const refused = addPhoto();
    const core = transport((photo) => (photo.id === waiting ? { kind: 'order_not_synced' } : { kind: 'rejected', reason: 'The core answered 415' }));

    await new RepairPhotoUploader(book, core).pushPending();

    expect(book.pending(10).map((photo) => photo.id)).toEqual([waiting]);
    expect(book.pending(10)[0]!.attempts).toBe(1);
    expect(book.list(ORDER).find((photo) => photo.id === refused)!.uploadStatus).toBe('rejected');
  });

  it('stops the run when the core cannot be reached, so the loop waits longer', async () => {
    addPhoto();
    addPhoto();
    const core = transport(() => new PhotoUploadError('The core could not be reached', null));

    const outcome = await new RepairPhotoUploader(book, core).pushPending();

    expect(outcome.failure).toBeInstanceOf(PhotoUploadError);
    expect(core.calls).toHaveLength(1);
    expect(book.pending(10)).toHaveLength(2);
  });

  it('gives up a photo whose file was lost', async () => {
    const id = addPhoto();
    rmSync(join(directory, 'repair-photos', ORDER, `${id}.jpg`));
    const core = transport(() => ({ kind: 'stored' }));

    await new RepairPhotoUploader(book, core).pushPending();

    expect(core.calls).toEqual([]);
    expect(book.list(ORDER)[0]!.uploadStatus).toBe('rejected');
  });
});

describe('HttpPhotoUploadTransport', () => {
  const photo: PendingRepairPhoto = {
    id: '0190f0d0-0000-7000-8000-0000000000b1',
    orderId: ORDER,
    contentType: 'image/jpeg',
    sha256: 'a'.repeat(64),
    takenAt: '2026-12-27T16:00:00.000Z',
    takenBy: CASHIER.id,
    attempts: 0,
  };

  function answering(status: number, body: unknown = {}): ReturnType<typeof vi.fn<typeof fetch>> {
    return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  }

  it('puts the photo with its type, its moment and the device credential', async () => {
    const fetchImpl = answering(201);
    const answer = await new HttpPhotoUploadTransport({ baseUrl: 'https://core.example.com/', deviceToken: SECRET, fetchImpl }).upload(photo, JPEG);

    expect(answer).toEqual({ kind: 'stored' });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(
      `https://core.example.com/repairs/${ORDER}/photos/${photo.id}?takenAt=2026-12-27T16%3A00%3A00.000Z&takenBy=${CASHIER.id}`,
    );
    expect(init?.method).toBe('PUT');
    expect(init?.headers).toMatchObject({ 'Content-Type': 'image/jpeg', Authorization: `Device ${SECRET}` });
  });

  it('reads 200 as stored, 404 as an order still on its way, and a refusal with its code', async () => {
    expect(await new HttpPhotoUploadTransport({ baseUrl: 'http://core', fetchImpl: answering(200) }).upload(photo, JPEG)).toEqual({ kind: 'stored' });
    expect(await new HttpPhotoUploadTransport({ baseUrl: 'http://core', fetchImpl: answering(404) }).upload(photo, JPEG)).toEqual({ kind: 'order_not_synced' });
    expect(await new HttpPhotoUploadTransport({ baseUrl: 'http://core', fetchImpl: answering(415, { code: 'photo_type_mismatch' }) }).upload(photo, JPEG)).toEqual({
      kind: 'rejected',
      reason: 'The core answered 415 (photo_type_mismatch)',
    });
  });

  it('fails without naming the credential when the core cannot keep photos now', async () => {
    const unavailable = new HttpPhotoUploadTransport({ baseUrl: 'http://core', deviceToken: SECRET, fetchImpl: answering(503) });
    await expect(unavailable.upload(photo, JPEG)).rejects.toMatchObject({ status: 503 });
    const offline = new HttpPhotoUploadTransport({ baseUrl: 'http://core', deviceToken: SECRET, fetchImpl: vi.fn<typeof fetch>(() => Promise.reject(new TypeError(SECRET))) });
    await expect(offline.upload(photo, JPEG)).rejects.toSatisfy((error: Error) => error instanceof PhotoUploadError && !error.message.includes(SECRET));
  });
});

describe('parseAddRepairPhotoRequest and sniffRepairPhotoType', () => {
  it('takes only an order, an allowed type and bytes within the limit', () => {
    expect(parseAddRepairPhotoRequest({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG })).toEqual({ orderId: ORDER, contentType: 'image/jpeg', bytes: JPEG });
    expect(() => parseAddRepairPhotoRequest({ orderId: ORDER, contentType: 'image/gif', bytes: JPEG })).toThrow(TypeError);
    expect(() => parseAddRepairPhotoRequest({ orderId: ORDER, contentType: 'image/jpeg', bytes: 'not bytes' })).toThrow(TypeError);
    expect(() => parseAddRepairPhotoRequest({ orderId: ORDER, contentType: 'image/jpeg', bytes: new Uint8Array(MAX_REPAIR_PHOTO_BYTES + 1) })).toThrow(TypeError);
  });

  it('reads the type from the first bytes', () => {
    expect(sniffRepairPhotoType(JPEG)).toBe('image/jpeg');
    expect(sniffRepairPhotoType(PNG)).toBe('image/png');
    expect(sniffRepairPhotoType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffRepairPhotoType(new TextEncoder().encode('GIF89a'))).toBeNull();
  });
});

