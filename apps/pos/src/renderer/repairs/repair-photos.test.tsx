import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AddRepairPhotoRequest, AddRepairPhotoResult, RepairPhotosApi, RepairPhotoSummary } from '../../shared/repair-photos';
import type { RepairOrder, RepairStatus } from '../../shared/repairs';
import { RepairPhotosPanel } from './RepairPhotosPanel';

const ORDER_ID = '0190f0d0-0000-7000-8000-0000000000a1';
const COMPRESSED = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

function order(status: RepairStatus = 'received'): RepairOrder {
  return { id: ORDER_ID, folio: 'TLAP-RC1-00001', status } as RepairOrder;
}

function summary(id: string, uploadStatus: RepairPhotoSummary['uploadStatus'] = 'pending'): RepairPhotoSummary {
  return { id, orderId: ORDER_ID, contentType: 'image/jpeg', sizeBytes: 4, takenAt: '2026-12-27T16:00:00.000Z', takenByName: 'Ana', uploadStatus };
}

function fakeApi(initial: RepairPhotoSummary[] = [], answer?: AddRepairPhotoResult): RepairPhotosApi & { added: AddRepairPhotoRequest[] } {
  const photos = [...initial];
  const added: AddRepairPhotoRequest[] = [];
  return {
    added,
    list: vi.fn(() => Promise.resolve([...photos])),
    read: vi.fn(() => Promise.resolve(COMPRESSED)),
    add: vi.fn((request: AddRepairPhotoRequest) => {
      added.push(request);
      if (answer !== undefined) {
        return Promise.resolve(answer);
      }
      const photo = summary(`photo-${String(photos.length + 1)}`);
      photos.push(photo);
      return Promise.resolve({ status: 'added', photo } as const);
    }),
  };
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
});

afterEach(cleanup);

describe('RepairPhotosPanel (F2-18, ADR 0164)', () => {
  it('compresses a picked file and keeps it as a JPEG of the order', async () => {
    const api = fakeApi();
    const compress = vi.fn(() => Promise.resolve(COMPRESSED));
    render(<RepairPhotosPanel order={order()} photosApi={api} compress={compress} />);

    const input = await screen.findByLabelText('Archivo de la foto');
    fireEvent.change(input, { target: { files: [new File(['raw'], 'equipo.png', { type: 'image/png' })] } });

    expect(await screen.findByRole('img', { name: 'Foto 1 de TLAP-RC1-00001' })).toBeTruthy();
    expect(api.added).toEqual([{ orderId: ORDER_ID, contentType: 'image/jpeg', bytes: COMPRESSED }]);
    expect(compress).toHaveBeenCalledTimes(1);
    expect(screen.getByText('En la caja, se sube al haber internet')).toBeTruthy();
    expect(screen.getByText(/1 de 10/)).toBeTruthy();
  });

  it('says in words when a file is not a picture it can open', async () => {
    const api = fakeApi();
    render(<RepairPhotosPanel order={order()} photosApi={api} compress={() => Promise.reject(new Error('decode'))} />);

    fireEvent.change(await screen.findByLabelText('Archivo de la foto'), { target: { files: [new File(['x'], 'nota.txt')] } });

    expect(await screen.findByText('Ese archivo no es una foto que la caja pueda abrir.')).toBeTruthy();
    expect(api.added).toEqual([]);
  });

  it('takes a photo with the camera and stops the camera after capturing', async () => {
    const api = fakeApi();
    const stop = vi.fn();
    const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
    render(<RepairPhotosPanel order={order()} photosApi={api} compress={() => Promise.resolve(COMPRESSED)} openCamera={() => Promise.resolve(stream)} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Tomar foto' }));
    expect(await screen.findByLabelText('Vista de la cámara')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Capturar' }));

    expect(await screen.findByRole('img', { name: 'Foto 1 de TLAP-RC1-00001' })).toBeTruthy();
    expect(stop).toHaveBeenCalled();
  });

  it('offers a file when there is no camera', async () => {
    render(<RepairPhotosPanel order={order()} photosApi={fakeApi()} openCamera={() => Promise.reject(new Error('NotFoundError'))} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Tomar foto' }));

    expect(await screen.findByText(/No se encontró una cámara/)).toBeTruthy();
  });

  it('shows which photos are backed up and stops offering more at ten', async () => {
    const ten = Array.from({ length: 10 }, (_, index) => summary(`p${String(index)}`, index === 0 ? 'uploaded' : 'pending'));
    render(<RepairPhotosPanel order={order()} photosApi={fakeApi(ten)} />);

    expect(await screen.findByText('Respaldada en la nube')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tomar foto' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Elegir archivo' }).hasAttribute('disabled')).toBe(true);
  });

  it('tells why the register refused a photo', async () => {
    const api = fakeApi([], { status: 'too_many' });
    render(<RepairPhotosPanel order={order()} photosApi={api} compress={() => Promise.resolve(COMPRESSED)} />);

    fireEvent.change(await screen.findByLabelText('Archivo de la foto'), { target: { files: [new File(['raw'], 'a.jpg')] } });

    expect(await screen.findByText('Una orden guarda hasta 10 fotos.')).toBeTruthy();
  });

  it('shows the photos of a closed order without offering more, and nothing when it has none', async () => {
    const { unmount } = render(<RepairPhotosPanel order={order('delivered')} photosApi={fakeApi([summary('p1')])} />);
    expect(await screen.findByRole('img', { name: 'Foto 1 de TLAP-RC1-00001' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tomar foto' })).toBeNull();
    unmount();

    const api = fakeApi();
    render(<RepairPhotosPanel order={order('cancelled')} photosApi={api} />);
    await waitFor(() => expect(api.list).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Fotos de recepción' })).toBeNull();
  });
});
