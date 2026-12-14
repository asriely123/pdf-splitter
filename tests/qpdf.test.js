const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  resolveQpdfPath,
  resolveSafeFilePath,
  classifyQpdfError,
  getPageCount,
  extractPages
} = require('../lib/qpdf');

// 构造合法的最小多页 PDF（零外部夹具依赖）
function createSamplePdf(filePath, pageCount = 3) {
  const objects = [];
  const kidsRefs = [];
  for (let i = 0; i < pageCount; i += 1) {
    kidsRefs.push(`${3 + i} 0 R`);
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kidsRefs.join(' ')}] /Count ${pageCount} >>\nendobj\n`);
  for (let i = 0; i < pageCount; i += 1) {
    objects.push(`${3 + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n`);
  }

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  fs.writeFileSync(filePath, pdf, 'utf8');
}

test('resolveSafeFilePath 规范化路径并拒绝危险输入', () => {
  assert.equal(resolveSafeFilePath(''), null);
  assert.equal(resolveSafeFilePath('   '), null);
  assert.equal(resolveSafeFilePath('-'), null);
  assert.equal(resolveSafeFilePath('a\0b.pdf'), null);

  const dashPath = resolveSafeFilePath('-leading-dash.pdf');
  assert.ok(dashPath && path.isAbsolute(dashPath) && !dashPath.startsWith('-'));

  const atPath = resolveSafeFilePath('@argfile.pdf');
  assert.ok(atPath && path.isAbsolute(atPath) && !atPath.startsWith('@'));
});

test('classifyQpdfError 精准区分超时、密码、越界、缺文件、权限、占用与损坏', () => {
  assert.equal(classifyQpdfError('timeout', { timedOut: true }).error, 'timeout');
  assert.equal(classifyQpdfError('timeout').error, 'timeout');

  const pw = classifyQpdfError('qpdf: file.pdf: invalid password');
  assert.equal(pw.error, 'need-password');
  assert.equal(pw.needPassword, true);

  assert.equal(
    classifyQpdfError('qpdf: parsing numeric range: number 99 out of range').error,
    'page-out-of-range'
  );
  assert.equal(
    classifyQpdfError('qpdf: open missing.pdf: No such file or directory').error,
    'file-not-found'
  );
  assert.equal(
    classifyQpdfError('qpdf: open out.pdf: Permission denied').error,
    'no-permission'
  );
  assert.equal(
    classifyQpdfError('qpdf: sharing violation on out.pdf').error,
    'file-in-use'
  );
  assert.equal(
    classifyQpdfError("WARNING: bad.pdf: can't find PDF header").error,
    'corrupt-pdf'
  );
  // invalid argument 不应再被误判为文件被占用
  assert.equal(
    classifyQpdfError('qpdf: invalid argument').error,
    'qpdf-failed'
  );
});

test('内置 qpdf 集成：普通/特殊文件名/受限/加密 PDF 读取与解密切分', async () => {
  const qpdfExe = resolveQpdfPath();
  assert.ok(fs.existsSync(qpdfExe), '内置 vendor/qpdf/qpdf.exe 应存在');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-splitter-qpdf-'));
  try {
    const sample = path.join(dir, '中文 样本.pdf');
    createSamplePdf(sample, 3);

    // 1. 普通 PDF 读取与切分
    const plainInfo = await getPageCount(sample);
    assert.deepEqual(plainInfo, { ok: true, pageCount: 3 });

    const plainOut = path.join(dir, 'plain-out.pdf');
    const plainExtract = await extractPages({
      inputPath: sample,
      outputPath: plainOut,
      startPage: 2,
      endPage: 3
    });
    assert.deepEqual(plainExtract, { ok: true });
    assert.deepEqual(await getPageCount(plainOut), { ok: true, pageCount: 2 });

    // 2. 以 - 与 @ 开头的相对路径也能安全处理
    const dashFile = path.join(dir, '-dash.pdf');
    const atFile = path.join(dir, '@at.pdf');
    fs.copyFileSync(sample, dashFile);
    fs.copyFileSync(sample, atFile);
    const prevCwd = process.cwd();
    try {
      process.chdir(dir);
      assert.deepEqual(await getPageCount('-dash.pdf'), { ok: true, pageCount: 3 });
      assert.deepEqual(await getPageCount('@at.pdf'), { ok: true, pageCount: 3 });
    } finally {
      process.chdir(prevCwd);
    }

    // 3. 受限 PDF（禁止复制与打印）：免密码切分且输出文件不再继承加密限制
    const restricted = path.join(dir, 'restricted.pdf');
    const mkRes = spawnSync(qpdfExe, [
      '--encrypt', '', 'ownerOnly', '256', '--extract=n', '--print=none', '--', sample, restricted
    ], { encoding: 'utf8' });
    assert.equal(mkRes.status, 0);

    assert.deepEqual(await getPageCount(restricted), { ok: true, pageCount: 3 });
    const resOut = path.join(dir, 'restricted-out.pdf');
    assert.deepEqual(await extractPages({
      inputPath: restricted,
      outputPath: resOut,
      startPage: 1,
      endPage: 2
    }), { ok: true });
    const resEncCheck = spawnSync(qpdfExe, ['--show-encryption', resOut], { encoding: 'utf8' });
    assert.match(resEncCheck.stdout, /File is not encrypted/i);

    // 4. 带复杂密码（含 -、@、引号、空格）的加密 PDF 通过 stdin 传入密码并解密输出
    const complexPassword = '-p@ss=" 123';
    const encrypted = path.join(dir, 'encrypted.pdf');
    const mkEnc = spawnSync(qpdfExe, [
      '--encrypt', `--user-password=${complexPassword}`, '--owner-password=owner1', '--bits=256',
      '--', sample, encrypted
    ], { encoding: 'utf8' });
    assert.equal(mkEnc.status, 0);

    const noPw = await getPageCount(encrypted);
    assert.equal(noPw.ok, false);
    assert.equal(noPw.needPassword, true);

    const badPw = await getPageCount(encrypted, 'wrong-password');
    assert.equal(badPw.ok, false);
    assert.equal(badPw.needPassword, true);

    assert.deepEqual(await getPageCount(encrypted, complexPassword), { ok: true, pageCount: 3 });

    const encOut = path.join(dir, 'encrypted-out.pdf');
    assert.deepEqual(await extractPages({
      inputPath: encrypted,
      outputPath: encOut,
      startPage: 1,
      endPage: 2,
      password: complexPassword
    }), { ok: true });
    const encCheck = spawnSync(qpdfExe, ['--show-encryption', encOut], { encoding: 'utf8' });
    assert.match(encCheck.stdout, /File is not encrypted/i);
    assert.deepEqual(await getPageCount(encOut), { ok: true, pageCount: 2 });

    // 5. 页码越界、损坏文件与不存在文件
    const outOfRange = await extractPages({
      inputPath: sample,
      outputPath: path.join(dir, 'oor.pdf'),
      startPage: 1,
      endPage: 99
    });
    assert.equal(outOfRange.ok, false);
    assert.equal(outOfRange.error, 'page-out-of-range');

    const corrupt = path.join(dir, 'corrupt.pdf');
    fs.writeFileSync(corrupt, 'not a valid pdf', 'utf8');
    const corruptRes = await getPageCount(corrupt);
    assert.equal(corruptRes.ok, false);
    assert.equal(corruptRes.error, 'corrupt-pdf');

    const missingRes = await getPageCount(path.join(dir, 'missing.pdf'));
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.error, 'file-not-found');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
