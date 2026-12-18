import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { uuid } from '@/src/access/parse';
import { getDatabase } from '@/src/db/boot';
import { RateLimiter } from '@/src/limits/rate';
import { PublishedPage } from '@/src/published/PublishedPage';
import { readPublished } from '@/src/workspaces/published';

// A published board (DESIGN.md §14.6): read-only, for anyone with the address, signed in or not, showing the work and no people. It changes nothing.
// An address that is nothing, one that was taken away, a board that was deleted and a card that is not on it are the same answer, not found.
//
// **A sealed board is opened in the visitor's browser** (RFC 0001 §5, task 20.5): what is read here is its text as it is stored, sealed, and its keyring
// wrapped under the link's secret, which is after `#` in the address and never reaches the server. So the page has a script, allowed by the request's
// nonce and nothing else (the proxy's policy); it still fetches nothing from another site, and is `noindex` (`next.config.ts`) and limited per address.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'A published board',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

const PUBLIC_RATE = { limit: 120, windowMs: 60_000 } as const;

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const database = await getDatabase();
  const address = (await headers()).get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  const taken = await new RateLimiter(database).take(`published:${address}`, PUBLIC_RATE);
  if (!taken.ok) {
    return (
      <main style={{ padding: '2rem' }}>
        <h1>Too many requests</h1>
        <p>Try again in a minute.</p>
      </main>
    );
  }
  const { token } = await params;
  const board = await readPublished(database, token);
  if (!board) notFound();
  const asked = (await searchParams).card;
  let cardId: string | null = null;
  if (asked !== undefined) {
    const id = uuid(typeof asked === 'string' ? asked : null);
    // A card that is not on this board is not here.
    if (!id.ok || !board.lists.some((list) => list.cards.some((card) => card.id === id.value)))
      notFound();
    cardId = id.value;
  }
  return <PublishedPage board={board} cardId={cardId} />;
}
