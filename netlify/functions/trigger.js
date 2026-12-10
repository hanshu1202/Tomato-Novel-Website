/**
 * Trigger Netlify Function - Dispatches GitHub Actions workflow for novel download
 * Based on Andrew TTS trigger.js pattern
 */

const GITHUB_API = 'https://api.github.com';

const OWNER = process.env.GITHUB_REPO_OWNER || 'hanshu1202';
const REPO = process.env.GITHUB_REPO_NAME || 'Tomato-Novel-Downloader';
const WORKFLOW_FILE = process.env.WORKFLOW_FILE || 'download_novel.yml';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

// In-memory store for run metadata (use Netlify Blobs in production)
const runStore = new Map();

function verifyToken(event) {
  const authHeader = event.headers.authorization || event.headers.Authorization || '';
  const webhookSecret = event.headers['x-webhook-secret'] || event.headers['X-Webhook-Secret'] || '';

  const bearerToken = authHeader.replace('Bearer ', '');
  const valid = (bearerToken === WEBHOOK_SECRET) || (webhookSecret === WEBHOOK_SECRET);
  return valid;
}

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

async function findRunId() {
  // Wait a moment for the run to appear
  await new Promise(r => setTimeout(r, 1500));

  try {
    const runs = await githubRequest(
      `${GITHUB_API}/repos/${OWNER}/${REPO}/actions/runs?workflow_id=${WORKFLOW_FILE}&per_page=10`
    );

    // Return the most recent run as fallback
    if (runs.workflow_runs.length > 0) {
      return runs.workflow_runs[0].id;
    }
  } catch (err) {
    console.warn('Could not fetch run ID:', err.message);
  }

  return null;
}

export async function handler(event) {
  // CORS headers
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  // Verify token (optional for now - can be enabled later)
  // if (!verifyToken(event)) {
  //   return { statusCode: 403, headers, body: JSON.stringify({ error: 'Invalid token' }) };
  // }

  try {
    const body = JSON.parse(event.body || '{}');
    const { novel_url, start_chapter = '1', end_chapter = '', mode = 'fast' } = body;

    // Validate novel URL
    if (!novel_url || !novel_url.includes('tomatomtl.com/book/')) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: 'Invalid novel URL. Must be a tomatomtl.com/book/ URL' }),
      };
    }

    // Trigger workflow
    await githubRequest(
      `${GITHUB_API}/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      {
        method: 'POST',
        body: JSON.stringify({
          ref: 'main',
          inputs: {
            novel_url,
            start_chapter,
            end_chapter,
            mode,
          },
        }),
      }
    );

    // Find the run ID
    const runId = await findRunId();

    if (!runId) {
      return {
        statusCode: 202,
        headers,
        body: JSON.stringify({
          success: true,
          run_id: null,
          message: 'Workflow dispatched. Check GitHub Actions for run ID.',
          status_url: `/.netlify/functions/progress?run_id=pending`,
        }),
      };
    }

    // Store run metadata
    const runData = {
      id: runId,
      novelUrl: novel_url,
      startChapter: parseInt(start_chapter),
      endChapter: end_chapter ? parseInt(end_chapter) : null,
      mode,
      status: 'queued',
      createdAt: new Date().toISOString(),
    };
    runStore.set(runId.toString(), runData);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        run_id: runId,
        status_url: `/.netlify/functions/progress?run_id=${runId}`,
        download_url: `/.netlify/functions/download?run_id=${runId}`,
      }),
    };
  } catch (error) {
    console.error('Trigger error:', error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: error.message || 'Failed to trigger workflow' }),
    };
  }
}