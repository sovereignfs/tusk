'use client';

import { type FormEvent, useEffect, useState } from 'react';
import {
  emailRequestProblem,
  passkeyProblem,
  signInWithPasskey,
  signInWithPassword,
  verifySecondStep,
} from '@sovereignfs/auth/client';
import {
  AuthButton,
  AuthError,
  AuthField,
  AuthForm,
  AuthNotice,
  Input,
  SignInForm as Form,
  TwoFactorForm,
} from '@sovereignfs/ui';
import { kitPath } from '../../appkey/paths';
import { tuskVault } from '../../appkey/vault-client';
import { authClient, deriveForSignIn, passwordMoves } from '../client';

/** A key the package derives from the password, which opens the keys in Tusk's vault and is never sent. */
type Secret = Awaited<ReturnType<typeof deriveForSignIn>>['secret'];

/**
 * Standalone mode's sign-in (RFC 0001 §1): email and password, a passkey and the second step, on the design system's forms and
 * `@sovereignfs/auth`'s flows (auth.md §7), as core's and every app's. Suite mode has no form: its page sends the person to core
 * (`src/auth/suite-page.tsx`). The password never leaves the browser: what is sent is the sign-in value made from it, except once to move a
 * password Tusk stored before (`passwordMoves`). No message says whether an address has an account.
 *
 * **The same password opens the person's keys** (RFC 0001 §3.1): once the server has said yes, the secret derived with the sign-in value opens Tusk's
 * vault in this browser (`afterSignIn`), or makes the keys the first time and shows the recovery kit. After a reset the new password cannot open them:
 * the kit does, once, in the same card. A passkey signs in without them, and the signed-in page asks for the password.
 */
export function SignInForm({
  local,
}: {
  /** `vaultId` is the vault's id, which the password is derived with (`/api/sign-in-salt` says the same). */
  local: { canSignUp: boolean; canReset: boolean; vaultId: string };
}) {
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const [secondStep, setSecondStep] = useState(false);
  const [over, setOver] = useState(false);
  // Known only in the browser, so it is read after the first render, never during it.
  const [passkeys, setPasskeys] = useState(false);
  const [passkeyPending, setPasskeyPending] = useState(false);
  useEffect(() => setPasskeys(typeof window.PublicKeyCredential === 'function'), []);
  /** The secret of the password just accepted, kept for the second step, which signs in after it. */
  const [secret, setSecret] = useState<Secret | null>(null);
  /** After a reset the new password does not open the keys: the kit does, once, with this secret. */
  const [locked, setLocked] = useState<Secret | null>(null);
  const [kit, setKit] = useState('');

  // A full navigation, not a client-side one: `/` is a different page now that there is a session, and the server decides which.
  const signedIn = () => window.location.assign('/');

  /** Signed in with the password: its secret opens the keys, or makes them and shows the kit. Nothing here keeps the person out of Tusk. */
  async function withKeys(opening: Secret) {
    const vault = tuskVault(local.vaultId);
    try {
      const opened = await vault.afterSignIn(opening);
      if (opened === 'locked') {
        setPending(false);
        return setLocked(opening);
      }
      if (opened === 'set-up' || (await vault.kitPending()))
        return window.location.assign(kitPath());
    } catch {
      // The keys could not be reached: the signed-in page asks for the password once it can.
    }
    signedIn();
  }

  async function onPassword(values: { email: string; password: string }) {
    setPending(true);
    setError(undefined);
    setUnverified(false);
    const result = await signInWithPassword(
      authClient,
      deriveForSignIn,
      values,
      undefined,
      passwordMoves,
    );
    if (result.outcome === 'signed-in') return withKeys(result.secret);
    setPending(false);
    if (result.outcome === 'second-step') {
      setSecret(result.secret);
      setSecondStep(true);
    } else if (result.outcome === 'unverified') setUnverified(true);
    else if (result.outcome === 'refused') setError(result.message);
    else if (result.outcome === 'not-ready')
      setError('This page could not get ready to sign you in. Reload it and try again.');
    else setError('Signing in did not work. Try again.');
  }

  async function onPasskey() {
    setPasskeyPending(true);
    setError(undefined);
    const result = await signInWithPasskey(authClient);
    if (!result.error) return signedIn();
    setPasskeyPending(false);
    setError(passkeyProblem(result.error));
  }

  async function onCode(values: { code: string; backup: boolean }) {
    setPending(true);
    setError(undefined);
    const result = await verifySecondStep(authClient, values);
    // Signed in with a passkey at the second step, there is no secret: the page asks for the password.
    if (result.outcome === 'signed-in') return secret ? withKeys(secret) : signedIn();
    setPending(false);
    if (result.outcome === 'over') setOver(true);
    else if (result.outcome === 'refused') setError(result.message);
    else setError('The code could not be checked. Try again.');
  }

  const passkey = passkeys
    ? { pending: passkeyPending, onClick: () => void onPasskey() }
    : undefined;

  async function onKit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!locked) return;
    setPending(true);
    setError(undefined);
    const result = await tuskVault(local.vaultId)
      .unlockWithKit(kit, locked)
      .catch(() => 'failed' as const);
    if (result === 'unlocked') return signedIn();
    setPending(false);
    setError(
      result === 'mistyped'
        ? 'That is not a recovery kit: check each group against the one you kept.'
        : result === 'locked'
          ? 'That kit does not unlock Tusk.'
          : 'That could not be checked. Try again.',
    );
  }

  if (locked)
    return (
      <AuthForm onSubmit={(event) => void onKit(event)}>
        <p>
          Your password was reset, so it cannot unlock what Tusk encrypts for you yet: only your
          recovery kit can. Type it in, once, and your new password unlocks it from then on.
        </p>
        <AuthField label="Recovery kit">
          {(field) => (
            <Input
              {...field}
              name="kit"
              autoComplete="off"
              spellCheck={false}
              required
              disabled={pending}
              value={kit}
              onChange={(e) => setKit(e.target.value)}
            />
          )}
        </AuthField>
        {error ? <AuthError>{error}</AuthError> : null}
        <AuthButton type="submit" loading={pending}>
          Unlock
        </AuthButton>
      </AuthForm>
    );

  if (secondStep)
    return (
      <TwoFactorForm
        error={error}
        pending={pending}
        over={over}
        passkey={passkey}
        onSubmit={(values) => void onCode(values)}
        onModeChange={() => setError(undefined)}
        signInAgainHref="/sign-in"
      />
    );

  return (
    <Form
      appName="Tusk"
      error={error}
      pending={pending}
      unverified={unverified}
      renderUnverified={(email) => <SendAgain email={email} />}
      passkey={passkey}
      onSubmit={(values) => void onPassword(values)}
      forgotPasswordHref={local.canReset ? '/forgot-password' : undefined}
      signUpHref={local.canSignUp ? '/sign-up' : undefined}
    />
  );
}

/** Sends the verification link again, for an address whose password was right and which is not verified yet. */
function SendAgain({ email }: { email: string }) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  if (sent) return <AuthNotice>A new link is on its way to {email}.</AuthNotice>;

  async function send() {
    setSending(true);
    setProblem(undefined);
    const { error } = await authClient.sendVerificationEmail({ email, callbackURL: '/' });
    setSending(false);
    if (!error) setSent(true);
    else setProblem(emailRequestProblem(error) ?? 'The link could not be sent. Try again.');
  }

  return (
    <>
      {problem ? <AuthError>{problem}</AuthError> : null}
      <AuthButton variant="secondary" loading={sending} onClick={() => void send()}>
        Send the link again
      </AuthButton>
    </>
  );
}
