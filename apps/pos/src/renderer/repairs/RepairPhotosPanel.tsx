import { useEffect, useRef, useState, type ChangeEvent, type ReactElement } from 'react';

import {
  MAX_REPAIR_PHOTOS,
  REPAIR_PHOTO_UPLOAD_LABELS,
  type AddRepairPhotoResult,
  type RepairPhotosApi,
  type RepairPhotoSummary,
} from '../../shared/repair-photos';
import { FINAL_REPAIR_STATUSES, type RepairOrder } from '../../shared/repairs';
import { formatSaleMoment } from '../sale/format';
import { Message, useAction } from '../ui/form-parts';
import { compressPhoto, type PhotoCompressor } from './photo-compression';

interface RepairPhotosPanelProps {
  readonly order: RepairOrder;
  readonly photosApi: RepairPhotosApi;
  /** Replaces the compression on a canvas; only tests pass it. */
  readonly compress?: PhotoCompressor;
  /** Replaces `navigator.mediaDevices.getUserMedia`; only tests pass it. */
  readonly openCamera?: () => Promise<MediaStream>;
}

function openDefaultCamera(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1600 } }, audio: false });
}

function problemOf(result: AddRepairPhotoResult): string | null {
  switch (result.status) {
    case 'added':
      return null;
    case 'invalid':
      return result.message;
    case 'too_many':
      return `Una orden guarda hasta ${String(MAX_REPAIR_PHOTOS)} fotos.`;
    case 'order_closed':
      return 'La orden ya se cerró: no se le agregan fotos.';
  }
}

/**
 * The photos of a repair order (F2-18, ADR 0164): how the device arrived, taken with the camera or picked from a file. Each
 * photo is compressed here, kept in the register and uploaded to the private storage of the core when there is internet;
 * this panel shows it from the register either way, and says whether it is already backed up.
 *
 * @param props.order the order, whole
 * @param props.photosApi the bridge of the photos
 * @returns the section, or nothing when a closed order has no photos
 */
export function RepairPhotosPanel({ order, photosApi, compress = compressPhoto, openCamera = openDefaultCamera }: RepairPhotosPanelProps): ReactElement | null {
  const [photos, setPhotos] = useState<readonly RepairPhotoSummary[] | null>(null);
  const [urls, setUrls] = useState<Readonly<Record<string, string>>>({});
  const [camera, setCamera] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const urlsRef = useRef<Record<string, string>>({});
  const { isBusy, message, setMessage, run } = useAction();
  const canAdd = !FINAL_REPAIR_STATUSES.includes(order.status);

  useEffect(() => {
    let isCurrent = true;
    void photosApi.list(order.id).then((listed) => {
      if (isCurrent) {
        setPhotos(listed);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [photosApi, order.id]);

  useEffect(() => {
    if (photos === null) {
      return;
    }
    const missing = photos.filter((photo) => urlsRef.current[photo.id] === undefined);
    void Promise.all(
      missing.map(async (photo) => {
        const bytes = await photosApi.read(photo.id);
        if (bytes !== null && urlsRef.current[photo.id] === undefined) {
          urlsRef.current[photo.id] = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: photo.contentType }));
        }
      }),
    ).then(() => setUrls({ ...urlsRef.current }));
  }, [photos, photosApi]);

  useEffect(
    () => () => {
      Object.values(urlsRef.current).forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );

  useEffect(() => {
    if (videoRef.current !== null && camera !== null) {
      videoRef.current.srcObject = camera;
    }
    return () => camera?.getTracks().forEach((track) => track.stop());
  }, [camera]);

  if (photos === null || (!canAdd && photos.length === 0)) {
    return null;
  }
  const isFull = photos.length >= MAX_REPAIR_PHOTOS;

  const keep = async (bytes: Uint8Array): Promise<void> => {
    const result = await photosApi.add({ orderId: order.id, contentType: 'image/jpeg', bytes });
    const problem = problemOf(result);
    if (problem !== null) {
      setMessage(problem);
      return;
    }
    setPhotos(await photosApi.list(order.id));
  };

  const pickFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) {
      return;
    }
    run(async () => {
      let bytes: Uint8Array;
      try {
        bytes = await compress(file);
      } catch {
        setMessage('Ese archivo no es una foto que la caja pueda abrir.');
        return;
      }
      await keep(bytes);
    });
  };

  const startCamera = (): void =>
    run(async () => {
      try {
        setCamera(await openCamera());
      } catch {
        setMessage('No se encontró una cámara, o no se dio permiso para usarla. Puedes elegir un archivo.');
      }
    });

  const capture = (): void =>
    run(async () => {
      const video = videoRef.current;
      if (video === null) {
        return;
      }
      const bytes = await compress(video);
      setCamera(null);
      await keep(bytes);
    });

  return (
    <section className="repair-photos" aria-label="Fotos de recepción">
      <h4>
        Fotos de recepción{' '}
        <span className="muted">
          {photos.length} de {MAX_REPAIR_PHOTOS}
        </span>
      </h4>
      {photos.length === 0 && <p className="muted">Toma fotos de cómo llega el equipo: golpes, pantalla, accesorios.</p>}
      <ul className="repair-photo-list">
        {photos.map((photo, index) => (
          <li key={photo.id}>
            <figure>
              {urls[photo.id] === undefined ? (
                <div className="repair-photo-missing">Sin vista</div>
              ) : (
                <img src={urls[photo.id]} alt={`Foto ${String(index + 1)} de ${order.folio}`} />
              )}
              <figcaption>
                {formatSaleMoment(photo.takenAt)} · {photo.takenByName}
                <br />
                <span data-upload={photo.uploadStatus}>{REPAIR_PHOTO_UPLOAD_LABELS[photo.uploadStatus]}</span>
              </figcaption>
            </figure>
          </li>
        ))}
      </ul>
      {camera !== null && (
        <div className="repair-camera">
          <video ref={videoRef} autoPlay playsInline muted aria-label="Vista de la cámara" />
          <div className="order-actions">
            <button type="button" className="button" disabled={isBusy} onClick={() => setCamera(null)}>
              Cancelar
            </button>
            <button type="button" className="button button-primary" disabled={isBusy} onClick={capture}>
              Capturar
            </button>
          </div>
        </div>
      )}
      {canAdd && camera === null && (
        <div className="order-actions">
          <button type="button" className="button" disabled={isBusy || isFull} onClick={startCamera}>
            Tomar foto
          </button>
          <button type="button" className="button" disabled={isBusy || isFull} onClick={() => fileRef.current?.click()}>
            Elegir archivo
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label="Archivo de la foto"
            hidden
            onChange={pickFile}
          />
        </div>
      )}
      <Message text={message} />
    </section>
  );
}
