/**
 * Progress Netlify Function - Polls GitHub Actions run status
 * Based on Andrew TTS progress.js pattern
 */

const GITHUB_API = 'https://api.github.com';

const OWNER = process.env.GITHUB_REPO_OWNER || 'hanshu1202';
const REPO = process.env.GITHUB_REPO_NAME || 'Tomato-Novel-Downloader';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

// In-memory store (shared with trigger.js in same deployment)
const runStore = new Map();

function verifyToken(event) {
  const authHeader = event.headers.authorization || event.headers.Authorization || '';
  const webhookSecret = event.headers['x-webhook-secret'] || event.headers['X-Webhook-Secret'] || '';

  const bearerToken = authHeader.replace('Bearer ', '');
  return (bearerToken === WEBHOOK_SECRET) || (webhookSecret === WEBHOOK_SECRET);
}

async function githubRequest(url, options = {}) {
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

  // Verify token (optional for progress - can be public)
  // if (!verifyToken(event)) {
  //   return { statusCode: 403, headers, body: JSON.stringify({ error: 'Invalid token' }) };
  // }

  const runId = event.queryStringParameters?.run_id;
  if (!runId) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing run_id parameter' }) };
  }

  try {
    // Get run status from GitHub
    const run = await githubRequest(`${GITHUB_API}/repos/${OWNER}/${REPO}/actions/runs/${runId}`);

    let status = 'queued';
    let progress = 0;
    let completedChapters = 0;
    let totalChapters = 0;
    let releaseUrl = null;
    let releaseName = null;

    switch (run.status) {
      case 'queued':
      case 'waiting':
        status = 'queued';
        break;
      case 'in_progress':
        status = 'in_progress';
        // Try to estimate progress from logs or job data
        // For now, we'll use a simple heuristic
        progress = 10; // Will be updated by frontend based on chapter info
        break;
      case 'completed':
        if (run.conclusion === 'success') {
          status = 'completed';
          progress = 100;

          // Find the release created by this run
          try {
            const releases = await githubRequest(
              `${GITHUB_API}/repos/${OWNER}/${REPO}/releases?per_page=20`
            );

            // Look for release matching this run's chapter range
            const runData = runStore.get(runId.toString()) || {};
            const startCh = runData.startChapter || 1;
            const endCh = runData.endChapter || 'ALL';

            const matchingRelease = releases.find(r =>
              r.tag_name && r.tag_name.includes(`novel-${runData.bookId || ''}-ch${startCh}`)
            );

            if (matchingRelease && matchingRelease.assets.length > 0) {
              releaseUrl = matchingRelease.assets[0].browser_download_url;
              releaseName = matchingRelease.name;
            }
          } catch (e) {
            console.warn('Could not fetch release:', e);
          }
        } else {
          status = 'failed';
        }
        break;
      default:
        status = 'failed';
    }

    // Update stored run data
    const existingData = runStore.get(runId.toString()) || {};
    runStore.set(runId.toString(), {
      ...existingData,
      status,
      progress,
      completedChapters,
      totalChapters,
      releaseUrl,
      releaseName,
      githubStatus: run.status,
      githubConclusion: run.conclusion,
      updatedAt: new Date().toISOString(),
    });

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        run_id: runId,
        status,
        progress,
        completed_chapters: completedChapters,
        total_chapters: totalChapters,
        release_url: releaseUrl,
        release_name: releaseName,
        github_status: run.status,
        github_conclusion: run.conclusion,
        html_url: run.html_url,
      }),
    };
  } catch (error) {
    console.error('Progress error:', error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: error.message || 'Failed to fetch progress' }),
    };
  }
}