const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_SEGMENTS,
  normalizeCustomFileName,
  validatePageRange,
  validateSegments
} = require('../lib/segment-rules');

test('normalizeCustomFileName 统一清理前后空白与重复 .pdf 后缀', () => {
  assert.equal(normalizeCustomFileName('  第一章.pdf  '), '第一章');
  assert.equal(normalizeCustomFileName('第一章..PDF.pdf.'), '第一章');
  assert.equal(normalizeCustomFileName('   '), '');
  assert.equal(normalizeCustomFileName(null), '');
});

test('validatePageRange 覆盖合法与非法边界', () => {
  assert.deepEqual(validatePageRange(1, 10, 10), { valid: true, start: 1, end: 10, message: '' });
  assert.deepEqual(validatePageRange(' 3 ', ' 3 ', 10), { valid: true, start: 3, end: 3, message: '' });

  assert.equal(validatePageRange('', 5, 10).valid, false);
  assert.equal(validatePageRange(1, '', 10).valid, false);
  assert.equal(validatePageRange('1.5', 5, 10).valid, false);
  assert.equal(validatePageRange('-1', 5, 10).valid, false);
  assert.equal(validatePageRange('abc', 5, 10).valid, false);
  assert.equal(validatePageRange(0, 5, 10).message, '起始页不能小于 1');
  assert.equal(validatePageRange(1, 11, 10).message, '结束页不能超过 10');
  assert.equal(validatePageRange(8, 3, 10).message, '起始页不能大于结束页');
});

test('validateSegments 校验分段数量并返回标准化结果', () => {
  assert.equal(validateSegments([], 10).valid, false);
  const tooMany = Array.from({ length: MAX_SEGMENTS + 1 }, () => ({ start: 1, end: 2 }));
  assert.equal(validateSegments(tooMany, 10).valid, false);

  const badSecond = validateSegments([
    { start: 1, end: 5, name: '第一部分.pdf' },
    { start: 6, end: 20, name: '' }
  ], 10);
  assert.equal(badSecond.valid, false);
  assert.equal(badSecond.index, 1);
  assert.match(badSecond.message, /第 2 段/);

  const ok = validateSegments([
    { start: '1', end: '5', name: ' 第一部分.pdf ' },
    { start: 3, end: 10, name: '' }
  ], 10);
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.segments, [
    { start: 1, end: 5, name: '第一部分' },
    { start: 3, end: 10, name: '' }
  ]);
});
