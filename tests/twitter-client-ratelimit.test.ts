import { afterEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';

const validCookies = {
  authToken: 'test_auth_token',
  ct0: 'test_ct0_token',
  cookieHeader: 'auth_token=test_auth_token; ct0=test_ct0_token',
  source: 'test',
};

type TwitterClientPrivate = TwitterClient & {
  fetchWithTimeout: (url: string, init: RequestInit, operationHint?: string) => Promise<Response>;
};

const originalFetch = global.fetch;
const originalRateLimitDebug = process.env.BIRD_DEBUG_RATELIMIT;

afterEach(() => {
  global.fetch = originalFetch;
  if (originalRateLimitDebug === undefined) {
    delete process.env.BIRD_DEBUG_RATELIMIT;
  } else {
    process.env.BIRD_DEBUG_RATELIMIT = originalRateLimitDebug;
  }
  vi.restoreAllMocks();
});

describe('TwitterClient rate-limit debug logging', () => {
  it('logs exactly one stderr line with operation, method, status, and headers', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = new Response('{}', {
      status: 429,
      headers: {
        'x-rate-limit-limit': '50',
        'x-rate-limit-remaining': '0',
        'x-rate-limit-reset': '1761900000',
      },
    });
    global.fetch = vi.fn().mockResolvedValue(response) as unknown as typeof fetch;

    const client = new TwitterClient({ cookies: validCookies }) as unknown as TwitterClientPrivate;
    await client.fetchWithTimeout('https://x.com/i/api/graphql/query-id/TweetDetail', { method: 'post' });

    expect(stderr).toHaveBeenCalledTimes(1);
    const line = String(stderr.mock.calls[0]?.[0]);
    expect(line.startsWith('[bird][debug][ratelimit] ')).toBe(true);
    expect(JSON.parse(line.slice('[bird][debug][ratelimit] '.length))).toMatchObject({
      operation: 'TweetDetail',
      method: 'POST',
      status: 429,
      limit: '50',
      remaining: '0',
      reset: '1761900000',
    });
  });

  it('labels the UserArticlesTweets GraphQL path correctly', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = vi.fn().mockResolvedValue(
      new Response('{}', {
        status: 200,
        headers: { 'x-rate-limit-remaining': '19' },
      }),
    ) as unknown as typeof fetch;

    const client = new TwitterClient({ cookies: validCookies }) as unknown as TwitterClientPrivate;
    await client.fetchWithTimeout('https://x.com/i/api/graphql/query-id/UserArticlesTweets?variables=%7B%7D', {
      method: 'GET',
    });

    expect(stderr).toHaveBeenCalledTimes(1);
    const line = String(stderr.mock.calls[0]?.[0]);
    expect(JSON.parse(line.slice('[bird][debug][ratelimit] '.length))).toMatchObject({
      operation: 'UserArticlesTweets',
      method: 'GET',
      status: 200,
    });
  });

  it('does not log when BIRD_DEBUG_RATELIMIT is unset', async () => {
    delete process.env.BIRD_DEBUG_RATELIMIT;
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = vi.fn().mockResolvedValue(new Response('{}')) as unknown as typeof fetch;

    const client = new TwitterClient({ cookies: validCookies }) as unknown as TwitterClientPrivate;
    await client.fetchWithTimeout('https://x.com/i/api/graphql/query-id/TweetDetail', { method: 'GET' });

    expect(stderr).not.toHaveBeenCalled();
  });
});
