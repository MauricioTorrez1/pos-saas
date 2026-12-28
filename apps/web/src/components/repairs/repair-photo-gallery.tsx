'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { isExpired, refreshDelay } from '@/lib/repairs/repairs';
import type { PhotoLoad, RepairPhoto } from '@/lib/repairs/types';

const DATE_TIME = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' });

interface RepairPhotoGalleryProps {
  /** The photos the server read with the page. */
  initial: PhotoLoad;
  /** Asks the core again for the photos with fresh signed addresses. */
  refresh: () => Promise<PhotoLoad>;
}

/**
 * The intake photos of a repair order as thumbnails, with a larger view (ADR 0164, ADR 0167). The signed addresses last
 * five minutes: the gallery asks for new ones shortly before they expire and when a photo fails to load, and keeps them
 * only in memory, so no address outlives its time. The browser is told not to send the address to anyone else.
 *
 * @param props - The first photos and how to refresh them.
 */
export function RepairPhotoGallery({ initial, refresh }: RepairPhotoGalleryProps) {
  const [load, setLoad] = useState<PhotoLoad>(initial);
  const [openId, setOpenId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const refreshing = useRef(false);

  const reload = useCallback(() => {
    if (refreshing.current) {
      return;
    }
    refreshing.current = true;
    startTransition(async () => {
      try {
        setLoad(await refresh());
      } catch {
        setLoad({ kind: 'error', message: 'No pudimos conectar con el servidor. Revisa tu conexión e intenta de nuevo.' });
      } finally {
        refreshing.current = false;
      }
    });
  }, [refresh]);

  const photos = load.kind === 'ok' ? load.listing.photos : [];
  useEffect(() => {
    const delay = refreshDelay(photos, Date.now());
    if (delay === null) {
      return undefined;
    }
    const timer = setTimeout(reload, delay);
    return () => clearTimeout(timer);
  }, [photos, reload]);

  useEffect(() => {
    if (openId === null) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openId]);

  if (load.kind === 'forbidden') {
    return <p>Tu rol ya no incluye ver estas fotos.</p>;
  }
  if (load.kind === 'error') {
    return (
      <div className="stack">
        <p className="notice notice--danger" role="alert">
          {load.message}
        </p>
        <p>
          <button type="button" className="button button--quiet" onClick={reload} disabled={pending}>
            {pending ? 'Cargando…' : 'Reintentar'}
          </button>
        </p>
      </div>
    );
  }
  if (load.listing.erasedAt !== null) {
    return <p>Las fotos se borraron porque el cliente pidió borrar sus datos.</p>;
  }
  if (photos.length === 0) {
    return <p>No se tomaron fotos al recibir este equipo.</p>;
  }

  const open = (photo: RepairPhoto) => {
    if (isExpired(photo, Date.now())) {
      reload();
    }
    setOpenId(photo.id);
  };
  const opened = photos.find((photo) => photo.id === openId) ?? null;
  const openedIndex = opened === null ? -1 : photos.indexOf(opened);

  return (
    <>
      <ul className="photo-grid" aria-label="Fotos de recepción">
        {photos.map((photo, index) => (
          <li key={photo.id}>
            <button type="button" className="photo-grid__item" onClick={() => open(photo)}>
              <img
                src={photo.url}
                alt={`Foto ${String(index + 1)} de ${String(photos.length)}, tomada el ${DATE_TIME.format(new Date(photo.takenAt))}`}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={reload}
              />
            </button>
          </li>
        ))}
      </ul>
      {pending && <p role="status">Actualizando las fotos…</p>}
      {opened !== null && (
        <div className="photo-viewer" role="dialog" aria-modal="true" aria-label={`Foto ${String(openedIndex + 1)} de ${String(photos.length)}`}>
          <div className="photo-viewer__body">
            <img
              src={opened.url}
              alt={`Foto ${String(openedIndex + 1)} en grande, tomada el ${DATE_TIME.format(new Date(opened.takenAt))}`}
              referrerPolicy="no-referrer"
              onError={reload}
            />
            <p className="photo-viewer__actions">
              <button
                type="button"
                className="button button--quiet"
                disabled={openedIndex === 0}
                onClick={() => setOpenId(photos[openedIndex - 1]?.id ?? null)}
              >
                Anterior
              </button>{' '}
              <button
                type="button"
                className="button button--quiet"
                disabled={openedIndex === photos.length - 1}
                onClick={() => setOpenId(photos[openedIndex + 1]?.id ?? null)}
              >
                Siguiente
              </button>{' '}
              <button type="button" className="button" onClick={() => setOpenId(null)}>
                Cerrar
              </button>
            </p>
          </div>
        </div>
      )}
    </>
  );
}
