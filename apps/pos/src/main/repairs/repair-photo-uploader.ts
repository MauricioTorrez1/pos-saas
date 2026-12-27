import type { SyncLoops } from '../sync/start-sync';
import { SyncScheduler } from '../sync/sync-scheduler';
import type { PendingRepairPhoto, RepairPhotoBook } from './repair-photo-book';

const DEFAULT_TIMEOUT_MS = 60_000;
/** The most photos one run uploads, so a register with many waiting photos never holds the line for long. */
const PHOTOS_PER_RUN = 5;

/** What the core answered to one photo. */
export type PhotoUploadAnswer =
  /** The core keeps it now, or kept it before. */
  | { readonly kind: 'stored' }
  /** The core does not have the order yet: the photo waits for the outbox. */
  | { readonly kind: 'order_not_synced' }
  /** The core will never accept it (409, 413, 415, 422 or 400). */
  | { readonly kind: 'rejected'; readonly reason: string };

/** Thrown when the core cannot be reached or cannot keep photos now; the run stops and the loop waits longer. */
export class PhotoUploadError extends Error {
  /**
   * @param message what failed, never with the credential
   * @param status the HTTP status, or null without an answer
   */
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'PhotoUploadError';
  }
}

/** Sends one photo to the core. */
export interface PhotoUploadTransport {
  upload(photo: PendingRepairPhoto, bytes: Uint8Array): Promise<PhotoUploadAnswer>;
}

/** What `HttpPhotoUploadTransport` needs. */
export interface HttpPhotoUploadTransportOptions {
  /** Address of the core, such as `https://core.example.com`. */
  readonly baseUrl: string;
  /** The device credential of this register (ADR 0054); it only goes in `Authorization` and is never logged. */
  readonly deviceToken?: string;
  readonly timeoutMs?: number;
  /** Replaces `fetch`. Only tests pass it. */
  readonly fetchImpl?: typeof fetch;
}

/** Uploads a photo with `PUT /repairs/{orderId}/photos/{photoId}` and the device credential (ADR 0164). */
export class HttpPhotoUploadTransport implements PhotoUploadTransport {
  readonly #root: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #auth: Record<string, string>;

  /** @param options where the core is and the credential of this register */
  constructor({ baseUrl, deviceToken, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch }: HttpPhotoUploadTransportOptions) {
    this.#root = baseUrl.replace(/\/+$/, '');
    this.#timeoutMs = timeoutMs;
    this.#fetch = fetchImpl;
    const token = deviceToken?.trim();
    this.#auth = token === undefined || token === '' ? {} : { Authorization: `Device ${token}` };
  }

  /** {@inheritDoc PhotoUploadTransport.upload} */
  async upload(photo: PendingRepairPhoto, bytes: Uint8Array): Promise<PhotoUploadAnswer> {
    const query = new URLSearchParams({ takenAt: photo.takenAt, takenBy: photo.takenBy });
    const url = `${this.#root}/repairs/${encodeURIComponent(photo.orderId)}/photos/${encodeURIComponent(photo.id)}?${query}`;
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': photo.contentType, Accept: 'application/json', ...this.#auth },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      throw new PhotoUploadError('The core could not be reached', null);
    }
    if (response.status === 200 || response.status === 201) {
      return { kind: 'stored' };
    }
    if (response.status === 404) {
      return { kind: 'order_not_synced' };
    }
    if ([400, 409, 413, 415, 422].includes(response.status)) {
      return { kind: 'rejected', reason: `The core answered ${String(response.status)}${await codeOf(response)}` };
    }
    throw new PhotoUploadError(`The core answered ${String(response.status)}`, response.status);
  }
}

async function codeOf(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { code?: unknown };
    return typeof body.code === 'string' && /^[a-z_]{1,60}$/.test(body.code) ? ` (${body.code})` : '';
  } catch {
    return '';
  }
}

/** The part of the photo book the uploader uses. */
export type UploadQueue = Pick<RepairPhotoBook, 'pending' | 'read' | 'markUploaded' | 'markRejected' | 'markFailedAttempt'>;

/** How a run of the uploader ended. */
export interface PhotoUploadOutcome {
  readonly uploaded: number;
  readonly failure: Error | null;
}

/**
 * Uploads the photos that wait in the register, a few at a time (F2-18, ADR 0164). A photo of an order the core does not have
 * yet waits for the next run; one the core refuses for good is marked and never tried again; a core that cannot be reached
 * stops the run, so the loop waits longer before the next one. Nothing here touches a sale.
 */
export class RepairPhotoUploader {
  readonly #book: UploadQueue;
  readonly #transport: PhotoUploadTransport;

  /**
   * @param book the photos of this register
   * @param transport how a photo reaches the core
   */
  constructor(book: UploadQueue, transport: PhotoUploadTransport) {
    this.#book = book;
    this.#transport = transport;
  }

  /** @returns how many photos reached the core and why the run stopped, if it failed */
  async pushPending(): Promise<PhotoUploadOutcome> {
    let uploaded = 0;
    for (const photo of this.#book.pending(PHOTOS_PER_RUN)) {
      const bytes = this.#book.read(photo.id);
      if (bytes === null) {
        this.#book.markRejected(photo.id, 'The file of the photo is missing in this register');
        continue;
      }
      let answer: PhotoUploadAnswer;
      try {
        answer = await this.#transport.upload(photo, bytes);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        this.#book.markFailedAttempt(photo.id, failure.message);
        return { uploaded, failure };
      }
      if (answer.kind === 'stored') {
        this.#book.markUploaded(photo.id);
        uploaded += 1;
      } else if (answer.kind === 'rejected') {
        this.#book.markRejected(photo.id, answer.reason);
      } else {
        this.#book.markFailedAttempt(photo.id, 'The core does not have the order yet');
      }
    }
    return { uploaded, failure: null };
  }
}

/** How often the photos are tried while uploads work; a failure waits longer, like the sync. */
export const PHOTO_UPLOAD_INTERVAL_MS = 30_000;

/**
 * Starts the loop that uploads the photos. It runs apart from the sync, so a slow photo never delays a sale or the outbox.
 *
 * @param queue the photo book, or null while it does not exist yet
 * @param transport how a photo reaches the core
 * @returns the running loop
 */
export function startRepairPhotoUploads(queue: () => UploadQueue | null, transport: PhotoUploadTransport): SyncLoops {
  const scheduler = new SyncScheduler<PhotoUploadOutcome>({
    synchronizer: {
      pushPending: async () => {
        const book = queue();
        return book === null ? { uploaded: 0, failure: null } : new RepairPhotoUploader(book, transport).pushPending();
      },
    },
    intervalMs: PHOTO_UPLOAD_INTERVAL_MS,
    onRun: (outcome) => {
      if (outcome.failure !== null) {
        console.warn(`Repair photos are waiting: ${outcome.failure.message}`);
      }
    },
  });
  scheduler.start();
  return { stop: () => scheduler.stop(), nudge: () => scheduler.nudge() };
}

/**
 * Joins the loops of the sync with the loop of the photos, so they stop and wake up together.
 *
 * @param sync the loops of the sync, or null without a core
 * @param photos the loop of the photos
 * @returns both, as one
 */
export function combineLoops(sync: SyncLoops | null, photos: SyncLoops): SyncLoops {
  return {
    stop: () => {
      sync?.stop();
      photos.stop();
    },
    nudge: () => {
      sync?.nudge();
      photos.nudge();
    },
  };
}
