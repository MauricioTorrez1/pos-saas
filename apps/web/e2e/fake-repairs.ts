/**
 * The repair endpoints of the core that the panel reads (`/repairs`, ADR 0164, ADR 0167), in memory, for the Playwright
 * tests. It keeps the contract the panel relies on: only the owner and the manager, a 403 on the photos for a role without
 * `repair.photo.view`, and photo addresses that expire. The addresses point at this same server, which answers a tiny PNG.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CoreContext } from './fake-core.ts';

/** The order with photos, the one without, and the one whose customer was erased. */
export const REPAIR_WITH_PHOTOS = '0194f000-0000-7000-8000-0000000e0001';
export const REPAIR_WITHOUT_PHOTOS = '0194f000-0000-7000-8000-0000000e0002';
export const REPAIR_ERASED = '0194f000-0000-7000-8000-0000000e0003';

/** A transparent 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

interface RepairsControl {
  /** How long a signed address lasts, in seconds. */
  photoTtlSeconds: number;
  /** Answers 403 on the photos, like a custom role without `repair.photo.view`. */
  photosForbidden: boolean;
  /** Answers 503 on the photos, like a storage that does not answer. */
  storageDown: boolean;
}

const defaults = (): RepairsControl => ({ photoTtlSeconds: 300, photosForbidden: false, storageDown: false });
let control = defaults();
let signatures = 0;

const ORDERS = [
  {
    id: REPAIR_WITH_PHOTOS,
    folio: 'TLAP-RC1-00003',
    customerName: 'Ana López',
    customerPhone: '5512345678',
    device: 'Taladro rotomartillo',
    serialNumber: 'TR-889',
    accessories: 'Maletín',
    reportedFault: 'No enciende',
    condition: 'Carcasa rayada',
    estimateCents: 45000,
    depositCents: 10000,
    status: 'quoted',
    statusAt: '2026-12-27T18:00:00Z',
    receivedAt: '2026-12-27T16:00:00Z',
    customerErased: false,
  },
  {
    id: REPAIR_WITHOUT_PHOTOS,
    folio: 'TLAP-RC1-00002',
    customerName: 'Beto Ruiz',
    customerPhone: '5587654321',
    device: 'Esmeriladora',
    serialNumber: null,
    accessories: null,
    reportedFault: 'Hace ruido',
    condition: null,
    estimateCents: null,
    depositCents: 0,
    status: 'received',
    statusAt: '2026-12-26T16:00:00Z',
    receivedAt: '2026-12-26T16:00:00Z',
    customerErased: false,
  },
  {
    id: REPAIR_ERASED,
    folio: 'TLAP-RC1-00001',
    customerName: 'Cliente borrado',
    customerPhone: null,
    device: 'Sierra caladora',
    serialNumber: null,
    accessories: null,
    reportedFault: 'No corta',
    condition: null,
    estimateCents: null,
    depositCents: 0,
    status: 'delivered',
    statusAt: '2026-12-25T16:00:00Z',
    receivedAt: '2026-12-24T16:00:00Z',
    customerErased: true,
  },
];

/** Puts the fake back as it starts. */
export function resetRepairs(): void {
  control = defaults();
  signatures = 0;
}

/**
 * Answers the photo files and the control of this fake, which need no token.
 *
 * @returns `true` when it answered.
 */
export async function handleRepairFiles(request: IncomingMessage, url: URL, response: ServerResponse, readBody: () => Promise<string>): Promise<boolean> {
  if (url.pathname === '/__repairs' && request.method === 'POST') {
    control = { ...control, ...(JSON.parse(await readBody()) as Partial<RepairsControl>) };
    response.writeHead(204).end();
    return true;
  }
  if (url.pathname.startsWith('/__repair-photo/') && request.method === 'GET') {
    const expires = Number(url.searchParams.get('expires'));
    if (!Number.isFinite(expires) || expires < Date.now()) {
      response.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":"expired"}');
      return true;
    }
    response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(PNG);
    return true;
  }
  return false;
}

function photosOf(id: string, origin: string): unknown {
  if (id === REPAIR_ERASED) {
    return { photos: [], erasedAt: '2026-12-26T12:00:00Z' };
  }
  if (id !== REPAIR_WITH_PHOTOS) {
    return { photos: [], erasedAt: null };
  }
  signatures += 1;
  const expires = Date.now() + control.photoTtlSeconds * 1000;
  return {
    erasedAt: null,
    photos: ['p1', 'p2', 'p3'].map((name, index) => ({
      id: `0194f000-0000-7000-8000-0000000f000${String(index + 1)}`,
      contentType: 'image/png',
      sizeBytes: PNG.length,
      sha256: 'a'.repeat(64),
      takenAt: `2026-12-27T16:0${String(index)}:00Z`,
      takenBy: '0194f000-0000-7000-8000-000000000001',
      url: `${origin}/__repair-photo/${name}.png?expires=${String(expires)}&signature=${String(signatures)}`,
      urlExpiresAt: new Date(expires).toISOString(),
    })),
  };
}

/**
 * Answers `GET /repairs`, `GET /repairs/{id}` and `GET /repairs/{id}/photos`.
 *
 * @returns `true` when it answered.
 */
export function handleRepairs(request: IncomingMessage, url: URL, context: CoreContext, origin: string): boolean {
  const match = /^\/repairs(?:\/([0-9a-f-]{36})(\/photos)?)?$/.exec(url.pathname);
  if (match === null || request.method !== 'GET') {
    return false;
  }
  if (context.role === null) {
    context.send(401);
    return true;
  }
  if (context.role !== 'owner' && context.role !== 'manager') {
    context.send(403, { code: 'forbidden' });
    return true;
  }
  const [, id, photos] = match;
  if (id === undefined) {
    const query = (url.searchParams.get('q') ?? '').toLowerCase();
    const items = ORDERS.filter((order) => query === '' || order.folio.toLowerCase().includes(query)
      || (!order.customerErased && order.customerName.toLowerCase().includes(query)));
    context.send(200, { items, page: 0, size: 50, total: items.length });
    return true;
  }
  const order = ORDERS.find((candidate) => candidate.id === id);
  if (order === undefined) {
    context.send(404, { code: 'repair_order_not_found' });
    return true;
  }
  if (photos === undefined) {
    context.send(200, order);
  } else if (control.photosForbidden) {
    context.send(403, { code: 'forbidden' });
  } else if (control.storageDown) {
    context.send(503, { code: 'photo_storage_unavailable' });
  } else {
    context.send(200, photosOf(id, origin));
  }
  return true;
}
