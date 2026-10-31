type RateLimitResponse = Pick<Response, 'status'> & {
  headers?: Pick<Headers, 'get'>;
};

type RateLimitRequest = Pick<RequestInit, 'method' | 'body'>;
const JSON_SUFFIX_REGEX = /\.json$/i;
const RESET_SECONDS_REGEX = /^\d+$/;

function getBodyParameter(body: RequestInit['body'], name: string): string | null {
  if (typeof body === 'string') {
    return new URLSearchParams(body).get(name);
  }
  if (body instanceof URLSearchParams) {
    return body.get(name);
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const value = body.get(name);
    return typeof value === 'string' ? value : null;
  }
  return null;
}

/**
 * Return the operation represented by an X request URL.
 *
 * GraphQL URLs end in /<query-id>/<Operation>. For REST-style endpoints, use
 * the API version and endpoint path without transport-specific prefixes or its
 * .json suffix. Upload requests include their command when it is available.
 */
export function getRateLimitOperation(url: string, init?: Pick<RequestInit, 'body'>): string {
  try {
    const parsedUrl = new URL(url);
    const pathname = parsedUrl.pathname;
    const segments = pathname.split('/').filter(Boolean);
    const graphqlIndex = segments.lastIndexOf('graphql');

    if (graphqlIndex >= 0) {
      return segments[graphqlIndex + 2] ?? 'graphql';
    }

    const isUpload = parsedUrl.hostname === 'upload.twitter.com' || pathname.endsWith('/media/upload.json');
    if (isUpload) {
      const command = parsedUrl.searchParams.get('command') ?? getBodyParameter(init?.body, 'command');
      return command ? `upload/${command.toUpperCase()}` : 'upload';
    }

    const apiPrefixIndex = segments.findIndex((segment, index) => segment === 'api' && segments[index - 1] === 'i');
    const endpointSegments = apiPrefixIndex >= 0 ? segments.slice(apiPrefixIndex + 1) : segments;
    const endpoint = endpointSegments.join('/');
    return endpoint.replace(JSON_SUFFIX_REGEX, '') || 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * With BIRD_DEBUG_RATELIMIT=1, print one stderr line for each response from
 * the client's request choke point. stdout is never affected.
 */
export function logRateLimit(
  url: string,
  init: RateLimitRequest,
  response: RateLimitResponse,
  operationHint?: string,
): void {
  if (process.env.BIRD_DEBUG_RATELIMIT !== '1') {
    return;
  }

  try {
    const reset = response.headers?.get('x-rate-limit-reset');
    let resetAt: string | null = null;
    if (reset && RESET_SECONDS_REGEX.test(reset)) {
      const resetDate = new Date(Number(reset) * 1000);
      if (!Number.isNaN(resetDate.getTime())) {
        resetAt = resetDate.toISOString();
      }
    }

    console.error(
      `[bird][debug][ratelimit] ${JSON.stringify({
        operation: operationHint ?? getRateLimitOperation(url, init),
        method: init.method?.toUpperCase() ?? 'GET',
        status: response.status,
        limit: response.headers?.get('x-rate-limit-limit') ?? null,
        remaining: response.headers?.get('x-rate-limit-remaining') ?? null,
        reset: reset ?? null,
        resetAt,
        at: new Date().toISOString(),
      })}`,
    );
  } catch {
    // Debug logging must never affect the request outcome.
  }
}
