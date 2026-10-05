export class Customer360Error extends Error {
  constructor(
    public readonly code:
      | 'CUSTOMER_360_NOT_FOUND'
      | 'CUSTOMER_360_INVALID'
      | 'CUSTOMER_NOTE_CONFLICT',
  ) {
    super(code);
    this.name = 'Customer360Error';
  }
}
