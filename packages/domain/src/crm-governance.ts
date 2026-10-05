export class CrmError extends Error {
  constructor(
    public readonly code:
      | 'CRM_INVALID'
      | 'CRM_NOT_FOUND'
      | 'CRM_ACCESS_CHANGED'
      | 'CRM_CONFLICT'
      | 'CRM_SOURCE_CHANGED'
      | 'CRM_EXPORT_EXPIRED'
      | 'CRM_EXPORT_NOT_READY'
      | 'CRM_EXPORT_LIMIT'
      | 'CRM_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'CrmError';
  }
}
