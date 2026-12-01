// D1 revisions select fresh keys on every request; TTL only reclaims old values.
// A day of reuse keeps normal client refreshes within small KV write budgets.
export const REVISION_CACHE_TTL = 86400;
