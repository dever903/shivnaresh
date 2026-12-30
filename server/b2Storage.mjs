import crypto from 'node:crypto';

let cachedAuth = null;
let cachedUploadTarget = null;

const cleanEnv = (v) => String(v || '').trim().replace(/^["']|["']$/g, '').trim();

export function getB2Config() {
  const bucketName = cleanEnv(process.env.B2_BUCKET_NAME);
  const keyId = cleanEnv(process.env.B2_KEY_ID);
  const appKey = cleanEnv(process.env.B2_APP_KEY);
  const publicBaseUrl = cleanEnv(process.env.B2_PUBLIC_BASE_URL).replace(/\/+$/, '');
  const bucketId = cleanEnv(process.env.B2_BUCKET_ID);
  const missing = [];
  if (!bucketName) missing.push('B2_BUCKET_NAME');
  if (!keyId) missing.push('B2_KEY_ID');
  if (!appKey) missing.push('B2_APP_KEY');
  if (!publicBaseUrl) missing.push('B2_PUBLIC_BASE_URL');
  return {
    configured: missing.length === 0 && /^https?:\/\//i.test(publicBaseUrl),
    bucketName,
    keyId,
    appKey,
    publicBaseUrl,
    bucketId,
    missing,
  };
}

export function isB2Configured() {
  return getB2Config().configured;
}

export function safeB2Key(rawKey) {
  const parts = String(rawKey || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..' && !p.includes('\0'));
  if (parts.length === 0) throw new Error('Invalid B2 object key');
  return parts
    .map((p) => p.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'file')
    .join('/');
}

export function buildB2PublicUrl(fileName) {
  const cfg = getB2Config();
  if (!cfg.publicBaseUrl) return '';
  const encoded = safeB2Key(fileName).split('/').map(encodeURIComponent).join('/');
  return `${cfg.publicBaseUrl}/${encoded}`;
}

export function isB2Url(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const u = url.trim().toLowerCase();
  const cfg = getB2Config();
  if (cfg.publicBaseUrl && u.startsWith(cfg.publicBaseUrl.toLowerCase() + '/')) return true;
  return u.includes('cdn.pixeljadu.live/') || u.includes('pixeljadu-b2-cdn.') || u.includes('backblazeb2.com/file/');
}

async function authorize(force = false) {
  if (!force && cachedAuth && Date.now() < cachedAuth.exp) return cachedAuth;
  const cfg = getB2Config();
  if (!cfg.configured) throw new Error(`B2 not configured (missing: ${cfg.missing.join(', ')})`);

  const creds = Buffer.from(`${cfg.keyId}:${cfg.appKey}`).toString('base64');
  const res = await fetch('https://api.backblazeb2.com/b2api/v2/b2_authorize_account', {
    headers: { Authorization: `Basic ${creds}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`B2 authorize failed: HTTP ${res.status} (${err.code || 'unknown'})`);
  }
  const data = await res.json();
  const apiUrl = String(data.apiUrl || data.apiInfo?.storageApi?.apiUrl || '').replace(/\/+$/, '');
  const accountId = String(data.accountId || '').trim();
  const authToken = String(data.authorizationToken || '').trim();
  if (!apiUrl || !authToken) throw new Error('B2 authorize response missing apiUrl/token');

  // Resolve bucketId from scoped key response first, then explicit env, then b2_list_buckets
  let bucketId =
    data.allowed?.bucketId ||
    data.apiInfo?.storageApi?.bucketId ||
    cfg.bucketId ||
    '';

  if (!bucketId && accountId) {
    const lbRes = await fetch(`${apiUrl}/b2api/v2/b2_list_buckets`, {
      method: 'POST',
      headers: { Authorization: authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, bucketName: cfg.bucketName }),
      signal: AbortSignal.timeout(15000),
    });
    if (lbRes.ok) {
      const lb = await lbRes.json().catch(() => ({}));
      const match = Array.isArray(lb.buckets)
        ? lb.buckets.find((b) => b.bucketName === cfg.bucketName)
        : null;
      bucketId = match?.bucketId || '';
    }
  }
  if (!bucketId) throw new Error(`Could not resolve B2 bucketId for ${cfg.bucketName}`);

  cachedAuth = { apiUrl, authToken, bucketId, bucketName: cfg.bucketName, exp: Date.now() + 20 * 60 * 60 * 1000 };
  cachedUploadTarget = null;
  return cachedAuth;
}

async function getUploadTarget(force = false) {
  if (!force && cachedUploadTarget && Date.now() < cachedUploadTarget.exp) return cachedUploadTarget;
  let auth = await authorize(false);
  let res = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_upload_url`, {
    method: 'POST',
    headers: { Authorization: auth.authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bucketId: auth.bucketId }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    auth = await authorize(true);
    res = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_upload_url`, {
      method: 'POST',
      headers: { Authorization: auth.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bucketId: auth.bucketId }),
      signal: AbortSignal.timeout(15000),
    });
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`B2 get_upload_url failed: HTTP ${res.status} (${err.code || 'unknown'})`);
  }
  const data = await res.json();
  cachedUploadTarget = {
    uploadUrl: data.uploadUrl,
    authorizationToken: data.authorizationToken,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  };
  return cachedUploadTarget;
}

export async function b2UploadBuffer(buffer, rawKey, contentType = 'image/webp') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Empty buffer for B2 upload');
  if (buffer.length > 25 * 1024 * 1024) throw new Error('B2 upload exceeds 25 MB limit');
  const fileName = safeB2Key(rawKey);
  const sha1 = crypto.createHash('sha1').update(buffer).digest('hex');
  const encodedName = fileName.split('/').map(encodeURIComponent).join('/');

  const attempt = async (forceUploadUrl) => {
    const target = await getUploadTarget(forceUploadUrl);
    return fetch(target.uploadUrl, {
      method: 'POST',
      headers: {
        Authorization: target.authorizationToken,
        'X-Bz-File-Name': encodedName,
        'Content-Type': contentType || 'b2/x-auto',
        'Content-Length': String(buffer.length),
        'X-Bz-Content-Sha1': sha1,
        'X-Bz-Info-src_last_modified_millis': String(Date.now()),
      },
      body: buffer,
      signal: AbortSignal.timeout(30000),
    });
  };

  let res = await attempt(false);
  if (res.status === 401 || res.status === 500 || res.status === 503) {
    // Per B2 spec, obtain a fresh upload URL and retry once on transient/auth failure
    res = await attempt(true);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`B2 upload failed: HTTP ${res.status} (${err.code || 'unknown'})`);
  }
  const data = await res.json();
  return {
    fileId: String(data.fileId || ''),
    fileName: String(data.fileName || fileName),
    url: buildB2PublicUrl(data.fileName || fileName),
    contentLength: Number(data.contentLength || buffer.length),
  };
}

async function lookupFileVersions(fileName) {
  let auth = await authorize(false);
  let res = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
    method: 'POST',
    headers: { Authorization: auth.authToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bucketId: auth.bucketId, prefix: fileName, maxFileCount: 5 }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401) {
    auth = await authorize(true);
    res = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
      method: 'POST',
      headers: { Authorization: auth.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ bucketId: auth.bucketId, prefix: fileName, maxFileCount: 5 }),
      signal: AbortSignal.timeout(15000),
    });
  }
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return (Array.isArray(data.files) ? data.files : []).filter((f) => f.fileName === fileName && f.fileId);
}

export async function b2DeleteFile({ fileId = '', fileName = '' } = {}) {
  if (!isB2Configured()) return { ok: false, skipped: true };
  const targets = [];
  if (fileId && fileName) {
    targets.push({ fileId: String(fileId), fileName: safeB2Key(fileName) });
  } else if (fileName) {
    const cleanName = safeB2Key(fileName);
    const found = await lookupFileVersions(cleanName);
    for (const f of found) targets.push({ fileId: String(f.fileId), fileName: String(f.fileName) });
  }
  if (targets.length === 0) return { ok: true, deleted: 0 };

  let deleted = 0;
  for (const t of targets) {
    let auth = await authorize(false);
    let res = await fetch(`${auth.apiUrl}/b2api/v2/b2_delete_file_version`, {
      method: 'POST',
      headers: { Authorization: auth.authToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: t.fileId, fileName: t.fileName }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401) {
      auth = await authorize(true);
      res = await fetch(`${auth.apiUrl}/b2api/v2/b2_delete_file_version`, {
        method: 'POST',
        headers: { Authorization: auth.authToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: t.fileId, fileName: t.fileName }),
        signal: AbortSignal.timeout(15000),
      });
    }
    if (res.ok) {
      deleted++;
    } else {
      const err = await res.json().catch(() => ({}));
      if (err.code === 'file_not_present') deleted++;
      else console.warn('[b2] delete warning:', t.fileName, res.status, err.code || '');
    }
  }
  return { ok: true, deleted };
}
