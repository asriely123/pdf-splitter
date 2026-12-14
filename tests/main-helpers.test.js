const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  createOpenPathGuard,
  friendlyQpdfError
} = require('../lib/main-helpers');

test('createOpenPathGuard 初始拒绝所有路径，记录后仅放行对应目录与文件', () => {
  const guard = createOpenPathGuard();
  const outDir = path.resolve('C:\\temp\\split-out');
  const file1 = path.join(outDir, 'part1.pdf');
  const file2 = path.join(outDir, 'part2.pdf');

  assert.equal(guard.isAllowedFolder(outDir), false);
  assert.equal(guard.isAllowedFile(file1), false);

  guard.recordSplitResult(outDir, [file1, file2]);

  // 正常路径与末尾分隔符/Windows 大小写归一化应放行
  assert.equal(guard.isAllowedFolder(outDir), true);
  assert.equal(guard.isAllowedFolder(`${outDir}\\`), true);
  assert.equal(guard.isAllowedFile(file1), true);
  assert.equal(guard.isAllowedFile(file2), true);
  if (process.platform === 'win32') {
    assert.equal(guard.isAllowedFolder(outDir.toUpperCase()), true);
    assert.equal(guard.isAllowedFile(file1.toLowerCase()), true);
  }

  // 非白名单路径（外部 exe、上级目录、路径穿越、空字节）一律拒绝
  assert.equal(guard.isAllowedFolder(path.dirname(outDir)), false);
  assert.equal(guard.isAllowedFile('C:\\Windows\\System32\\calc.exe'), false);
  assert.equal(guard.isAllowedFile(path.join(outDir, '..', 'other.pdf')), false);
  assert.equal(guard.isAllowedFile(`${file1}\0.exe`), false);
  assert.equal(guard.isAllowedFolder(''), false);

  // 新一次记录会替换旧白名单
  const newDir = path.resolve('C:\\temp\\split-out-2');
  const file3 = path.join(newDir, 'part3.pdf');
  guard.recordSplitResult(newDir, [file3]);
  assert.equal(guard.isAllowedFolder(outDir), false);
  assert.equal(guard.isAllowedFile(file1), false);
  assert.equal(guard.isAllowedFolder(newDir), true);
  assert.equal(guard.isAllowedFile(file3), true);
});

test('friendlyQpdfError 为全部错误码返回中文友好提示', () => {
  const codes = [
    'timeout',
    'need-password',
    'page-out-of-range',
    'file-not-found',
    'no-permission',
    'file-in-use',
    'corrupt-pdf',
    'parse-error',
    'invalid-path',
    'unknown-code'
  ];

  for (const error of codes) {
    const msg = friendlyQpdfError({ error });
    assert.equal(typeof msg, 'string');
    assert.ok(msg.length >= 6);
  }

  assert.match(friendlyQpdfError({ error: 'timeout' }), /超时/);
  assert.match(friendlyQpdfError({ error: 'page-out-of-range' }), /总页数/);
  assert.match(friendlyQpdfError({ error: 'file-not-found' }), /找不到/);
});
