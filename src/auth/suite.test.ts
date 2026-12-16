import { describe, expect, it } from 'vitest';
import { suiteStep, toCore } from './suite';

describe('suite mode’s sign-in pages (RFC 0001 §1)', () => {
  it('send someone with no session straight to core, keeping where they were going', () => {
    expect(suiteStep(false, undefined, '/b/1')).toEqual({
      kind: 'go',
      to: '/api/auth/sign-in/sovereign?returnTo=%2Fb%2F1',
    });
  });

  it('ask core for its sign-up from /sign-up', () => {
    expect(suiteStep(false, undefined, undefined, 'create')).toEqual({
      kind: 'go',
      to: '/api/auth/sign-in/sovereign?prompt=create&returnTo=%2F',
    });
  });

  it('send someone signed in on, never to core', () => {
    expect(suiteStep(true, undefined, '/inbox')).toEqual({ kind: 'go', to: '/inbox' });
    expect(suiteStep(true, 'sovereign', '/inbox')).toEqual({ kind: 'go', to: '/inbox' });
  });

  it('show a failure from core once, with a way to try again, and never go back by themselves', () => {
    expect(suiteStep(false, 'sovereign_refused', '/desk')).toEqual({
      kind: 'show',
      error: 'sovereign_refused',
      retry: toCore('/desk'),
    });
  });

  it('never send anyone off Tusk afterwards', () => {
    for (const away of ['https://evil.example', '//evil.example', '/\\evil.example']) {
      expect(suiteStep(false, undefined, away)).toEqual({
        kind: 'go',
        to: '/api/auth/sign-in/sovereign?returnTo=%2F',
      });
    }
  });
});
