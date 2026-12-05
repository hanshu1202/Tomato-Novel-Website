const GITHUB_API = 'https://api.github.com';
const REPO_OWNER = 'hanshu1202';
const REPO_NAME = 'Tomato-Novel-Downloader';
const WORKFLOW_FILE = 'download_novel.yml';

exports.handler = async (event, context) => {
  // Only allow POST
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  // Check for auth token (optional - add basic protection)
  const authHeader = event.headers.authorization || event.headers.Authorization;
  const expectedToken = process.env.WEBHOOK_SECRET;

  // Allow both Bearer token and custom header for flexibility
  let providedToken = null;
  if (authHeader) {
    if (authHeader.startsWith('Bearer ')) {
      providedToken = authHeader.slice(7);
    } else {
      providedToken = authHeader;
    }
  }

  // Also check custom header
  if (!providedToken) {
    providedToken = event.headers['x-webhook-secret'] || event.headers['X-Webhook-Secret'];
  }

  if (expectedToken && providedToken !== expectedToken) {
    return { statusCode: 403, body: JSON.stringify({ error: 'Invalid or missing webhook secret' }) };
  }

  try {
    const payload = JSON.parse(event.body);
    const { novel_url, start_chapter, end_chapter } = payload;

    if (!novel_url) {
      return { statusCode: 400, body: JSON.stringify({ error: 'novel_url is required' }) };
    }

    // Validate URL format
    if (!novel_url.includes('tomatomtl.com/book/')) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Invalid TomatoMTL novel URL' }) };
    }

    // Trigger GitHub Actions workflow
    const response = await fetch(
      `${GITHUB_API}/repos/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      {
        method: 'POST',
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${process.env.GITHUB_TOKEN}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ref: 'main',
          inputs: {
            novel_url,
            start_chapter: String(start_chapter || 1),
            end_chapter: String(end_chapter || ''),
          },
        }),
      }
    );

    if (response.status === 204) {
      // Success - workflow triggered
      const runUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${WORKFLOW_FILE}`;
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          success: true,
          message: 'Download started! Check the Actions tab for progress.',
          run_url: runUrl,
          artifact_name: 'downloaded-novel',
        }),
      };
    } else {
      const errorText = await response.text();
      console.error('GitHub API error:', response.status, errorText);
      return {
        statusCode: response.status,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error: 'Failed to trigger workflow',
          details: errorText,
        }),
      };
    }
  } catch (err) {
    console.error('Function error:', err);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Internal server error', message: err.message }),
    };
  }
};