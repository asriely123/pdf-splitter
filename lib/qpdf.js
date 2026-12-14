const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { normalizeCustomFileName } = require('./segment-rules');

// qpdf 封装：不依赖 Electron，可在 Node 下直接测试

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i;

function resolveQpdfPath(options = {}) {
  const { isPackaged = false, resourcesPath = '' } = options;
  const base = isPackaged ? resourcesPath : path.join(__dirname, '..');
  return path.join(base, 'vendor', 'qpdf', 'qpdf.exe');
}

// 统一转为绝对路径，避免相对路径以 - 或 @ 开头被 qpdf 误解析为选项或参数文件
function resolveSafeFilePath(filePath) {
  if (typeof filePath !== 'string') return null;
  const trimmed = filePath.trim();
  if (!trimmed || trimmed === '-' || trimmed.includes('\0')) return null;

  const resolved = path.resolve(trimmed);
  if (!resolved || resolved.startsWith('-') || resolved.startsWith('@')) {
    return null;
  }
  return resolved;
}

function buildPasswordInvocation(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return { args: [], stdinText: null };
  }
  // --password-file=- 仅读取首行；常规单行密码走 stdin，避免暴露在进程命令行参数中
  if (!/[\r\n]/.test(password)) {
    return { args: ['--password-file=-'], stdinText: password };
  }
  return { args: [`--password=${password}`], stdinText: null };
}

function runQpdf(args, qpdfOptions = {}, runOptions = 60000) {
  const normalizedOptions = typeof runOptions === 'number'
    ? { timeoutMs: runOptions, stdinText: null }
    : {
        timeoutMs: typeof runOptions.timeoutMs === 'number' ? runOptions.timeoutMs : 60000,
        stdinText: typeof runOptions.stdinText === 'string' ? runOptions.stdinText : null
      };

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(resolveQpdfPath(qpdfOptions), args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String((err && err.message) || err), timedOut: false });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(payload);
    };

    const timer = setTimeout(() => {
      child.kill();
      finish({ code: -1, stdout, stderr: 'timeout', timedOut: true });
    }, normalizedOptions.timeoutMs);

    if (child.stdin) {
      child.stdin.on('error', () => {
        // 子进程提前退出时忽略 EPIPE，保留真实的 exit/stderr 结果
      });
      if (normalizedOptions.stdinText !== null) {
        child.stdin.end(normalizedOptions.stdinText, 'utf8');
      } else {
        child.stdin.end();
      }
    }

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      finish({ code: -1, stdout, stderr: String((err && err.message) || err), timedOut: false });
    });
    child.on('close', (code) => {
      finish({ code, stdout, stderr, timedOut: false });
    });
  });
}

function classifyQpdfError(stderr, meta = {}) {
  const raw = String(stderr || '');
  const text = raw.toLowerCase();

  if (meta.timedOut || text.trim() === 'timeout') {
    return { ok: false, error: 'timeout', detail: raw };
  }
  if (text.includes('password') || text.includes('encrypted')) {
    return { ok: false, needPassword: true, error: 'need-password', detail: raw };
  }
  if (text.includes('out of range') || text.includes('numeric range')) {
    return { ok: false, error: 'page-out-of-range', detail: raw };
  }
  if (
    text.includes('no such file') ||
    text.includes('cannot find the file') ||
    text.includes('cannot find the path')
  ) {
    return { ok: false, error: 'file-not-found', detail: raw };
  }
  if (text.includes('permission denied') || text.includes('access is denied')) {
    return { ok: false, error: 'no-permission', detail: raw };
  }
  if (
    text.includes('being used') ||
    text.includes('sharing violation') ||
    text.includes('resource busy')
  ) {
    return { ok: false, error: 'file-in-use', detail: raw };
  }
  if (
    text.includes('not a pdf') ||
    text.includes('damaged') ||
    text.includes('corrupt') ||
    text.includes('pdf header') ||
    text.includes('trailer dictionary') ||
    text.includes('startxref')
  ) {
    return { ok: false, error: 'corrupt-pdf', detail: raw };
  }
  return { ok: false, error: 'qpdf-failed', detail: raw };
}

function isQpdfSuccessCode(code) {
  // qpdf 退出码：0 表示成功无警告，3 表示成功但有警告
  return code === 0 || code === 3;
}

async function getPageCount(filePath, password, qpdfOptions = {}) {
  const safePath = resolveSafeFilePath(filePath);
  if (!safePath) {
    return { ok: false, error: 'invalid-path', detail: '' };
  }

  const pw = buildPasswordInvocation(password);
  const args = [...pw.args, '--show-npages', safePath];

  const result = await runQpdf(args, qpdfOptions, { stdinText: pw.stdinText });
  if (isQpdfSuccessCode(result.code)) {
    const pageCount = Number.parseInt(result.stdout.trim(), 10);
    if (Number.isInteger(pageCount) && pageCount > 0) {
      return { ok: true, pageCount };
    }
    return { ok: false, error: 'parse-error', detail: result.stdout };
  }
  return classifyQpdfError(result.stderr, result);
}

async function extractPages({ inputPath, outputPath, startPage, endPage, password, qpdfOptions = {} }) {
  const safeInput = resolveSafeFilePath(inputPath);
  const safeOutput = resolveSafeFilePath(outputPath);
  if (!safeInput || !safeOutput) {
    return { ok: false, error: 'invalid-path', detail: '' };
  }

  const start = Number(startPage);
  const end = Number(endPage);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    return { ok: false, error: 'page-out-of-range', detail: `${startPage}-${endPage}` };
  }

  const pw = buildPasswordInvocation(password);
  const args = [
    ...pw.args,
    '--decrypt',
    safeInput,
    '--pages',
    '.',
    `${start}-${end}`,
    '--',
    safeOutput
  ];

  const result = await runQpdf(args, qpdfOptions, { stdinText: pw.stdinText });
  if (isQpdfSuccessCode(result.code) && fs.existsSync(safeOutput)) {
    return { ok: true };
  }
  return classifyQpdfError(result.stderr, result);
}

function sanitizeFileName(name, maxLength) {
  let cleaned = String(name || '')
    .replace(/[\x00-\x1f\\/:*?"<>|]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();

  if (typeof maxLength === 'number' && maxLength > 0 && cleaned.length > maxLength) {
    cleaned = cleaned
      .slice(0, maxLength)
      .replace(/[. ]+$/g, '')
      .trim();
  }

  if (WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    cleaned = cleaned.replace(WINDOWS_RESERVED_NAME_RE, '$&_');
    if (typeof maxLength === 'number' && maxLength > 0 && cleaned.length > maxLength) {
      cleaned = cleaned
        .slice(0, maxLength)
        .replace(/[. ]+$/g, '')
        .trim();
    }
  }

  return cleaned;
}

function buildOutputBaseName(customName, defaultName, maxLength = 100) {
  const fallback = sanitizeFileName(defaultName, maxLength) || '未命名';
  if (typeof customName !== 'string') return fallback;

  const withoutExtension = normalizeCustomFileName(customName);
  const safeName = sanitizeFileName(withoutExtension, maxLength);
  return safeName || fallback;
}

function uniqueOutputPath(dir, base, ext) {
  let candidate = path.join(dir, base + ext);
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}_${n}${ext}`);
    n += 1;
  }
  return candidate;
}

module.exports = {
  getPageCount,
  extractPages,
  runQpdf,
  resolveQpdfPath,
  resolveSafeFilePath,
  classifyQpdfError,
  sanitizeFileName,
  buildOutputBaseName,
  uniqueOutputPath
};
