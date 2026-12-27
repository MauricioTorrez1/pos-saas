/**
 * The photos a register takes when it receives a device for repair (F2-18, ADR 0164). The file stays in a folder of the
 * register, outside SQLite, until it reaches the private storage of the core; the screen always shows it from that folder.
 */

/** The largest photo the register keeps and the core accepts: 2 MiB. A compressed photo weighs a few hundred KB. */
export const MAX_REPAIR_PHOTO_BYTES = 2 * 1024 * 1024;
/** The most photos one order keeps, the same limit as the core. */
export const MAX_REPAIR_PHOTOS = 10;
/** The longest side, in pixels, of a photo after the register compresses it. */
export const REPAIR_PHOTO_MAX_SIDE = 1600;
/** The JPEG quality of a compressed photo. */
export const REPAIR_PHOTO_QUALITY = 0.82;

export const REPAIR_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type RepairPhotoType = (typeof REPAIR_PHOTO_TYPES)[number];

/** Whether a photo already reached the core, still waits, or the core refused it for good. */
export type RepairPhotoUploadStatus = 'pending' | 'uploaded' | 'rejected';

export const REPAIR_PHOTO_UPLOAD_LABELS: Readonly<Record<RepairPhotoUploadStatus, string>> = {
  pending: 'En la caja, se sube al haber internet',
  uploaded: 'Respaldada en la nube',
  rejected: 'El servidor no la aceptó',
};

/** A photo as the screen lists it. */
export interface RepairPhotoSummary {
  readonly id: string;
  readonly orderId: string;
  readonly contentType: RepairPhotoType;
  readonly sizeBytes: number;
  readonly takenAt: string;
  readonly takenByName: string;
  readonly uploadStatus: RepairPhotoUploadStatus;
}

/** What the screen sends to keep a photo, already compressed. */
export interface AddRepairPhotoRequest {
  readonly orderId: string;
  readonly contentType: RepairPhotoType;
  readonly bytes: Uint8Array;
}

export type AddRepairPhotoResult =
  | { readonly status: 'added'; readonly photo: RepairPhotoSummary }
  | { readonly status: 'invalid'; readonly message: string }
  | { readonly status: 'too_many' }
  | { readonly status: 'order_closed' };

export const REPAIR_PHOTO_CHANNELS = {
  list: 'repair-photos:list',
  add: 'repair-photos:add',
  read: 'repair-photos:read',
} as const;

/** The bridge of the repair photos. */
export interface RepairPhotosApi {
  list(orderId: string): Promise<RepairPhotoSummary[]>;
  add(request: AddRepairPhotoRequest): Promise<AddRepairPhotoResult>;
  /** @returns the file of a photo, or null if the register no longer has it */
  read(photoId: string): Promise<Uint8Array | null>;
}

/**
 * Tells the type of an image from its first bytes, whatever its name says.
 *
 * @param bytes the file
 * @returns the type, or null if it is not a JPEG, PNG or WebP
 */
export function sniffRepairPhotoType(bytes: Uint8Array): RepairPhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= png.length && png.every((value, index) => bytes[index] === value)) {
    return 'image/png';
  }
  const ascii = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/**
 * @param type a photo type
 * @returns the extension of its file, without the dot
 */
export function repairPhotoExtension(type: RepairPhotoType): string {
  return type === 'image/jpeg' ? 'jpg' : type === 'image/png' ? 'png' : 'webp';
}
