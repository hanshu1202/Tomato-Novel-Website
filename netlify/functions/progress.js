/**
 * Progress Netlify Function - Polls GitHub Actions run status
 * Based on Andrew TTS progress.js pattern
 */

const GITHUB_API = 'https://api.github.com';

const OWNER = process.env.GITHUB_REPO_OWNER || 'hanshu1202';
const REPO = process.env.GITHUB_REPO_NAME || 'Tomato-Novel-Downloader';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

// In-memory store (shared with trigger.js in same deployment)
const runStore = new Map();

async function githubRequest(url, options = {}) {
  if (!GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN not configured in Netlify environment variables');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    clearTimeout(timeout);

    if (!response.ok) {
      const error = await response.text().catch(() => 'Unknown error');
      throw new Error(`GitHub API error: ${response.status} ${error}`);
    }

    return response.json();
  } catch (err) {
    clearTimeout(timeout);
    if (err.name === 'AbortError') {
      throw new Error('Request timeout - GitHub API took too long');
    }
    throw err;
  }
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

  const runId = event.queryStringParameters?.run_id;
  if (!runId) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing run_id parameter' }) };
  }

  if (runId === 'pending') {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        run_id: 'pending',
        status: 'queued',
        progress: 0,
        message: 'Workflow dispatched. Check GitHub Actions for run ID.',
      }),
    };
  }

  try {
    // Get run status from GitHub
    const run = await githubRequest(`${GITHUB_API}/repos/${OWNER}/${REPO}/actions/runs/${runId}`);

    let status = 'queued';
    let progress = 0;
    let releaseUrl = null;
    let releaseName = null;

    switch (run.status) {
      case 'queued':
      case 'waiting':
        status = 'queued';
        break;
      case 'in_progress':
        status = 'in_progress';
        progress = 10;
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