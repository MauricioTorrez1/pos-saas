import { NextResponse, type NextRequest } from 'next/server';
import { createAccountingApi, EXPORT_FILES, type ExportFile } from '@/lib/accounting/accounting-api';
import { getConfig, getSession } from '@/lib/server';

export const dynamic = 'force-dynamic';

const FORWARDED = ['from', 'to', 'month', 'kind'] as const;

function backToScreen(baseUrl: URL, error: string): NextResponse {
  const url = new URL('/accounting/export', baseUrl);
  url.searchParams.set('error', error);
  return NextResponse.redirect(url, 303);
}

function isExportFile(value: string | null): value is ExportFile {
  return EXPORT_FILES.some((file) => file === value);
}

/**
 * Downloads one file for the accountant. The browser asks here and this handler asks the core with the token of the
 * session, so the token never reaches the browser. It only reads, so GET is safe; the proxy already let in only the
 * owner.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const config = getConfig();
  const session = await getSession();
  if (!session) {
    return NextResponse.redirect(new URL('/?error=login_required', config.baseUrl), 303);
  }
  const file = request.nextUrl.searchParams.get('file');
  if (!isExportFile(file)) {
    return backToScreen(config.baseUrl, 'Ese archivo no existe.');
  }
  const query = new URLSearchParams();
  FORWARDED.forEach((name) => {
    const value = request.nextUrl.searchParams.get(name);
    if (value) {
      query.set(name, value);
    }
  });

  const result = await createAccountingApi(config, session.accessToken).download(file, query);
  if (result.ok) {
    return new NextResponse(result.body, {
      headers: {
        'Content-Type': result.contentType,
        'Content-Disposition': `attachment; filename="${result.fileName.replace(/[^\w.-]/g, '_')}"`,
        'Cache-Control': 'no-store',
      },
    });
  }
  switch (result.status) {
    case 401:
      return NextResponse.redirect(new URL('/?error=session_expired', config.baseUrl), 303);
    case 403:
      return NextResponse.redirect(new URL('/forbidden', config.baseUrl), 303);
    case 422:
      return backToScreen(config.baseUrl, 'No se pudo armar el archivo: revisa que el RFC esté guardado y el periodo sea válido.');
    default:
      return backToScreen(config.baseUrl, 'El sistema central no responde. Intenta de nuevo en un momento.');
  }
}
