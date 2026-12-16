/** Error with a flag telling the client whether retrying could help. */
export class AppError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super(message);
    this.name = 'AppError';
    this.retryable = retryable;
  }
}

export function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function errRetryable(e: unknown): boolean {
  return e instanceof AppError ? e.retryable : true;
}
