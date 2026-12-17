'use client';

import { useState } from 'react';
import { signUp, signUpProblem } from '@sovereignfs/auth/client';
import { SignUpForm as Form, type SignUpValues } from '@sovereignfs/ui';
import { kitPath } from '../../appkey/paths';
import { tuskVault } from '../../appkey/vault-client';
import { authClient, deriveForSignIn } from '../client';
import { passwordPolicy } from '../policy';

/**
 * Name, email and password, on the design system's form and `@sovereignfs/auth`'s sign-up (auth.md §7): the password is checked against the
 * policy here, since the server only sees the sign-in value made from it. Without mail there is nothing to confirm, so the account is made
 * and the person is signed in; with mail the form waits for the link.
 *
 * Signed in at once, the person's keys are made here from the same password (RFC 0001 §3.1), and the recovery kit is shown before anything else. With
 * mail they are made at the first sign-in, which shows the kit then.
 */
export function SignUpForm({ minLength, vaultId }: { minLength: number; vaultId: string }) {
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);
  const [waitingFor, setWaitingFor] = useState<string | undefined>();
  const policy = passwordPolicy(minLength);

  async function onSubmit(values: SignUpValues) {
    const problem = signUpProblem({ ...values, policy });
    if (problem) return setError(problem);
    setPending(true);
    setError(undefined);
    const result = await signUp(authClient, deriveForSignIn, { ...values, callbackURL: '/' });
    if (result.outcome === 'signed-in') {
      // The account is made: keys that could not be, the signed-in page makes from the password once it can.
      await tuskVault(vaultId)
        .afterSignIn(result.secret)
        .catch(() => undefined);
      return window.location.assign(kitPath());
    }
    setPending(false);
    if (result.outcome === 'waiting') setWaitingFor(values.email);
    else if (result.outcome === 'refused') setError(result.message);
    else setError('This page could not get ready. Reload it and try again.');
  }

  return (
    <Form
      appName="Tusk"
      passwordHint={`At least ${minLength} characters.`}
      error={error}
      pending={pending}
      waitingFor={waitingFor}
      onSubmit={(values) => void onSubmit(values)}
      signInHref="/sign-in"
    />
  );
}
