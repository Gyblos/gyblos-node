// Desktop read-only announcement bounds and fixed IPC; not inference authorization.
export const NETWORK_CATALOG_IPC = {
  STATUS_CHANNEL: 'desktop:catalog-status',
  LOOKUP_CHANNEL: 'desktop:catalog-lookup',
  AUTO_LOOKUP_CHANNEL: 'desktop:catalog-auto-lookup',
  PARTITION: 'desktop-announcements',
} as const;
