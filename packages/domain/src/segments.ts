export class SegmentError extends Error {
  constructor(
    public readonly code:
      | 'SEGMENT_INVALID'
      | 'SEGMENT_NOT_FOUND'
      | 'SEGMENT_CONFLICT'
      | 'SEGMENT_VERSION_CONFLICT'
      | 'SEGMENT_PREVIEW_CHANGED'
      | 'SEGMENT_SCOPE_DENIED'
      | 'SEGMENT_PREVIEW_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'SegmentError';
  }
}
