const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  sanitizeFileName,
  buildOutputBaseName,
  uniqueOutputPath
} = require('../lib/qpdf');

test('自定义名称留空时使用默认文件名', () => {
  const fallback = '原文件_第1段_第1-10页';
  assert.equal(buildOutputBaseName('', fallback), fallback);
  assert.equal(buildOutputBaseName('   ', fallback), fallback);
  assert.equal(buildOutputBaseName('.pdf', fallback), fallback);
  assert.equal(buildOutputBaseName('.. .pdf ', fallback), fallback);
});

test('自定义名称可带或不带 pdf 扩展名，并清理多余句点空格', () => {
  assert.equal(buildOutputBaseName('第一章', '默认名'), '第一章');
  assert.equal(buildOutputBaseName('第一章.pdf', '默认名'), '第一章');
  assert.equal(buildOutputBaseName('第一章.PDF  ', '默认名'), '第一章');
  assert.equal(buildOutputBaseName('第一章.pdf.', '默认名'), '第一章');
  assert.equal(buildOutputBaseName('第一章..pdf', '默认名'), '第一章');
  assert.equal(buildOutputBaseName('第一章 .pdf', '默认名'), '第一章');
  assert.equal(buildOutputBaseName('第一章.pdf.pdf', '默认名'), '第一章');
});

test('Windows 非法字符、尾部句点和保留名会被安全处理', () => {
  assert.equal(sanitizeFileName('章节一：说明?/草稿.'), '章节一：说明__草稿');
  assert.equal(buildOutputBaseName('CON', '默认名'), 'CON_');
  assert.equal(buildOutputBaseName('LPT1.pdf', '默认名'), 'LPT1_');
  assert.equal(buildOutputBaseName('CON.v1', '默认名'), 'CON_.v1');
  assert.equal(buildOutputBaseName('aux.draft.pdf', '默认名'), 'aux_.draft');
});

test('自定义名称受最大长度限制且截断后不残留尾部句点或空格', () => {
  assert.equal(buildOutputBaseName('一'.repeat(120), '默认名').length, 100);

  const trailingDots = `${'a'.repeat(98)}...尾`;
  const dotResult = buildOutputBaseName(trailingDots, '默认名', 100);
  assert.equal(dotResult, 'a'.repeat(98));
  assert.ok(!/[. ]$/.test(dotResult));

  const trailingSpaces = `${'b'.repeat(97)}    尾`;
  const spaceResult = buildOutputBaseName(trailingSpaces, '默认名', 100);
  assert.equal(spaceResult, 'b'.repeat(97));
  assert.ok(!/[. ]$/.test(spaceResult));

  const reservedLong = `CON.${'x'.repeat(110)}`;
  const reservedResult = buildOutputBaseName(reservedLong, '默认名', 100);
  assert.equal(reservedResult.length, 100);
  assert.ok(reservedResult.startsWith('CON_.'));
});

test('相同名称继续由 uniqueOutputPath 追加序号', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-splitter-naming-'));

  try {
    fs.writeFileSync(path.join(dir, '第一章.pdf'), 'occupied');
    fs.writeFileSync(path.join(dir, '第一章_2.pdf'), 'occupied');
    assert.equal(uniqueOutputPath(dir, '第一章', '.pdf'), path.join(dir, '第一章_3.pdf'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
