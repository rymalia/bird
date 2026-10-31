import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverQueryIds } from '../src/lib/runtime-query-ids.js';
import { TwitterClient } from '../src/lib/twitter-client.js';
import { validCookies } from './twitter-client-fixtures.js';

type RateLimitLog = {
  operation: string;
  method: string;
  status: number;
  limit: string | null;
  remaining: string | null;
  reset: string | null;
  resetAt: string | null;
  at: string;
};

type TwitterClientQueryIdsPrivate = TwitterClient & {
  getFollowersQueryIds: () => Promise<string[]>;
  refreshQueryIds: () => Promise<void>;
};

const originalRateLimitDebug = process.env.BIRD_DEBUG_RATELIMIT;
const reset = '1761900000';
const resetAt = new Date(Number(reset) * 1000).toISOString();
const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const rateLimitHeaders = {
  'x-rate-limit-limit': '50',
  'x-rate-limit-remaining': '7',
  'x-rate-limit-reset': reset,
};

const tweetPayload = (id = '12345') => ({
  data: {
    tweetResult: {
      result: {
        rest_id: id,
        legacy: {
          full_text: 'Tweet body survives logging',
          created_at: 'Mon Jan 01 00:00:00 +0000 2024',
          reply_count: 0,
          retweet_count: 0,
          favorite_count: 0,
        },
        core: {
          user_results: {
            result: {
              legacy: { screen_name: 'user', name: 'User' },
            },
          },
        },
      },
    },
  },
});

const response = (body: unknown, status = 200, headers: HeadersInit = rateLimitHeaders): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers,
  });

const readLogs = (stderr: { mock: { calls: unknown[][] } }): RateLimitLog[] =>
  stderr.mock.calls.map(([message]) => {
    const line = String(message);
    expect(line.startsWith('[bird][debug][ratelimit] ')).toBe(true);
    return JSON.parse(line.slice('[bird][debug][ratelimit] '.length)) as RateLimitLog;
  });

const expectLog = (log: RateLimitLog, expected: Pick<RateLimitLog, 'operation' | 'method' | 'status'>): void => {
  expect(Object.keys(log).sort()).toEqual(
    ['operation', 'method', 'status', 'limit', 'remaining', 'reset', 'resetAt', 'at'].sort(),
  );
  expect(log).toEqual({
    operation: expected.operation,
    method: expected.method,
    status: expected.status,
    limit: '50',
    remaining: '7',
    reset,
    resetAt,
    at: expect.stringMatching(ISO_TIMESTAMP_REGEX),
  });
  expect(Number.isNaN(Date.parse(log.at))).toBe(false);
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (originalRateLimitDebug === undefined) {
    delete process.env.BIRD_DEBUG_RATELIMIT;
  } else {
    process.env.BIRD_DEBUG_RATELIMIT = originalRateLimitDebug;
  }
});

describe('TwitterClient rate-limit debug logging', () => {
  it('logs a public GraphQL GET with every field and leaves its body readable', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const fetchMock = vi.fn().mockResolvedValue(response(tweetPayload()));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new TwitterClient({ cookies: validCookies }).getTweet('12345');

    expect(result.success).toBe(true);
    expect(result.tweet?.text).toBe('Tweet body survives logging');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'GET' });
    const logs = readLogs(stderr);
    expect(logs).toHaveLength(1);
    expectLog(logs[0] as RateLimitLog, { operation: 'TweetDetail', method: 'GET', status: 200 });
    expect(stdout).not.toHaveBeenCalled();
  });

  it('logs exactly the public 404 GET to POST fallback with the right methods', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response('not found', 404))
      .mockResolvedValueOnce(response(tweetPayload()));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new TwitterClient({ cookies: validCookies }).getTweet('12345');

    expect(result.success).toBe(true);
    expect(result.tweet?.text).toBe('Tweet body survives logging');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([, init]) => (init as RequestInit).method)).toEqual(['GET', 'POST']);
    const logs = readLogs(stderr);
    expect(logs).toHaveLength(2);
    expectLog(logs[0] as RateLimitLog, { operation: 'TweetDetail', method: 'GET', status: 404 });
    expectLog(logs[1] as RateLimitLog, { operation: 'TweetDetail', method: 'POST', status: 200 });
    expect(stdout).not.toHaveBeenCalled();
  });

  it('logs stable REST operations through the public followers fallback', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response('graphql not found', 404))
      .mockResolvedValueOnce(response('graphql not found', 404))
      .mockResolvedValueOnce(response('x.com REST not found', 404))
      .mockResolvedValueOnce(
        response({
          users: [{ id_str: '9', screen_name: 'follower', name: 'Follower' }],
          next_cursor_str: '0',
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const client = new TwitterClient({ cookies: validCookies });
    const clientPrivate = client as TwitterClientQueryIdsPrivate;
    clientPrivate.getFollowersQueryIds = async () => ['query-id'];
    clientPrivate.refreshQueryIds = async () => {};
    const result = await client.getFollowers('123', 1);

    expect(result.success).toBe(true);
    expect(result.users?.[0]?.username).toBe('follower');
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[2]?.[0])).toBe(
      'https://x.com/i/api/1.1/followers/list.json?user_id=123&count=1&skip_status=true&include_user_entities=false',
    );
    expect(String(fetchMock.mock.calls[3]?.[0])).toBe(
      'https://api.twitter.com/1.1/followers/list.json?user_id=123&count=1&skip_status=true&include_user_entities=false',
    );
    const logs = readLogs(stderr);
    expect(logs).toHaveLength(4);
    expectLog(logs[0] as RateLimitLog, { operation: 'Followers', method: 'GET', status: 404 });
    expectLog(logs[1] as RateLimitLog, { operation: 'Followers', method: 'GET', status: 404 });
    expectLog(logs[2] as RateLimitLog, { operation: '1.1/followers/list', method: 'GET', status: 404 });
    expectLog(logs[3] as RateLimitLog, { operation: '1.1/followers/list', method: 'GET', status: 200 });
    expect(stdout).not.toHaveBeenCalled();
  });

  it('labels public upload requests with their command', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ media_id_string: '1' }))
      .mockResolvedValueOnce(response('{}'))
      .mockResolvedValueOnce(response({}));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new TwitterClient({ cookies: validCookies }).uploadMedia({
      data: new Uint8Array([1]),
      mimeType: 'image/png',
    });

    expect(result.success).toBe(true);
    const logs = readLogs(stderr);
    expect(logs).toHaveLength(3);
    expectLog(logs[0] as RateLimitLog, { operation: 'upload/INIT', method: 'POST', status: 200 });
    expectLog(logs[1] as RateLimitLog, { operation: 'upload/APPEND', method: 'POST', status: 200 });
    expectLog(logs[2] as RateLimitLog, { operation: 'upload/FINALIZE', method: 'POST', status: 200 });
    expect(stdout).not.toHaveBeenCalled();
  });

  it('logs discovery page and bundle requests through the public discovery API', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const html = '<script src="https://abs.twimg.com/responsive-web/client-web/main.test.js"></script>';
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith('https://x.com/')) {
        return response(html);
      }
      if (url === 'https://abs.twimg.com/responsive-web/client-web/main.test.js') {
        return response('e.exports={queryId:"AAA",operationName:"CreateTweet"}');
      }
      throw new Error(`Unexpected discovery URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await discoverQueryIds({ targets: ['CreateTweet'], deadlineMs: 1000 });

    expect(result.discovered.get('CreateTweet')).toEqual({
      queryId: 'AAA',
      bundle: 'main.test.js',
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const logs = readLogs(stderr);
    expect(logs).toHaveLength(5);
    for (const log of logs.slice(0, 4)) {
      expectLog(log as RateLimitLog, { operation: 'discovery:page', method: 'GET', status: 200 });
    }
    expectLog(logs[4] as RateLimitLog, { operation: 'discovery:bundle', method: 'GET', status: 200 });
    expect(stdout).not.toHaveBeenCalled();
  });

  it('preserves discovery and GraphQL results for an out-of-range reset', async () => {
    process.env.BIRD_DEBUG_RATELIMIT = '1';
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const headers = { ...rateLimitHeaders, 'x-rate-limit-reset': '99999999999999999999' };
    const html = '<script src="https://abs.twimg.com/responsive-web/client-web/main.test.js"></script>';
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/TweetDetail')) {
        return response(tweetPayload(), 200, headers);
      }
      if (url.startsWith('https://x.com/')) {
        return response(html, 200, headers);
      }
      if (url === 'https://abs.twimg.com/responsive-web/client-web/main.test.js') {
        return response('e.exports={queryId:"AAA",operationName:"CreateTweet"}', 200, headers);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const discovery = await discoverQueryIds({ targets: ['CreateTweet'], deadlineMs: 1000 });
    const result = await new TwitterClient({ cookies: validCookies }).getTweet('12345');

    expect(discovery.discovered.get('CreateTweet')).toEqual({
      queryId: 'AAA',
      bundle: 'main.test.js',
    });
    expect(result).toMatchObject({
      success: true,
      tweet: { text: 'Tweet body survives logging' },
    });
    const logs = readLogs(stderr);
    expect(logs).toHaveLength(6);
    expect(logs.every((log) => log.resetAt === null)).toBe(true);
    expect(stdout).not.toHaveBeenCalled();
  });

  it('does not log or write stdout when BIRD_DEBUG_RATELIMIT is unset', async () => {
    delete process.env.BIRD_DEBUG_RATELIMIT;
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stdout = vi.spyOn(process.stdout, 'write');
    const fetchMock = vi.fn().mockResolvedValue(response(tweetPayload()));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new TwitterClient({ cookies: validCookies }).getTweet('12345');

    expect(result.success).toBe(true);
    expect(stderr).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
  });
});
