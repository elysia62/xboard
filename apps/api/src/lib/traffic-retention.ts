// Detail rows are already aggregated by traffic_apply in the ingestion transaction.
// Keep report receipts indefinitely: arbitrary report IDs have no safe expiry.
export const TRAFFIC_DETAIL_RETENTION_SECONDS = 30 * 86400;
export const TRAFFIC_DETAIL_CLEANUP_LIMIT = 1000;
