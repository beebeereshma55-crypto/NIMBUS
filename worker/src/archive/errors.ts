export type ArchiveErrorCategory =
  | 'TRANSIENT'
  | 'PERMANENT_VALIDATION'
  | 'PERMANENT_PERMISSION'
  | 'CONFLICT_FENCED'
  | 'FORBIDDEN';

export class ArchiveError extends Error {
  public readonly code: string;
  public readonly category: ArchiveErrorCategory;
  public readonly retryable: boolean;
  public readonly awsErrorName?: string;
  public readonly httpStatusCode?: number;

  constructor(options: {
    code: string;
    message: string;
    category: ArchiveErrorCategory;
    retryable: boolean;
    awsErrorName?: string;
    httpStatusCode?: number;
    cause?: unknown;
  }) {
    super(redactSecretPatterns(options.message), { cause: options.cause });
    this.name = 'ArchiveError';
    this.code = options.code;
    this.category = options.category;
    this.retryable = options.retryable;
    this.awsErrorName = options.awsErrorName;
    this.httpStatusCode = options.httpStatusCode;
  }
}

const PERMANENT_PERMISSION_NAMES = new Set([
  'AccessDeniedException',
  'AccessDenied',
  'UnauthorizedOperation',
  'UnrecognizedClientException',
  'InvalidSignatureException',
  'SignatureDoesNotMatch',
  'InvalidClientTokenId',
  'ExpiredTokenException',
]);

const PERMANENT_VALIDATION_NAMES = new Set([
  'ValidationException',
  'ResourceNotFoundException',
  'ItemCollectionSizeLimitExceededException',
  'SerializationException',
]);

const CONFLICT_FENCED_NAMES = new Set([
  'ConditionalCheckFailedException',
  'TransactionCanceledException',
]);

const TRANSIENT_AWS_NAMES = new Set([
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
  'LimitExceededException',
  'InternalServerError',
  'ServiceUnavailable',
  'TimeoutError',
  'NetworkingError',
  'RequestTimeout',
  'AbortError',
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
]);

/**
 * Strips any accidental AWS access key IDs, secret strings, or SigV4 headers from error logs.
 */
export function redactSecretPatterns(input: string): string {
  return input
    .replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED_ACCESS_KEY_ID]')
    .replace(
      /(SecretAccessKey|aws_secret_access_key|secretAccessKey)\s*[:=]\s*[^\s,;]+/gi,
      '$1=[REDACTED]',
    )
    .replace(
      /(Credential=|Signature=)[^\s,;]+/gi,
      '$1[REDACTED]',
    );
}

/**
 * Classifies AWS SDK, HTTP, and network errors into retryable vs permanent categories.
 */
export function classifyAwsError(err: unknown): ArchiveError {
  if (err instanceof ArchiveError) {
    return err;
  }

  const anyErr = err as {
    name?: string;
    code?: string;
    message?: string;
    $metadata?: { httpStatusCode?: number };
    cause?: { code?: string; name?: string; message?: string };
  };

  const awsName = anyErr?.name || anyErr?.code || '';
  const causeCode = anyErr?.cause?.code || '';
  const httpStatusCode = anyErr?.$metadata?.httpStatusCode;
  const rawMessage = anyErr?.message || String(err);

  if (PERMANENT_PERMISSION_NAMES.has(awsName) || httpStatusCode === 403) {
    return new ArchiveError({
      code: 'AWS_PERMISSION_DENIED',
      message: `AWS permission or credential error (${awsName || 'HTTP 403'}): ${rawMessage}`,
      category: 'PERMANENT_PERMISSION',
      retryable: false,
      awsErrorName: awsName || undefined,
      httpStatusCode,
      cause: err,
    });
  }

  if (CONFLICT_FENCED_NAMES.has(awsName)) {
    return new ArchiveError({
      code: 'MANIFEST_LEASE_CONFLICT',
      message: `Conditional DynamoDB write rejected (${awsName}): ${rawMessage}`,
      category: 'CONFLICT_FENCED',
      retryable: false,
      awsErrorName: awsName,
      httpStatusCode,
      cause: err,
    });
  }

  if (PERMANENT_VALIDATION_NAMES.has(awsName)) {
    return new ArchiveError({
      code: 'DYNAMODB_VALIDATION_ERROR',
      message: `Permanent DynamoDB validation/resource error (${awsName}): ${rawMessage}`,
      category: 'PERMANENT_VALIDATION',
      retryable: false,
      awsErrorName: awsName,
      httpStatusCode,
      cause: err,
    });
  }

  const lowerMsg = rawMessage.toLowerCase();
  const isNetworkTransient =
    TRANSIENT_AWS_NAMES.has(awsName) ||
    TRANSIENT_NETWORK_CODES.has(causeCode) ||
    TRANSIENT_NETWORK_CODES.has(anyErr?.code || '') ||
    httpStatusCode === 429 ||
    (httpStatusCode !== undefined && httpStatusCode >= 500) ||
    lowerMsg.includes('fetch failed') ||
    lowerMsg.includes('network') ||
    lowerMsg.includes('socket hang up') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('timeout');

  if (isNetworkTransient) {
    return new ArchiveError({
      code: 'TRANSIENT_DYNAMODB_ERROR',
      message: `Transient DynamoDB/network error (${awsName || causeCode || httpStatusCode || 'network'}): ${rawMessage}`,
      category: 'TRANSIENT',
      retryable: true,
      awsErrorName: awsName || causeCode || undefined,
      httpStatusCode,
      cause: err,
    });
  }

  return new ArchiveError({
    code: 'ARCHIVE_UNEXPECTED_ERROR',
    message: `Unexpected archive error (${awsName || 'unknown'}): ${rawMessage}`,
    category: 'PERMANENT_VALIDATION',
    retryable: false,
    awsErrorName: awsName || undefined,
    httpStatusCode,
    cause: err,
  });
}
