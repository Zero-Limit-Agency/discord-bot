const Parser = require('rss-parser');

/*
 * Reads a YouTube channel through its public RSS feed: free, no API key,
 * no quota. The feed lists the channel's 15 latest videos and Shorts.
 */

const FEED_URL = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const CHANNEL_ID_PATTERN = /^UC[\w-]{22}$/;
const REQUEST_TIMEOUT_MS = 10000;
// The cookies skip the EU consent page that would hide the channel page.
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; DiscordBot YouTube notifications)',
  'Accept-Language': 'en',
  Cookie: 'SOCS=CAI; CONSENT=YES+1',
};

const parser = new Parser({ customFields: { item: [['yt:videoId', 'videoId'], ['media:group', 'mediaGroup']] } });

const request = async (url, fetcher) => {
  const response = await fetcher(url, { headers: HEADERS, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  if (!response.ok) {
    throw new Error(`YouTube answered ${response.status}`);
  }

  return response.text();
};

const toVideo = (item) => {
  const id = item.videoId || String(item.id || '').replace(/^yt:video:/, '');
  const url = typeof item.link === 'string' ? item.link : `https://www.youtube.com/watch?v=${id}`;

  if (!id) {
    return null;
  }

  return {
    id,
    title: String(item.title || '').trim() || 'YouTube',
    url,
    isShort: url.includes('/shorts/'),
    publishedAt: item.isoDate || item.pubDate || null,
    thumbnail: item.mediaGroup?.['media:thumbnail']?.[0]?.$?.url || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
};

/**
 * Latest videos of a channel, newest first.
 */
const fetchYoutubeVideos = async (channelId, { fetcher = fetch } = {}) => {
  const feed = await parser.parseString(await request(`${FEED_URL}${channelId}`, fetcher));
  return {
    name: String(feed.title || '').trim() || channelId,
    url: `https://www.youtube.com/channel/${channelId}`,
    videos: (feed.items || []).map(toVideo).filter(Boolean),
  };
};

/**
 * Accepts a channel ID (UC...), a channel link (/channel/UC..., /@handle,
 * /c/name, /user/name) or a bare @handle, and returns the channel ID.
 */
const resolveYoutubeChannelId = async (input, { fetcher = fetch } = {}) => {
  const value = String(input || '').trim();

  if (CHANNEL_ID_PATTERN.test(value)) {
    return value;
  }

  const direct = /youtube\.com\/channel\/(UC[\w-]{22})/i.exec(value);

  if (direct) {
    return direct[1];
  }

  let pageUrl = null;

  if (/^@[\w.-]{2,100}$/.test(value)) {
    pageUrl = `https://www.youtube.com/${value}`;
  } else if (/^(https?:\/\/)?(www\.|m\.)?youtube\.com\/(@[\w.-]+|c\/[\w.-]+|user\/[\w.-]+)/i.test(value)) {
    pageUrl = value.startsWith('http') ? value : `https://${value}`;
  }

  if (!pageUrl) {
    return null;
  }

  const html = await request(pageUrl, fetcher);
  const match = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(html)
    || /"externalId":"(UC[\w-]{22})"/.exec(html)
    || /"channelId":"(UC[\w-]{22})"/.exec(html);
  return match ? match[1] : null;
};

module.exports = {
  CHANNEL_ID_PATTERN,
  fetchYoutubeVideos,
  resolveYoutubeChannelId,
};
