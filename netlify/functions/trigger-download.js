const GITHUB_API = 'https://api.github.com';
const REPO_OWNER = 'hanshu1202';
const REPO_NAME = 'Tomato-Novel-Downloader';
const WORKFLOW_FILE = 'download_novel.yml';

// In-memory run tracking (for demo - use Redis/KV in production)
const runStore = new Map();

function verifyToken(event) {
  const authHeader = event.headers.authorization || event.headers.Authorization;
  const expectedToken = process.env.WEBHOOK_SECRET;

  let providedToken = null;
  if (authHeader) {
    if (authHeader.startsWith('Bearer ')) {
      providedToken = authHeader.slice(7);
    } else {
      providedToken = authHeader;
    }
  }
  if (!providedToken) {
    providedToken = event.headers['x-webhook-secret'] || event.headers['X-Webhook-Secret'];
  }

  if (expectedToken && providedToken !== expectedToken) {
    return { valid: false, error: 'Invalid or missing webhook secret' };
  }
  return { valid: true };
}

async function githubRequest(url, token, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
}

async function triggerWorkflow(githubToken, inputs) {
  const response = await githubRequest(
    `${GITHUB_API}/repos/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
    githubToken,
    {
      method: 'POST',
      body: JSON.stringify({ ref: 'main', inputs }),
    }
  );
  return response.status === 204;
}

async function getLatestRunId(githubToken, inputs) {
  // Wait a moment for workflow to register
  await new Promise(r => setTimeout(r, 3000));

  const response = await githubRequest(
    `${GITHUB_API}/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs?workflow_id=${WORKFLOW_FILE}&per_page=5`,
    githubToken
  );

  if (!response.ok) return null;

  const data = await response.json();
  const run = data.workflow_runs.find(r =>
    r.head_branch === 'main' &&
    r.event === 'workflow_dispatch' &&
    JSON.stringify(r.inputs) === JSON.stringify(inputs)
  );
  return run ? run.id : null;
}

async function waitForRunCompletion(githubToken, runId, maxWaitMs = 300000) {
  const start = Date.now();
  const pollInterval = 8000;

  while (Date.now() - start < maxWaitMs) {
    const response = await githubRequest(
      `${GITHUB_API}/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs/${runId}`,
      githubToken
    );

    if (!response.ok) return { success: false, error: 'Failed to fetch run status' };

    const run = await response.json();
    const { conclusion, html_url, artifacts_url, name } = run;

    if (conclusion === 'success') {
      return { success: true, artifacts_url, html_url, name };
    } else if (conclusion === 'failure' || conclusion === 'cancelled' || conclusion === 'timed_out') {
      return { success: false, error: `Run ${conclusion}`, html_url };
    }

    await new Promise(r => setTimeout(r, pollInterval));
  }

  return { success: false, error: 'Timeout waiting for workflow' };
}

async function downloadArtifact(githubToken, artifactsUrl) {
  const response = await githubRequest(artifactsUrl, githubToken);
  if (!response.ok) return null;

  const data = await response.json();
  const artifact = data.artifacts.find(a => a.name === 'downloaded-novel');
  if (!artifact) return null;

  // Download the actual zip
  const downloadResponse = await fetch(artifact.archive_download_url, {
    headers: { 'Authorization': `Bearer ${githubToken}`, 'Accept': 'application/zip' },
  });

  if (!downloadResponse.ok) return null;

  return await downloadResponse.arrayBuffer();
}

exports.handler = async (event, context) => {
  const verification = verifyToken(event);
  if (!verification.valid) {
    return { statusCode: 403, body: JSON.stringify({ error: verification.error }) };
  }

  const githubToken = process.env.GITHUB_TOKEN;
  if (!githubToken) {
    return { statusCode: 500, body: JSON.stringify({ error: 'GITHUB_TOKEN not configured' }) };
  }

  // Route: POST /trigger - start download
  if (event.httpMethod === 'POST' && event.path.endsWith('/trigger-download')) {
    try {
      const payload = JSON.parse(event.body);
      const { novel_url, start_chapter, end_chapter } = payload;

      if (!novel_url || !novel_url.includes('tomatomtl.com/book/')) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Invalid TomatoMTL novel URL' }) };
      }

      const inputs = {
        novel_url,
        start_chapter: String(start_chapter || 1),
        end_chapter: String(end_chapter || ''),
      };

      const triggered = await triggerWorkflow(githubToken, inputs);
      if (!triggered) {
        return { statusCode: 500, body: JSON.stringify({ error: 'Failed to trigger workflow' }) };
      }

      // Find the run ID
      const runId = await getLatestRunId(githubToken, inputs);
      if (!runId) {
        return { statusCode: 500, body: JSON.stringify({ error: 'Could not find workflow run' }) };
      }

      // Store run for polling
      const runKey = `${runId}`;
      runStore.set(runKey, {
        runId,
        inputs,
        status: 'running',
        startTime: Date.now(),
      });

      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          success: true,
          run_id: runId,
          message: 'Download started. Poll /api/trigger-download/status?run_id=' + runId,
          status_url: `/.netlify/functions/trigger-download/status?run_id=${runId}`,
          download_url: `/.netlify/functions/trigger-download/download?run_id=${runId}`,
        }),
      };
    } catch (err) {
      return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
    }
  }

  // Route: GET /status - check run status
  if (event.httpMethod === 'GET' && event.path.endsWith('/status')) {
    const runId = event.queryStringParameters?.run_id;
    if (!runId) {
      return { statusCode: 400, body: JSON.stringify({ error: 'run_id required' }) };
    }

    const stored = runStore.get(runId);
    if (!stored) {
      return { statusCode: 404, body: JSON.stringify({ error: 'Run not found' }) };
    }

    // If already completed, return cached result
    if (stored.status === 'completed') {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'completed',
          artifact_ready: true,
          download_url: `/.netlify/functions/trigger-download/download?run_id=${runId}`,
          filename: stored.filename,
        }),
      };
    }

    // If failed
    if (stored.status === 'failed') {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'failed',
          error: stored.error,
        }),
      };
    }

    // Check GitHub for current status
    try {
      const result = await waitForRunCompletion(githubToken, runId, 30000); // 30s timeout for status check

      if (result.success) {
        // Download artifact
        const artifactBuffer = await downloadArtifact(githubToken, result.artifacts_url);
        if (artifactBuffer) {
          // Generate filename from novel title
          const novelTitle = stored.inputs.novel_url.split('/book/')[1]?.split('/')[0] || 'novel';
          const filename = `${novelTitle}.zip`;

          stored.status = 'completed';
          stored.artifact = Buffer.from(artifactBuffer);
          stored.filename = filename;

          return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              status: 'completed',
              artifact_ready: true,
              download_url: `/.netlify/functions/trigger-download/download?run_id=${runId}`,
              filename,
              run_url: result.html_url,
            }),
          };
        } else {
          stored.status = 'failed';
          stored.error = 'Artifact not found';
          return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'failed', error: 'Artifact not found' }) };
        }
      } else if (result.success === false) {
        stored.status = 'failed';
        stored.error = result.error;
        return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'failed', error: result.error, run_url: result.html_url }) };
      }
    } catch (err) {
      // Still running or error
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'running', progress: 'Workflow in progress...' }),
    };
  }

  // Route: GET /download - serve the artifact zip directly
  if (event.httpMethod === 'GET' && event.path.endsWith('/download')) {
    const runId = event.queryStringParameters?.run_id;
    if (!runId) {
      return { statusCode: 400, body: 'run_id required' };
    }

    const stored = runStore.get(runId);
    if (!stored || stored.status !== 'completed' || !stored.artifact) {
      return { statusCode: 404, body: 'Artifact not ready or not found' };
    }

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${stored.filename}"`,
        'Content-Length': stored.artifact.length.toString(),
      },
      body: stored.artifact.toString('base64'),
      isBase64Encoded: true,
    };
  }

  return { statusCode: 404, body: 'Not found' };
};