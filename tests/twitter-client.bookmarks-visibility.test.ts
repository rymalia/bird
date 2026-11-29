import { afterEach, describe, expect, it, vi } from 'vitest';
import { TwitterClient } from '../src/lib/twitter-client.js';
import type { GraphqlTweetResult } from '../src/lib/twitter-client-types.js';
import { validCookies } from './twitter-client-fixtures.js';

const originalFetch = global.fetch;
const sortIndex = '1880343906080247431';

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function tweet(id: string): GraphqlTweetResult {
  return {
    __typename: 'Tweet',
    rest_id: id,
    legacy: { full_text: `Post ${id}`, created_at: '2026-10-28T00:00:00Z', lang: 'en' },
    core: { user_results: { result: { legacy: { screen_name: 'author', name: 'Author' } } } },
  };
}

function wrapped(id: string): GraphqlTweetResult {
  return { __typename: 'TweetWithVisibilityResults', tweet: tweet(id) };
}

function page(folder: boolean, results: GraphqlTweetResult[], cursor?: string): Response {
  const entries = results.map((result) => ({
    sortIndex,
    content: { itemContent: { tweet_results: { result } } },
  }));
  const cursorEntries = cursor ? [{ content: { cursorType: 'Bottom', value: cursor } }] : [];
  return new Response(
    JSON.stringify({
      data: {
        [folder ? 'bookmark_collection_timeline' : 'bookmark_timeline_v2']: {
          timeline: { instructions: [{ entries: [...entries, ...cursorEntries] }] },
        },
      },
    }),
    { headers: { 'content-type': 'application/json' } },
  );
}

describe.each([false, true])('bookmark visibility wrappers (folder=%s)', (folder) => {
  const fetchAll = (client: TwitterClient, maxPages: number, includeRaw = false) =>
    folder
      ? client.getAllBookmarkFolderTimeline('123', { maxPages, includeRaw })
      : client.getAllBookmarks({ maxPages, includeRaw });

  it('returns all 20 mixed posts with their order, bookmark times, raw data, and next cursor', async () => {
    const results = Array.from({ length: 20 }, (_, index) =>
      index % 2 ? wrapped(String(index + 1)) : tweet(String(index + 1)),
    );
    const mockFetch = vi.fn().mockResolvedValueOnce(page(folder, results, 'next-page'));
    global.fetch = mockFetch as unknown as typeof fetch;

    const result = await fetchAll(new TwitterClient({ cookies: validCookies }), 1, true);

    expect(result.success).toBe(true);
    expect(result.tweets?.map((post) => post.id)).toEqual(results.map((post) => (post.tweet ?? post).rest_id));
    expect(result.nextCursor).toBe('next-page');
    expect(result.tweets?.every((post) => post.bookmarkedAt === '2026-10-29T01:01:29.239Z')).toBe(true);
    expect(result.tweets?.[1]).toMatchObject({
      text: 'Post 2',
      lang: 'en',
      _raw: { rest_id: '2' },
      _rawVisibility: { __typename: 'TweetWithVisibilityResults' },
    });
    expect(result.tweets?.[0]).not.toHaveProperty('_rawVisibility');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const variables = JSON.parse(new URL(mockFetch.mock.calls[0][0] as string).searchParams.get('variables') ?? '{}');
    expect(variables.count).toBe(20);
    expect(variables.cursor).toBeUndefined();
  });

  it('continues past a fully wrapped first page and deduplicates a plain copy on the next page', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => wrapped(String(index + 1)));
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(page(folder, firstPage, 'next-page'))
      .mockResolvedValueOnce(page(folder, [tweet('20'), wrapped('21')]));
    global.fetch = mockFetch as unknown as typeof fetch;

    const result = await fetchAll(new TwitterClient({ cookies: validCookies }), 2);

    expect(result.success).toBe(true);
    expect(result.tweets?.map((post) => post.id)).toEqual(Array.from({ length: 21 }, (_, index) => String(index + 1)));
    expect(result.tweets?.[0]).not.toHaveProperty('_raw');
    expect(result.tweets?.[0]).not.toHaveProperty('_rawVisibility');
    expect(result.nextCursor).toBeUndefined();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const variables = JSON.parse(new URL(mockFetch.mock.calls[1][0] as string).searchParams.get('variables') ?? '{}');
    expect(variables.cursor).toBe('next-page');
  });

  it('still ignores unavailable results and wrappers without a usable post', async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        page(folder, [
          { __typename: 'TweetUnavailable' },
          { __typename: 'TweetWithVisibilityResults', tweet: { __typename: 'TweetTombstone' } },
          wrapped('1'),
        ]),
      ) as unknown as typeof fetch;

    const result = await fetchAll(new TwitterClient({ cookies: validCookies }), 1);

    expect(result.success).toBe(true);
    expect(result.tweets?.map((post) => post.id)).toEqual(['1']);
  });
});
