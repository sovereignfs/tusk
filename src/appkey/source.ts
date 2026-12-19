/**
 * What the page is told of where its app key comes from (RFC 0001 §3.1), by the server (`server/source.ts`). Nothing in it is a secret.
 */
export interface CoreKeySettings {
  /** Core's address, the instance's. */
  readonly core: string;
  /** Tusk's client id at core. */
  readonly clientId: string;
  /** The key return address, as the manifest registers it (`encryption.return`), made absolute. */
  readonly returnTo: string;
}

export type PageKeySource =
  | { readonly kind: 'vault'; readonly vaultId: string; readonly email: string }
  | ({ readonly kind: 'core' } & CoreKeySettings);
