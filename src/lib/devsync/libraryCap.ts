/**
 * The relay refuses a new library past a cap with 507 `person_mailboxes` (per email address) or
 * `domain_mailboxes` (per email domain). Both caps are relay settings, announced in /v1/info.
 */

export interface LibraryCap {
  scope: 'person' | 'domain';
  /** The announced limit; absent until /v1/info has been read. */
  max?: number;
}

/** The cap a 507's error code names; undefined for any other 507. */
export function libraryCapScope(error: unknown): LibraryCap['scope'] | undefined {
  if (error === 'person_mailboxes') return 'person';
  return error === 'domain_mailboxes' ? 'domain' : undefined;
}

export function libraryCapText({ scope, max }: LibraryCap): string {
  const limit = max === undefined ? 'the limit of' : `the limit of ${max}`;
  return scope === 'person'
    ? `You have reached ${limit} synced libraries for your email address.`
    : `Your email domain has reached ${limit} synced libraries.`;
}
