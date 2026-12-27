import { NextResponse, type NextRequest } from 'next/server';
import { businessToday } from '@/lib/branches/branches';
import { controlledSalesCsv, reportRange } from '@/lib/business/business';
import { createBusinessApi } from '@/lib/business/business-api';
import { getConfig, getSession } from '@/lib/server';

export const dynamic = 'force-dynamic';

/**
 * Downloads the sales with a prescription as CSV (F4-21, ADR 0158). This handler asks the core with the token of the
 * session, so the token never reaches the browser; the proxy already let in only the owner.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const config = getConfig();
  const session = await getSession();
  if (!session) {
    return NextResponse.redirect(new URL('/?error=login_required', config.baseUrl), 303);
  }
  const range = reportRange(request.nextUrl.searchParams.get('from') ?? undefined, request.nextUrl.searchParams.get('to') ?? undefined, businessToday());
  const result = await createBusinessApi(config, session.accessToken).controlledSales(range.from, range.to);
  if (result.ok) {
    // The byte order mark lets a spreadsheet read the accents.
    return new NextResponse(`\uFEFF${controlledSalesCsv(result.data)}`, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="ventas-con-receta-${range.from}-a-${range.to}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }
  if (result.status === 403) {
    return NextResponse.redirect(new URL('/forbidden', config.baseUrl), 303);
  }
  return NextResponse.redirect(new URL('/business/controlled-sales?failed=1', config.baseUrl), 303);
}
