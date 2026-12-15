'use strict';

// In-console auto update (v1.6.25: + update reminder - the dashboard
// auto-checks on open and every 30 min, badge + banner, never auto-installs). Update files live in a public GitHub repo;
// the console fetches a manifest.json from raw.githubusercontent.com, downloads
// the listed files, verifies every SHA256, backs up overwritten files under
// <dataDir>/update-backup/<timestamp>/, then writes and restarts.
//
// Safety policy:
// - Only https://raw.githubusercontent.com/ sources (same style as shop.js).
// - Path whitelist: no .., no absolute/drive paths, no dotfiles; *.pem,
//   license.js, license-url.txt, data files and executable types (.exe/.cmd/
//   .bat/.ps1/...) are refused. Since v1.6.16 extension/ files are allowed so
//   extension files sync with console updates; Chrome still requires a manual
//   reload per window before the new extension code runs.
// - Nothing is written until every file downloaded and hash-verified; any
//   failure during write rolls back from the backup.

// Fill this in once the public update repo exists, e.g.
// 'https://raw.githubusercontent.com/<user>/<repo>/main/manifest.json'.
// Users can override it in the console; their value is saved in the data dir.
const DEFAULT_MANIFEST_URL = 'https://raw.githubusercontent.com/polaniasatvir168-hub/fb-control-updates/main/manifest.json';

const ALLOWED_EXTENSIONS = new Set(['.js', '.css', '.html', '.json', '.md', '.txt', '.png', '.jpg', '.jpeg', '.svg', '.webp']);
const DENIED_BASENAMES = new Set(['license.js', 'license-url.txt', 'state.json']);

function compareVersions(a, b) {
  const pa = String(a).split('.').map(n => Number.parseInt(n, 10) || 0);
  const pb = String(b).split('.').map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function isVersion(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
}

// Same validation style as shop.js online sources.
function validateSourceUrl(url) {
  if (typeof url !== 'string' ||
      !/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[\w.-]+\/(?:[\w.-]+\/)*manifest\.json$/.test(url) ||
      url.includes('/../')) {
    throw new Error('更新源必须是 GitHub 公开仓库的 manifest.json 原始链接（raw.githubusercontent.com）。');
  }
  return url;
}

function validateFileUrl(url) {
  if (typeof url !== 'string' ||
      !/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[\w.-]+\/(?:[\w./-]+)$/.test(url) ||
      url.includes('/../') || url.includes('..')) {
    throw new Error('更新文件链接不合法，只允许 raw.githubusercontent.com。');
  }
  return url;
}

// Returns the normalized relative path or throws.
function validatePath(p) {
  const path = require('node:path');
  if (typeof p !== 'string' || !p || p.length > 300) throw new Error('更新文件路径不合法。');
  if (p.includes('\\') || p.startsWith('/') || /^[a-zA-Z]:/.test(p)) throw new Error(`拒绝不安全的更新路径：${p}`);
  const segments = p.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.') || !/^[\w.-]+$/.test(seg)) {
      throw new Error(`拒绝不安全的更新路径：${p}`);
    }
  }
  const base = segments[segments.length - 1].toLowerCase();
  if (base.endsWith('.pem') || DENIED_BASENAMES.has(base)) {
    throw new Error(`拒绝更新受保护文件：${p}`);
  }
  if (!ALLOWED_EXTENSIONS.has(path.posix.extname(base))) {
    throw new Error(`拒绝更新此类文件：${p}`);
  }
  return segments.join('/');
}

function parseManifest(text, manifestUrl) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('更新清单不是有效的 JSON。'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('更新清单格式错误。');
  if (!isVersion(data.version)) throw new Error('更新清单版本号格式错误。');
  if (!Array.isArray(data.files) || !data.files.length || data.files.length > 200) {
    throw new Error('更新清单文件列表为空或过大。');
  }
  const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
  const seen = new Set();
  const files = data.files.map(entry => {
    if (!entry || typeof entry !== 'object') throw new Error('更新清单文件条目格式错误。');
    const rel = validatePath(entry.path);
    if (seen.has(rel)) throw new Error(`更新清单有重复文件：${rel}`);
    seen.add(rel);
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.sha256)) {
      throw new Error(`更新清单缺少有效的 sha256：${rel}`);
    }
    const url = entry.url ? validateFileUrl(entry.url) : validateFileUrl(baseDir + rel);
    return { path: rel, sha256: entry.sha256.toLowerCase(), url };
  });
  return {
    version: data.version,
    notes: typeof data.notes === 'string' ? data.notes.slice(0, 2000) : '',
    files,
    extensionFileCount: files.filter(f => f.path.toLowerCase().startsWith('extension/')).length
  };
}

function createUpdater({ appDir, dataDir, currentVersion, fetchImpl, getSource, setSource, restart }) {
  const fs = require('node:fs');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const doFetch = fetchImpl || ((url, opts) => fetch(url, opts));
  let busy = false;
  let lastCheck = null;

  function sourceUrl() {
    return (getSource && getSource()) || DEFAULT_MANIFEST_URL || '';
  }

  function view() {
    // Flatten lastCheck so /api/status also carries updateAvailable/version/
    // notes; the dashboard reminder (badge + banner) renders from either.
    return {
      currentVersion,
      source: sourceUrl(),
      configured: Boolean(sourceUrl()),
      busy,
      lastCheck,
      ...(lastCheck || {})
    };
  }

  function saveSource(url) {
    const clean = typeof url === 'string' ? url.trim() : '';
    if (clean) validateSourceUrl(clean);
    if (setSource) setSource(clean);
    lastCheck = null;
    return view();
  }

  async function fetchText(url) {
    const res = await doFetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）：${url}`);
    return res.text();
  }

  async function fetchManifest() {
    const url = sourceUrl();
    if (!url) throw new Error('还没有设置更新源地址，请先填入 manifest.json 的 raw 链接并保存。');
    validateSourceUrl(url);
    return parseManifest(await fetchText(url), url);
  }

  async function check() {
    const manifest = await fetchManifest();
    const newer = compareVersions(manifest.version, currentVersion) > 0;
    lastCheck = {
      version: manifest.version,
      notes: manifest.notes,
      fileCount: manifest.files.length,
      extensionFileCount: manifest.extensionFileCount,
      updateAvailable: newer,
      checkedAt: Date.now()
    };
    return { ...view(), ...lastCheck };
  }

  async function apply() {
    if (busy) throw new Error('更新正在进行，请稍候。');
    busy = true;
    try {
      const manifest = await fetchManifest();
      if (compareVersions(manifest.version, currentVersion) <= 0) {
        return { ...view(), updated: false, message: '已是最新版本。' };
      }
      // Download and verify everything before touching disk.
      const downloads = [];
      for (const file of manifest.files) {
        const res = await doFetch(file.url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
        if (!res.ok) throw new Error(`下载失败（HTTP ${res.status}）：${file.path}`);
        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length > 32 * 1024 * 1024) throw new Error(`更新文件过大：${file.path}`);
        const digest = crypto.createHash('sha256').update(buffer).digest('hex');
        if (digest !== file.sha256) throw new Error(`文件校验失败，已取消更新：${file.path}`);
        downloads.push({ ...file, buffer });
      }
      // Back up, then write; roll back on any failure.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupDir = path.join(dataDir, 'update-backup', stamp);
      const written = [];
      try {
        for (const file of downloads) {
          const target = path.join(appDir, ...file.path.split('/'));
          if (!target.startsWith(path.resolve(appDir) + path.sep)) {
            throw new Error(`拒绝不安全的更新路径：${file.path}`);
          }
          if (fs.existsSync(target)) {
            const backup = path.join(backupDir, ...file.path.split('/'));
            fs.mkdirSync(path.dirname(backup), { recursive: true });
            fs.copyFileSync(target, backup);
          }
          written.push({ ...file, target, existed: fs.existsSync(target) });
        }
        for (const file of written) {
          fs.mkdirSync(path.dirname(file.target), { recursive: true });
          const tmp = `${file.target}.update-tmp`;
          fs.writeFileSync(tmp, file.buffer);
          fs.renameSync(tmp, file.target);
        }
      } catch (error) {
        for (const file of written) {
          try {
            const backup = path.join(backupDir, ...file.path.split('/'));
            if (file.existed && fs.existsSync(backup)) fs.copyFileSync(backup, file.target);
            else if (!file.existed && fs.existsSync(file.target)) fs.unlinkSync(file.target);
          } catch { /* best effort rollback */ }
        }
        throw new Error(`更新写入失败，已回滚：${error.message}`);
      }
      lastCheck = null;
      const result = {
        ...view(), updated: true, version: manifest.version,
        fileCount: downloads.length, extensionFileCount: manifest.extensionFileCount, backupDir,
        message: `已更新到 ${manifest.version}，中控将自动重启。` +
          (manifest.extensionFileCount
            ? '扩展文件已同步到 extension 文件夹，请在每个窗口 chrome://extensions 点重载。'
            : '')
      };
      if (restart) setTimeout(() => restart(), 600);
      return result;
    } finally {
      busy = false;
    }
  }

  return { view, saveSource, check, apply };
}

module.exports = {
  DEFAULT_MANIFEST_URL,
  compareVersions,
  isVersion,
  validateSourceUrl,
  validateFileUrl,
  validatePath,
  parseManifest,
  createUpdater
};
