import { REPAIR_PHOTO_MAX_SIDE, REPAIR_PHOTO_QUALITY } from '../../shared/repair-photos';

/** Turns a picture into the JPEG the register keeps. Tests replace it, because jsdom has no canvas. */
export type PhotoCompressor = (source: Blob | HTMLVideoElement) => Promise<Uint8Array>;

/**
 * Re-encodes a picture as a JPEG whose longest side is at most {@link REPAIR_PHOTO_MAX_SIDE} pixels (F2-18, ADR 0164).
 * Drawing it on a canvas keeps only the pixels, so the EXIF of the original, with its location, never reaches the file.
 * The browser applies the orientation of the original before drawing.
 *
 * @param source a file the cashier picked, or the camera while it shows the device
 * @returns the bytes of the JPEG
 * @throws Error if the file is not a picture the browser can open
 */
export const compressPhoto: PhotoCompressor = async (source) => {
  const image = source instanceof Blob ? await createImageBitmap(source) : source;
  const width = image instanceof HTMLVideoElement ? image.videoWidth : image.width;
  const height = image instanceof HTMLVideoElement ? image.videoHeight : image.height;
  if (width === 0 || height === 0) {
    throw new Error('La imagen está vacía.');
  }
  const scale = Math.min(1, REPAIR_PHOTO_MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (context === null) {
    throw new Error('No se pudo preparar la foto.');
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (!(image instanceof HTMLVideoElement)) {
    image.close();
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', REPAIR_PHOTO_QUALITY));
  if (blob === null) {
    throw new Error('No se pudo preparar la foto.');
  }
  return new Uint8Array(await blob.arrayBuffer());
};
