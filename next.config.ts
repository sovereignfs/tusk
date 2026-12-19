import type { NextConfig } from 'next';
import { SECURITY_HEADERS } from './src/security/csp';

const config: NextConfig = {
  // One self-contained server in .next/standalone: what the image runs (see the Dockerfile).
  output: 'standalone',
  poweredByHeader: false,
  // Loaded by Node at run time, not bundled: pg is CommonJS with optional native parts, and libsql ships a native addon that only the `file:`
  // database loads.
  serverExternalPackages: ['pg', '@libsql/client', 'libsql'],
  // The headers every response has, pages and APIs alike (DESIGN.md §23). The page's own policy, which has a nonce, is the proxy's.
  async headers() {
    return [
      { source: '/:path*', headers: SECURITY_HEADERS },
      // A published board is for whoever has its address, and for no search engine (DESIGN.md §14.6).
      { source: '/p/:token', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
    ];
  },
};

export default config;
