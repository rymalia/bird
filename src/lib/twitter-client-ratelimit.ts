type RateLimitResponse = Pick<Response, 'status'> & {
  headers?: Pick<Headers, 'get'>;
};

/**
 * Return the operation represented by an X request URL.
 *
 * GraphQL URLs end in /<query-id>/<Operation>. For REST-style endpoints, use
 * the endpoint path without its .json suffix so the label remains useful when
 * there is no GraphQL operation name.
 */
export function getRateLimitOperation(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const segments = pathname.split('/').filter(Boolean);
    const graphqlIndex = segments.lastIndexOf('graphql');

    if (graphqlIndex >= 0) {
      return segments[graphqlIndex + 2] ?? 'graphql';
    }

    const endpoint = segments.join('/');
    return endpoint.replace(/\.json$/i, '') || 'unknown';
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
  init: Pick<RequestInit, 'method'>,
  response: RateLimitResponse,
  operationHint?: string,
): void {
  if (process.env.BIRD_DEBUG_RATELIMIT !== '1') {
    return;
  }

  const reset = response.headers?.get('x-rate-limit-reset');
  console.error(
    `[bird][debug][ratelimit] ${JSON.stringify({
      operation: operationHint ?? getRateLimitOperation(url),
      method: init.method?.toUpperCase() ?? 'GET',
      status: response.status,
      limit: response.headers?.get('x-rate-limit-limit') ?? null,
      remaining: response.headers?.get('x-rate-limit-remaining') ?? null,
      reset: reset ?? null,
      resetAt: reset && /^\d+$/.test(reset) ? new Date(Number(reset) * 1000).toISOString() : null,
      at: new Date().toISOString(),
    })}`,
  );
}
