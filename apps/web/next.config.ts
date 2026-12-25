import type { NextConfig } from 'next';

// Only the Cloud Run image asks for the standalone server (apps/web/Dockerfile, ADR 0130); `next start` keeps
// working for local development and the browser tests. Next.js takes the folder of pnpm-lock.yaml as the root of
// the trace, so the server lands in .next/standalone/apps/web with the dependencies it imports.
const standalone = process.env.NEXT_OUTPUT_STANDALONE === '1';

const nextConfig: NextConfig = {
  ...(standalone ? { output: 'standalone' as const } : {}),
  poweredByHeader: false,
  // The workspace packages ship TypeScript sources; the promotion preview runs the register's evaluator (ADR 0145).
  transpilePackages: ['@pos-saas/money', '@pos-saas/promotions'],
  experimental: {
    // A catalog file goes through a Server Action; the core accepts up to 8 million characters (F0-18).
    serverActions: { bodySizeLimit: '10mb' },
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
