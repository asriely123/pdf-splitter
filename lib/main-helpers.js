const path = require('path');

function normalizePathForCompare(targetPath) {
  if (typeof targetPath !== 'string') return null;
  const trimmed = targetPath.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  const resolved = path.resolve(trimmed);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// 限制主进程仅打开最近一次切分产生的目录或文件，防止渲染层任意路径打开
function createOpenPathGuard() {
  let allowedDir = null;
  let allowedFiles = new Set();

  return {
    recordSplitResult(outputDir, filePaths = []) {
      allowedDir = normalizePathForCompare(outputDir);
      allowedFiles = new Set();
      for (const filePath of filePaths) {
        const normalized = normalizePathForCompare(filePath);
        if (normalized) allowedFiles.add(normalized);
      }
    },

    reset() {
      allowedDir = null;
      allowedFiles = new Set();
    },

    isAllowedFolder(dir) {
      if (!allowedDir) return false;
      const normalized = normalizePathForCompare(dir);
      return Boolean(normalized && normalized === allowedDir);
    },

    isAllowedFile(filePath) {
      if (allowedFiles.size === 0) return false;
      const normalized = normalizePathForCompare(filePath);
      return Boolean(normalized && allowedFiles.has(normalized));
    }
  };
}

function friendlyQpdfError(result) {
  switch (result && result.error) {
    case 'timeout':
      return '处理超时，请确认文件是否过大后重试';
    case 'need-password':
      return '这个 PDF 需要密码才能打开';
    case 'page-out-of-range':
      return '页码超出 PDF 总页数范围，请检查后重试';
    case 'file-not-found':
      return '找不到这个 PDF 文件，可能已被移动或删除';
    case 'no-permission':
      return '没有读写权限，请换个文件夹试试';
    case 'file-in-use':
      return '文件正被其他程序占用，请关闭相关程序后重试';
    case 'corrupt-pdf':
      return '文件已损坏或不是有效的 PDF';
    case 'parse-error':
      return '文件内容异常，无法读取页数';
    case 'invalid-path':
      return '文件路径无效，请重新选择 PDF';
    default:
      return '无法处理这个 PDF，请确认文件没有损坏';
  }
}

module.exports = {
  normalizePathForCompare,
  createOpenPathGuard,
  friendlyQpdfError
};
