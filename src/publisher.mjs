import https from 'node:https';

export async function publishDraftPR({ owner, repo, branch, title, body, token }) {
  const t = token || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!t) {
    throw new Error('No GitHub token provided (GH_TOKEN)');
  }

  // 1. Search by head first so a replay never opens two
  const existingPRs = await listPRsByHead(owner, repo, branch, t);
  if (existingPRs && existingPRs.length > 0) {
    return existingPRs[0];
  }

  // 2. Open one draft PR via GitHub REST API
  const prData = {
    title: title || 'Nightshift automated security fixes',
    head: branch,
    base: 'main',
    body: body || 'Automated security fixes from Nightshift.',
    draft: true
  };

  return new Promise((resolve, reject) => {
    const dataStr = JSON.stringify(prData);
    const options = {
      hostname: 'api.github.com',
      path: `/repos/${owner}/${repo}/pulls`,
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${t}`,
        'User-Agent': 'nightshift-publisher',
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(dataStr)
      }
    };

    const req = https.request(options, (res) => {
      let bodyData = '';
      res.on('data', chunk => { bodyData += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(bodyData);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(json);
          } else {
            reject(new Error(`GitHub API error ${res.statusCode}: ${bodyData}`));
          }
        } catch (e) {
          reject(new Error(`Failed to parse GitHub response: ${bodyData}`));
        }
      });
    });

    req.on('error', err => reject(err));
    req.write(dataStr);
    req.end();
  });
}

function listPRsByHead(owner, repo, branch, token) {
  return new Promise((resolve, reject) => {
    const headParam = `${owner}:${branch}`;
    const options = {
      hostname: 'api.github.com',
      path: `/repos/${owner}/${repo}/pulls?head=${encodeURIComponent(headParam)}&state=open`,
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'User-Agent': 'nightshift-publisher',
        'Accept': 'application/vnd.github+json'
      }
    };

    const req = https.request(options, (res) => {
      let bodyData = '';
      res.on('data', chunk => { bodyData += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(bodyData);
          if (res.statusCode >= 200 && res.statusCode < 300 && Array.isArray(json)) {
            resolve(json);
          } else {
            resolve([]);
          }
        } catch (e) {
          resolve([]);
        }
      });
    });

    req.on('error', () => resolve([]));
    req.end();
  });
}
