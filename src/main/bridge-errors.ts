/**
 * An error raised by a bridge route that should reach the caller as an HTTP
 * 4xx instead of a generic 500. Validation failures use 400; state conflicts
 * (no phone selected, queue full) use 409.
 */
export class BridgeRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'BridgeRequestError';
  }
}
