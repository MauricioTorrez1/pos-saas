// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhotoLoad, RepairPhoto } from '@/lib/repairs/types';
import { RepairPhotoGallery } from './repair-photo-gallery';

const NOW = Date.parse('2026-12-28T18:00:00Z');

function photo(name: string, expiresInMs = 300_000): RepairPhoto {
  return {
    id: name,
    contentType: 'image/jpeg',
    sizeBytes: 1000,
    takenAt: '2026-12-28T17:00:00Z',
    url: `https://storage.test/${name}.jpg?token=old`,
    urlExpiresAt: new Date(NOW + expiresInMs).toISOString(),
  };
}

function loaded(...photos: RepairPhoto[]): PhotoLoad {
  return { kind: 'ok', listing: { photos, erasedAt: null } };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('RepairPhotoGallery', () => {
  it('shows a thumbnail per photo and a larger view that moves between them', () => {
    render(<RepairPhotoGallery initial={loaded(photo('a'), photo('b'))} refresh={vi.fn()} />);

    const thumbnails = screen.getAllByRole('img');
    expect(thumbnails).toHaveLength(2);
    expect(thumbnails[0]?.getAttribute('referrerpolicy')).toBe('no-referrer');
    fireEvent.click(screen.getByRole('button', { name: /Foto 1 de 2/ }));

    const viewer = screen.getByRole('dialog', { name: 'Foto 1 de 2' });
    expect(viewer.querySelector('img')?.getAttribute('src')).toBe('https://storage.test/a.jpg?token=old');
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByRole('dialog', { name: 'Foto 2 de 2' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks for new addresses shortly before they expire and shows them', async () => {
    const fresh = { ...photo('a'), url: 'https://storage.test/a.jpg?token=new', urlExpiresAt: new Date(NOW + 600_000).toISOString() };
    const refresh = vi.fn(async () => loaded(fresh));
    render(<RepairPhotoGallery initial={loaded(photo('a', 120_000))} refresh={refresh} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(89_000);
    });
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('img').getAttribute('src')).toBe('https://storage.test/a.jpg?token=new');
  });

  it('asks again when a photo fails to load', async () => {
    const refresh = vi.fn(async () => loaded(photo('a')));
    render(<RepairPhotoGallery initial={loaded(photo('a'))} refresh={refresh} />);

    await act(async () => {
      fireEvent.error(screen.getByRole('img'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('explains an empty order, erased photos and a failure in plain Spanish, with a retry', async () => {
    const { unmount } = render(<RepairPhotoGallery initial={loaded()} refresh={vi.fn()} />);
    expect(screen.getByText('No se tomaron fotos al recibir este equipo.')).toBeTruthy();
    unmount();

    const erased = render(
      <RepairPhotoGallery initial={{ kind: 'ok', listing: { photos: [], erasedAt: '2026-12-28T17:00:00Z' } }} refresh={vi.fn()} />,
    );
    expect(screen.getByText('Las fotos se borraron porque el cliente pidió borrar sus datos.')).toBeTruthy();
    erased.unmount();

    const refresh = vi.fn(async () => loaded(photo('a')));
    render(<RepairPhotoGallery initial={{ kind: 'error', message: 'El almacén de fotos no responde ahora.' }} refresh={refresh} />);
    expect(screen.getByRole('alert').textContent).toBe('El almacén de fotos no responde ahora.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });
});
