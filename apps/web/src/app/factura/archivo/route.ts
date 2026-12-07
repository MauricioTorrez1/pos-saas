import { NextResponse, type NextRequest } from 'next/server';
import { loadConfig } from '@/lib/config';
import { FixedWindowLimiter, visitorAddress } from '@/lib/self-invoice/rate-limit';

const downloads = new FixedWindowLimiter(60, 10 * 60 * 1000);
const DOWNLOAD_TIMEOUT_MS = 30_000;
const KINDS = new Set(['pdf', 'xml']);
const MAX_LINK_LENGTH = 300;

/**
 * Downloads the PDF or the XML of an invoice the portal stamped (ADR 0091): `/factura/archivo?tipo=pdf&enlace=...`.
 * The signed link travels to the core, which alone can check it; the file comes back as an attachment.
 *
 * @param request the request of the browser
 * @returns the file, or a short text when the link is not valid
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const kind = request.nextUrl.searchParams.get('tipo') ?? '';
  const link = request.nextUrl.searchParams.get('enlace') ?? '';
  if (!KINDS.has(kind) || link === '' || link.length > MAX_LINK_LENGTH) {
    return new NextResponse('Enlace no válido.', { status: 404 });
  }
  if (!downloads.tryAcquire(visitorAddress(request.headers))) {
    return new NextResponse('Demasiadas descargas. Espera unos minutos.', { status: 429 });
  }
  const url = new URL(`/public/self-invoice/files/${kind}`, loadConfig().coreApiUrl);
  url.searchParams.set('link', link);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) {
      return new NextResponse('El enlace no es válido o ya expiró. Factura de nuevo con el mismo RFC para obtener otro.', {
        status: response.status === 404 ? 404 : 503,
      });
    }
    return new NextResponse(await response.arrayBuffer(), {
      status: 200,
      headers: {
        'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream',
        'Content-Disposition': response.headers.get('content-disposition') ?? `attachment; filename="factura.${kind}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return new NextResponse('No pudimos descargar el archivo. Intenta en un momento.', { status: 503 });
  }
}
