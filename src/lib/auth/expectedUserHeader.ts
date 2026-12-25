/** Sent by the offline outbox: the account the queued write was made in. */
export const EXPECTED_USER_HEADER = 'X-Tallyx-Expected-User';
/** The body `error` of the 409 the server answers when the session is a different account. */
export const SESSION_MISMATCH = 'session_mismatch';
