'use client';

import { type ReactNode, useEffect } from 'react';
import { AccountMenu } from '../auth/screens/AccountMenu';
import { ContentKeysProvider } from '../boards/content-keys';
import { WorkspacesProvider } from '../boards/workspaces';
import { rememberIdentity } from '../identity';
import { site } from '../site';
import { SyncProvider } from '../sync/react';
import { ResponsiveSurface } from '@sovereignfs/ui';
import { AppShell } from '../ui/AppShell';
import { PhoneFooter } from './PhoneFooter';
import { MobileNavProvider } from '../ui/mobile-nav';
import { SidebarToggle } from '../ui/SidebarToggle';
import { AppFrame } from './AppFrame';
import { Frame } from './Frame';
import { ReminderSync } from '../reminders/ReminderSync';
import { KeyProvider } from './KeyContext';
import { AppKeyProvider } from '../appkey/keys';
import { KeyPrompt } from '../appkey/KeyPrompt';
import { ChangedKeys } from './ChangedKeys';
import type { PageKeySource } from '../appkey/source';
import { NotificationsProvider } from '../inbox/notifications';
import { NotificationBell } from './NotificationBell';
import { ServiceWorkerRegistration } from '@sovereignfs/pwa/client';
import { ZoneReporter } from './ZoneReporter';

/**
 * Everything for someone who is signed in (DESIGN.md §17.2): the working copy and its sync, then the shell and the columns. **It is the one composition**,
 * made by the server's layout from the session when online, and by the offline shell from the identity kept on the device (`src/identity.ts`), so that
 * the Desk is the same app in both. A page inside is a client component over the working copy (`useLocal`) and writes through `commit`; nothing in
 * here waits for the network. It also keeps the identity for the shell, and registers the service worker.
 */
export function SignedInArea({
  accountId,
  name,
  email,
  keySource,
  modal,
  children,
}: {
  accountId: string;
  name: string;
  email: string;
  /** Where the app key comes from (RFC 0001 §3.1), from the server; none in the offline shell, which has no server to ask. */
  keySource?: PageKeySource | undefined;
  /** The dialog slot (`app/(app)/@modal`): empty, unless a page opened Settings as one. */
  modal?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => rememberIdentity({ id: accountId, name, email }), [accountId, name, email]);
  return (
    <AppKeyProvider source={keySource}>
      <SyncProvider accountId={accountId}>
        <KeyProvider accountId={accountId}>
          <ZoneReporter accountId={accountId} />
          <ReminderSync accountId={accountId} />
          {/* Registers the service worker in production, and says when a new version is ready (`@sovereignfs/pwa`). */}
          <ServiceWorkerRegistration appName="Tusk" />
          <ContentKeysProvider accountId={accountId}>
            <NotificationsProvider>
              <WorkspacesProvider>
                <MobileNavProvider>
                  <AppShell
                    name={site.name}
                    toolbar={<SidebarToggle />}
                    bell={<NotificationBell />}
                    account={<AccountMenu accountId={accountId} name={name} email={email} />}
                    // The footer of five, on a phone only (DESIGN.md §18): the design system's `ResponsiveSurface` draws it there and nothing beside the sidebar.
                    footer={<ResponsiveSurface web={null} mobile={<PhoneFooter />} />}
                  >
                    {/* The app key, when it is locked and there is a network to unlock it with. */}
                    <KeyPrompt />
                    {/* Someone whose keys changed: nothing is shared with them until the person says to trust the new ones. */}
                    <ChangedKeys />
                    <AppFrame>
                      {/* The Desk's own columns. */}
                      <Frame>{children}</Frame>
                    </AppFrame>
                    {modal}
                  </AppShell>
                </MobileNavProvider>
              </WorkspacesProvider>
            </NotificationsProvider>
          </ContentKeysProvider>
        </KeyProvider>
      </SyncProvider>
    </AppKeyProvider>
  );
}
