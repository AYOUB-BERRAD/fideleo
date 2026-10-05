export class DirectoryError extends Error {
  constructor(
    readonly code:
      | 'DIRECTORY_INVALID'
      | 'DIRECTORY_NOT_FOUND'
      | 'DIRECTORY_ACCESS_DENIED'
      | 'DIRECTORY_VERSION_CONFLICT'
      | 'DIRECTORY_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'DirectoryError';
  }
}
