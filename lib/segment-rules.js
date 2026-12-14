const MIN_SEGMENTS = 1;
const MAX_SEGMENTS = 10;

// 清理用户输入的自定义文件名（去掉尾部多余空格/句点及重复 .pdf 后缀）
function normalizeCustomFileName(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/[. ]+$/g, '')
    .replace(/(?:\.pdf)+$/i, '')
    .replace(/[. ]+$/g, '')
    .trim();
}

// 校验单段页码范围，供主进程与测试复用
function validatePageRange(startRaw, endRaw, totalPages) {
  const startText = startRaw === null || startRaw === undefined ? '' : String(startRaw).trim();
  const endText = endRaw === null || endRaw === undefined ? '' : String(endRaw).trim();

  if (startText === '' || endText === '') {
    return { valid: false, message: '请填写起始页和结束页' };
  }
  if (!/^\d+$/.test(startText) || !/^\d+$/.test(endText)) {
    return { valid: false, message: '页码需为整数' };
  }

  const start = Number(startText);
  const end = Number(endText);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return { valid: false, message: '页码超出有效范围' };
  }
  if (start < 1) {
    return { valid: false, message: '起始页不能小于 1' };
  }
  if (Number.isInteger(totalPages) && totalPages > 0 && end > totalPages) {
    return { valid: false, message: `结束页不能超过 ${totalPages}` };
  }
  if (start > end) {
    return { valid: false, message: '起始页不能大于结束页' };
  }

  return { valid: true, start, end, message: '' };
}

// 校验整组分段配置（数量限制 + 每段页码范围）
function validateSegments(segments, totalPages) {
  if (!Array.isArray(segments) || segments.length < MIN_SEGMENTS) {
    return { valid: false, index: -1, message: '请至少设置 1 个分段' };
  }
  if (segments.length > MAX_SEGMENTS) {
    return { valid: false, index: -1, message: `最多支持 ${MAX_SEGMENTS} 个分段` };
  }

  const normalized = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i] || {};
    const check = validatePageRange(seg.start, seg.end, totalPages);
    if (!check.valid) {
      return {
        valid: false,
        index: i,
        message: `第 ${i + 1} 段：${check.message}`
      };
    }
    normalized.push({
      start: check.start,
      end: check.end,
      name: normalizeCustomFileName(seg.name)
    });
  }

  return { valid: true, index: -1, message: '', segments: normalized };
}

module.exports = {
  MIN_SEGMENTS,
  MAX_SEGMENTS,
  normalizeCustomFileName,
  validatePageRange,
  validateSegments
};
