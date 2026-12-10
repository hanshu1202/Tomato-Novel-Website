/**
 * Releases Netlify Function - Fetches all novel releases from GitHub
 * Based on Andrew TTS releases.js pattern
 */

const GITHUB_API = 'https://api.github.com';

const OWNER = process.env.GITHUB_REPO_OWNER || 'hanshu1202';
const REPO = process.env.GITHUB_REPO_NAME || 'Tomato-Novel-Downloader';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

function verifyToken(event) {
  const authHeader = event.headers.authorization || event.headers.Authorization || '';
  const webhookSecret = event.headers['x-webhook-secret'] || event.headers['X-Webhook-Secret'] || '';

  const bearerToken = authHeader.replace('Bearer ', '');
  return (bearerToken === WEBHOOK_SECRET) || (webhookSecret === WEBHOOK_SECRET);
}

async function githubRequest(url, options = {}) {
  if (!GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN not configured in Netlify environment variables');
  }

  const response = await fetch(url, {
    ...options,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`GitHub API error: ${response.status} ${error}`);
  }

  return response.json();
}

export async function handler(event) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  // Verify token - disabled for public library access
  // if (!verifyToken(event)) {
  //   return { statusCode: 403, headers, body: JSON.stringify({ error: 'Invalid token' }) };
  // }

  try {
    // Fetch all releases
    const releases = await githubRequest(`${GITHUB_API}/repos/${OWNER}/${REPO}/releases?per_page=50`);

    // Filter for novel releases (tag pattern: novel-{book_id}-ch{start}-{end})
    const novelReleases = releases
      .filter(r => r.tag_name && r.tag_name.startsWith('novel-'))
      .map(release => {
        // Parse tag: novel-{book_id}-ch{start}-{end}
        const tagParts = release.tag_name.match(/novel-(\d+)-ch(\d+)-(\d+)/);
        const bookId = tagParts ? tagParts[1] : null;
        const startChapter = tagParts ? parseInt(tagParts[2]) : null;
        const endChapter = tagParts ? parseInt(tagParts[3]) : null;

        // Get the .txt asset
        const txtAsset = release.assets.find(a => a.name.endsWith('.txt'));
        const assetUrl = txtAsset ? txtAsset.browser_download_url : null;
        const assetSize = txtAsset ? txtAsset.size : 0;
        const assetName = txtAsset ? txtAsset.name : null;

        return {
          id: release.id,
          tag_name: release.tag_name,
          name: release.name,
          body: release.body,
          created_at: release.created_at,
          published_at: release.published_at,
          html_url: release.html_url,
          book_id: bookId,
          start_chapter: startChapter,
          end_chapter: endChapter,
          asset: assetUrl ? {
            url: assetUrl,
            name: assetName,
            size: assetSize,
          } : null,
        };
      })
      .filter(r => r.asset) // Only releases with .txt assets
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)); // Newest first

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        releases: novelReleases,
        total: novelReleases.length,
      }),
    };
  } catch (error) {
    console.error('Releases error:', error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: error.message || 'Failed to fetch releases' }),
    };
  }
}