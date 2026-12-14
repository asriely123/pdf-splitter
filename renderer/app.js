const MAX_SEGMENTS = 10;
const MIN_SEGMENTS = 1;

let nextSegmentId = 1;

const state = {
  filePath: null,
  fileName: null,
  totalPages: 0,
  password: null,
  customOutputDir: null,
  lastOutputDir: null,
  segments: [],
  splitting: false,
  inspectRequestId: 0,
  pendingImport: null,
  passwordSubmitting: false,
  splitSegmentIds: []
};

// segment.id -> 卡片节点引用，避免依赖 DOM 顺序或动画过渡中的残留节点
const cardMap = new Map();

const els = {
  dropzone: document.getElementById('dropzone'),
  windowDropOverlay: document.getElementById('window-drop-overlay'),
  windowDropTitle: document.getElementById('window-drop-title'),
  fileInfo: document.getElementById('file-info'),
  fileName: document.getElementById('file-name'),
  filePages: document.getElementById('file-pages'),
  btnChangeFile: document.getElementById('btn-change-file'),
  segmentList: document.getElementById('segment-list'),
  segmentCount: document.getElementById('segment-count'),
  emptyTip: document.getElementById('empty-tip'),
  btnAddSegment: document.getElementById('btn-add-segment'),
  outputDir: document.getElementById('output-dir'),
  btnResetOutput: document.getElementById('btn-reset-output'),
  btnChooseOutput: document.getElementById('btn-choose-output'),
  actionSummary: document.getElementById('action-summary'),
  btnSplit: document.getElementById('btn-split'),
  progressWrap: document.getElementById('progress-wrap'),
  progressBar: document.getElementById('progress-bar'),
  progressText: document.getElementById('progress-text'),
  resultCard: document.getElementById('result-card'),
  resultCount: document.getElementById('result-count'),
  resultList: document.getElementById('result-list'),
  btnOpenFolder: document.getElementById('btn-open-folder'),
  btnMinimize: document.getElementById('btn-minimize'),
  btnMaximize: document.getElementById('btn-maximize'),
  btnClose: document.getElementById('btn-close'),
  toast: document.getElementById('toast'),
  passwordOverlay: document.getElementById('password-overlay'),
  passwordInput: document.getElementById('password-input'),
  passwordError: document.getElementById('password-error'),
  btnTogglePassword: document.getElementById('btn-toggle-password'),
  btnPasswordCancel: document.getElementById('btn-password-cancel'),
  btnPasswordOk: document.getElementById('btn-password-ok')
};

let toastTimer = null;
let windowDragDepth = 0;

// ---------- 纯规则辅助（与 lib/segment-rules.js 保持一致） ----------

function normalizeCustomFileName(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/[. ]+$/g, '')
    .replace(/(?:\.pdf)+$/i, '')
    .replace(/[. ]+$/g, '')
    .trim();
}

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

function toast(message, isError = false) {
  els.toast.textContent = message;
  els.toast.classList.toggle('error', isError);
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2500);
}

function hideToast() {
  clearTimeout(toastTimer);
  els.toast.classList.add('hidden');
}

function updateOutputDirUi() {
  if (state.customOutputDir) {
    els.outputDir.textContent = state.customOutputDir;
    els.btnResetOutput.classList.remove('hidden');
  } else if (state.lastOutputDir) {
    els.outputDir.textContent = `默认：${state.lastOutputDir}`;
    els.btnResetOutput.classList.add('hidden');
  } else {
    els.outputDir.textContent = '默认：与原 PDF 同目录';
    els.btnResetOutput.classList.add('hidden');
  }
  updateActionSummary();
}

function updateActionSummary() {
  if (!state.filePath) {
    els.actionSummary.textContent = '请先导入一本 PDF';
    els.actionSummary.title = '';
    return;
  }
  const count = state.segments.length;
  const targetDesc = state.customOutputDir
    ? `输出到：${state.customOutputDir}`
    : '输出到默认文件夹（与原 PDF 同目录）';
  els.actionSummary.textContent = `已设置 ${count} 段 · ${targetDesc}`;
  els.actionSummary.title = targetDesc;
}

function showActionProgress(show) {
  els.actionSummary.classList.toggle('hidden', show);
  els.progressWrap.classList.toggle('hidden', !show);
}

// ---------- 导入与读取 ----------

function beginImportFile(filePath, fileName) {
  if (state.splitting || !filePath) return;

  const requestId = ++state.inspectRequestId;
  state.pendingImport = { requestId, filePath, fileName };

  // 尚未导入文件时展示读取中状态；已有文件时保持原工作区完整，待新文件校验通过后再替换
  if (!state.filePath) {
    els.fileName.textContent = fileName;
    els.filePages.textContent = '正在读取页数…';
    els.fileInfo.classList.remove('hidden');
    els.emptyTip.classList.add('hidden');
  } else {
    toast(`正在读取「${fileName}」…`);
  }

  inspectPendingFile(requestId);
}

async function inspectPendingFile(requestId, password) {
  const pending = state.pendingImport;
  if (!pending || pending.requestId !== requestId) return;

  const result = await window.pdfTool.inspect({
    filePath: pending.filePath,
    password: password || undefined
  });

  // 忽略过期异步响应，防止快慢文件乱序覆盖
  if (requestId !== state.inspectRequestId) return;

  if (result.ok) {
    commitImportedFile({
      filePath: pending.filePath,
      fileName: result.fileName || pending.fileName,
      pageCount: result.pageCount,
      password: password || null
    });
    return;
  }

  if (result.needPassword) {
    openPasswordModal();
    return;
  }

  state.pendingImport = null;
  toast(result.error || '无法读取这个 PDF，请确认文件没有损坏', true);
  if (!state.filePath) {
    resetFileState();
  }
}

function commitImportedFile({ filePath, fileName, pageCount, password }) {
  state.pendingImport = null;
  state.filePath = filePath;
  state.fileName = fileName;
  state.totalPages = pageCount;
  state.password = password;
  state.customOutputDir = null;
  state.lastOutputDir = null;
  state.splitting = false;
  state.splitSegmentIds = [];
  state.segments = [{ id: nextSegmentId++, start: '1', end: String(pageCount), name: '' }];

  els.fileName.textContent = fileName;
  els.filePages.textContent = `共 ${pageCount} 页`;
  els.dropzone.classList.add('hidden');
  els.fileInfo.classList.remove('hidden');
  els.emptyTip.classList.add('hidden');
  els.btnAddSegment.classList.remove('hidden');
  els.resultCard.classList.add('hidden');
  showActionProgress(false);
  els.btnSplit.disabled = false;
  els.btnSplit.textContent = '开始切分';
  updateOutputDirUi();
  renderSegments();
  toast('导入成功');
}

function resetFileState() {
  state.pendingImport = null;
  state.filePath = null;
  state.fileName = null;
  state.totalPages = 0;
  state.password = null;
  state.customOutputDir = null;
  state.lastOutputDir = null;
  state.segments = [];
  state.splitSegmentIds = [];

  els.dropzone.classList.remove('hidden');
  els.fileInfo.classList.add('hidden');
  els.emptyTip.classList.remove('hidden');
  els.btnAddSegment.classList.add('hidden');
  els.btnSplit.disabled = true;
  els.btnSplit.textContent = '开始切分';
  els.resultCard.classList.add('hidden');
  showActionProgress(false);
  updateOutputDirUi();
  renderSegments();
}

// ---------- 密码弹窗 ----------

function isPasswordModalOpen() {
  return !els.passwordOverlay.classList.contains('hidden');
}

function setPasswordSubmitting(submitting) {
  state.passwordSubmitting = submitting;
  els.btnPasswordOk.disabled = submitting;
  els.btnPasswordCancel.disabled = submitting;
  els.passwordInput.disabled = submitting;
  els.btnTogglePassword.disabled = submitting;
  els.btnPasswordOk.textContent = submitting ? '验证中…' : '确定';
}

function openPasswordModal() {
  hideToast();
  setPasswordSubmitting(false);
  els.passwordInput.value = '';
  els.passwordInput.type = 'password';
  els.passwordError.classList.add('hidden');
  els.passwordInput.classList.remove('invalid');
  els.btnTogglePassword.setAttribute('aria-pressed', 'false');
  els.btnTogglePassword.setAttribute('aria-label', '显示密码');
  els.btnTogglePassword.title = '显示密码';
  els.btnTogglePassword.querySelector('.eye-show').classList.remove('hidden');
  els.btnTogglePassword.querySelector('.eye-hide').classList.add('hidden');
  els.passwordOverlay.classList.remove('hidden');
  setTimeout(() => els.passwordInput.focus(), 60);
}

function closePasswordModal() {
  setPasswordSubmitting(false);
  els.passwordOverlay.classList.add('hidden');
}

function cancelPasswordModal() {
  if (state.passwordSubmitting) return;
  // 使挂起的密码导入失效，若此前已有导入文件则完整保留
  state.inspectRequestId += 1;
  state.pendingImport = null;
  closePasswordModal();
  if (!state.filePath) {
    resetFileState();
  }
}

async function submitPassword() {
  if (state.passwordSubmitting) return;
  const pending = state.pendingImport;
  if (!pending) {
    closePasswordModal();
    return;
  }

  const password = els.passwordInput.value;
  if (!password) {
    showPasswordError('请输入密码');
    return;
  }

  const { requestId, filePath, fileName } = pending;
  setPasswordSubmitting(true);
  const result = await window.pdfTool.inspect({ filePath, password });
  setPasswordSubmitting(false);

  if (requestId !== state.inspectRequestId) return;

  if (result.ok) {
    closePasswordModal();
    commitImportedFile({
      filePath,
      fileName: result.fileName || fileName,
      pageCount: result.pageCount,
      password
    });
    return;
  }

  if (result.needPassword) {
    showPasswordError('密码不正确，请重试');
    els.passwordInput.focus();
    els.passwordInput.select();
    return;
  }

  state.pendingImport = null;
  closePasswordModal();
  toast(result.error || '无法读取这个 PDF，请确认文件没有损坏', true);
  if (!state.filePath) {
    resetFileState();
  }
}

function showPasswordError(message) {
  els.passwordError.textContent = message;
  els.passwordError.classList.remove('hidden');
  els.passwordInput.classList.add('invalid');
  els.passwordInput.classList.add('shake');
  setTimeout(() => els.passwordInput.classList.remove('shake'), 350);
}

// ---------- 分段渲染与校验 ----------

function renderSegments() {
  cardMap.clear();
  els.segmentList.innerHTML = '';
  state.segments.forEach((segment, index) => {
    const refs = createSegmentCard(segment, index);
    cardMap.set(segment.id, refs);
    els.segmentList.appendChild(refs.card);
  });
  updateSegmentMeta();
}

function applySegmentValidation(segment) {
  const refs = cardMap.get(segment.id);
  const check = validatePageRange(segment.start, segment.end, state.totalPages);
  if (!refs) return check;

  const invalid = !check.valid;
  refs.startInput.classList.toggle('invalid', invalid);
  refs.endInput.classList.toggle('invalid', invalid);
  refs.errorEl.textContent = check.message;
  refs.errorEl.classList.toggle('hidden', !invalid);
  return check;
}

function createSegmentCard(segment, index) {
  const card = document.createElement('div');
  card.className = 'segment-card';
  card.dataset.id = String(segment.id);

  const badge = document.createElement('span');
  badge.className = 'segment-badge';
  badge.textContent = String(index + 1);

  const content = document.createElement('div');
  content.className = 'segment-content';

  const mainRow = document.createElement('div');
  mainRow.className = 'segment-main-row';

  const fields = document.createElement('div');
  fields.className = 'segment-fields';

  const startGroup = document.createElement('div');
  startGroup.className = 'field-group';
  const startLabel = document.createElement('label');
  startLabel.textContent = '起始页';
  const startInput = document.createElement('input');
  startInput.id = `segment-start-${segment.id}`;
  startInput.type = 'number';
  startInput.className = 'page-input start-input';
  startInput.min = '1';
  startInput.value = segment.start;
  startInput.placeholder = '页码';
  startLabel.htmlFor = startInput.id;
  startGroup.append(startLabel, startInput);

  const dash = document.createElement('span');
  dash.className = 'dash';
  dash.textContent = '至';

  const endGroup = document.createElement('div');
  endGroup.className = 'field-group';
  const endLabel = document.createElement('label');
  endLabel.textContent = '结束页';
  const endInput = document.createElement('input');
  endInput.id = `segment-end-${segment.id}`;
  endInput.type = 'number';
  endInput.className = 'page-input end-input';
  endInput.min = '1';
  endInput.value = segment.end;
  endInput.placeholder = '页码';
  endLabel.htmlFor = endInput.id;
  endGroup.append(endLabel, endInput);

  fields.append(startGroup, dash, endGroup);

  const status = document.createElement('span');
  status.className = 'segment-status';
  status.textContent = '等待中';

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'remove-btn';
  removeBtn.title = '删除这一段';
  removeBtn.setAttribute('aria-label', `删除第 ${index + 1} 段`);
  removeBtn.innerHTML = `
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;

  const nameControl = document.createElement('div');
  nameControl.className = 'segment-name-control';

  const nameInput = document.createElement('input');
  nameInput.id = `segment-name-${segment.id}`;
  nameInput.type = 'text';
  nameInput.className = 'segment-name-input';
  nameInput.value = segment.name || '';
  nameInput.placeholder = '文件名（可选），留空用默认名';
  nameInput.setAttribute('aria-label', `第 ${index + 1} 段输出文件名（可选）`);
  nameInput.maxLength = 100;
  nameInput.autocomplete = 'off';
  nameInput.spellcheck = false;

  const nameSuffix = document.createElement('span');
  nameSuffix.className = 'segment-name-suffix';
  nameSuffix.textContent = '.pdf';

  nameControl.append(nameInput, nameSuffix);

  const errorEl = document.createElement('p');
  errorEl.className = 'input-error hidden';

  mainRow.append(fields, nameControl, status, removeBtn);
  content.append(mainRow, errorEl);
  card.append(badge, content);

  startInput.addEventListener('input', () => {
    segment.start = startInput.value;
    if (startInput.classList.contains('invalid')) applySegmentValidation(segment);
  });
  endInput.addEventListener('input', () => {
    segment.end = endInput.value;
    if (endInput.classList.contains('invalid')) applySegmentValidation(segment);
  });
  nameInput.addEventListener('input', () => {
    segment.name = nameInput.value;
  });
  nameInput.addEventListener('blur', () => {
    const normalizedName = normalizeCustomFileName(nameInput.value);
    nameInput.value = normalizedName;
    segment.name = normalizedName;
  });
  startInput.addEventListener('blur', () => applySegmentValidation(segment));
  endInput.addEventListener('blur', () => applySegmentValidation(segment));
  removeBtn.addEventListener('click', () => removeSegment(segment.id));

  return { card, badge, startInput, endInput, nameInput, status, removeBtn, errorEl };
}

function updateSegmentMeta() {
  const count = state.segments.length;
  els.segmentCount.textContent = `${count} / ${MAX_SEGMENTS} 段`;
  els.btnAddSegment.classList.toggle('hidden', count >= MAX_SEGMENTS || !state.fileName);

  state.segments.forEach((segment, index) => {
    const refs = cardMap.get(segment.id);
    if (!refs) return;
    refs.badge.textContent = String(index + 1);
    refs.nameInput.setAttribute('aria-label', `第 ${index + 1} 段输出文件名（可选）`);
    refs.removeBtn.setAttribute('aria-label', `删除第 ${index + 1} 段`);
    refs.removeBtn.disabled = state.splitting || count <= MIN_SEGMENTS;
  });
  updateActionSummary();
}

function removeSegment(segmentId) {
  if (state.splitting || state.segments.length <= MIN_SEGMENTS) return;
  const refs = cardMap.get(segmentId);
  if (!refs) return;

  // 立即更新单一数据源并摘除引用，避免 200ms 退出动画期间产生竞态
  state.segments = state.segments.filter((s) => s.id !== segmentId);
  cardMap.delete(segmentId);
  updateSegmentMeta();

  refs.startInput.disabled = true;
  refs.endInput.disabled = true;
  refs.nameInput.disabled = true;
  refs.removeBtn.disabled = true;
  refs.card.classList.add('removing');
  setTimeout(() => refs.card.remove(), 200);
}

function getSuggestedStartPage() {
  const lastSegment = state.segments[state.segments.length - 1];
  if (!lastSegment) return '';

  const endText = String(lastSegment.end ?? '').trim();
  if (!/^\d+$/.test(endText)) return '';

  const lastEnd = Number(endText);
  if (Number.isInteger(lastEnd) && lastEnd >= 1 && lastEnd < state.totalPages) {
    return String(lastEnd + 1);
  }
  return '';
}

function addSegment() {
  if (state.splitting || state.segments.length >= MAX_SEGMENTS || !state.fileName) return;

  const suggestedStart = getSuggestedStartPage();
  const segment = { id: nextSegmentId++, start: suggestedStart, end: '', name: '' };
  state.segments.push(segment);

  const refs = createSegmentCard(segment, state.segments.length - 1);
  cardMap.set(segment.id, refs);
  els.segmentList.appendChild(refs.card);
  refs.card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  updateSegmentMeta();

  // 若已自动预填起始页，光标直接落到结束页，减少一次切换焦点
  const targetInput = suggestedStart ? refs.endInput : refs.startInput;
  targetInput.focus();
}

function validateAllSegments() {
  let firstInvalid = null;
  for (const segment of state.segments) {
    const check = applySegmentValidation(segment);
    if (!check.valid && !firstInvalid) {
      const refs = cardMap.get(segment.id);
      if (refs) firstInvalid = { segment, refs };
    }
  }
  return firstInvalid;
}

function buildSplitPayloadSegments() {
  return state.segments.map((segment) => {
    const cleanName = normalizeCustomFileName(segment.name);
    segment.name = cleanName;
    const refs = cardMap.get(segment.id);
    if (refs) refs.nameInput.value = cleanName;

    return {
      start: Number(String(segment.start).trim()),
      end: Number(String(segment.end).trim()),
      name: cleanName
    };
  });
}

function setSplittingUi(splitting) {
  els.btnChangeFile.disabled = splitting;
  els.btnChooseOutput.disabled = splitting;
  els.btnResetOutput.disabled = splitting;
  els.btnAddSegment.disabled = splitting;
  els.dropzone.classList.toggle('disabled', splitting);
  els.dropzone.setAttribute('aria-disabled', String(splitting));
  els.dropzone.tabIndex = splitting ? -1 : 0;

  state.segments.forEach((segment) => {
    const refs = cardMap.get(segment.id);
    if (!refs) return;
    refs.card.classList.toggle('splitting', splitting);
    refs.startInput.disabled = splitting;
    refs.endInput.disabled = splitting;
    refs.nameInput.disabled = splitting;
    refs.removeBtn.disabled = splitting || state.segments.length <= MIN_SEGMENTS;
  });
}

// ---------- 切分 ----------

async function runRealSplit() {
  if (state.splitting || !state.filePath) return;

  hideToast();
  const payloadSegments = buildSplitPayloadSegments();
  state.splitSegmentIds = state.segments.map((segment) => segment.id);

  state.splitting = true;
  els.btnSplit.disabled = true;
  els.btnSplit.textContent = '正在切分…';
  setSplittingUi(true);
  showActionProgress(true);
  els.resultCard.classList.add('hidden');
  els.progressBar.style.width = '0%';
  els.progressBar.classList.remove('error');
  els.progressText.textContent = '准备中…';

  state.splitSegmentIds.forEach((id) => {
    const refs = cardMap.get(id);
    if (!refs) return;
    refs.status.classList.remove('processing', 'done', 'error');
    refs.status.textContent = '等待中';
  });

  const result = await window.pdfTool.split({
    filePath: state.filePath,
    password: state.password || undefined,
    outputDir: state.customOutputDir || undefined,
    segments: payloadSegments
  });

  state.splitting = false;
  setSplittingUi(false);
  els.btnSplit.disabled = false;

  if (result.ok) {
    state.lastOutputDir = result.outputDir;
    updateOutputDirUi();
    els.progressText.textContent = '全部完成';
    els.btnSplit.textContent = '再次切分';
    renderResult(result.files);
  } else {
    els.progressText.textContent = '切分失败';
    els.btnSplit.textContent = '再次尝试';
    toast(result.error || '切分失败，请重试', true);
  }
}

function handleSplitProgress(payload) {
  const segmentId = state.splitSegmentIds[payload.index];
  const refs = segmentId !== undefined ? cardMap.get(segmentId) : null;
  if (!refs) return;
  const { status } = refs;

  if (payload.status === 'processing') {
    els.progressBar.classList.remove('error');
    status.classList.remove('done', 'error');
    status.classList.add('processing');
    status.textContent = '处理中…';
    els.progressText.textContent = `正在切分第 ${payload.index + 1}/${payload.total} 段…`;
  } else if (payload.status === 'done') {
    status.classList.remove('processing', 'error');
    status.classList.add('done');
    status.textContent = '完成 ✓';
    els.progressBar.style.width = `${Math.round(((payload.index + 1) / payload.total) * 100)}%`;
  } else if (payload.status === 'error') {
    status.classList.remove('processing', 'done');
    status.classList.add('error');
    status.textContent = '失败';
    els.progressBar.classList.add('error');
  }
}

function renderResult(files) {
  els.resultCount.textContent = `共 ${files.length} 个文件`;
  els.resultList.innerHTML = '';
  files.forEach((file) => {
    const li = document.createElement('li');
    li.className = 'result-item';
    li.title = file.path;

    const fileName = document.createElement('span');
    fileName.className = 'result-file-name';
    fileName.textContent = file.label;

    const openButton = document.createElement('button');
    openButton.type = 'button';
    openButton.className = 'result-open-btn';
    openButton.title = `打开 ${file.label}`;
    openButton.innerHTML = `
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
        <path d="M14 5h5v5M19 5l-8 8M18 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span>打开</span>`;
    openButton.addEventListener('click', async () => {
      const result = await window.pdfTool.openPath(file.path);
      if (!result.ok) toast(result.error || '打开文件失败', true);
    });

    li.append(fileName, openButton);
    els.resultList.appendChild(li);
  });
  els.resultCard.classList.remove('hidden');
  els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------- 文件选择与全窗口拖放 ----------

async function openFilePicker() {
  if (state.splitting || isPasswordModalOpen()) return;
  const result = await window.pdfTool.selectPdf();
  if (result.ok) {
    beginImportFile(result.filePath, result.fileName);
  }
}

function hasDraggedFiles(event) {
  const types = event.dataTransfer && event.dataTransfer.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

function setWindowDragActive(active) {
  document.body.classList.toggle('window-dragging', active);
  const dropzoneHidden = els.dropzone.classList.contains('hidden');
  if (dropzoneHidden) {
    els.windowDropTitle.textContent = '松开即可更换 PDF';
    els.windowDropOverlay.classList.toggle('hidden', !active);
  } else {
    els.windowDropOverlay.classList.add('hidden');
    els.dropzone.classList.toggle('dragging', active);
  }
}

function handleDroppedFiles(fileList) {
  if (state.splitting || isPasswordModalOpen()) return;
  const file = fileList && fileList[0];
  if (!file) return;

  if (!/\.pdf$/i.test(file.name)) {
    els.dropzone.classList.add('shake');
    toast('请拖入 PDF 文件', true);
    setTimeout(() => els.dropzone.classList.remove('shake'), 350);
    return;
  }

  const filePath = window.pdfTool.getPathForFile(file);
  if (!filePath) {
    toast('无法获取文件路径，请点击选择文件', true);
    return;
  }
  beginImportFile(filePath, file.name);
}

// ---------- 事件绑定 ----------

els.dropzone.addEventListener('click', openFilePicker);
els.dropzone.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    openFilePicker();
  }
});

window.addEventListener('dragenter', (event) => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  windowDragDepth += 1;
  if (!state.splitting && !isPasswordModalOpen()) {
    setWindowDragActive(true);
  }
});

window.addEventListener('dragover', (event) => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = (state.splitting || isPasswordModalOpen()) ? 'none' : 'copy';
  }
});

window.addEventListener('dragleave', (event) => {
  if (!hasDraggedFiles(event)) return;
  event.preventDefault();
  windowDragDepth = Math.max(0, windowDragDepth - 1);
  if (windowDragDepth === 0) {
    setWindowDragActive(false);
  }
});

window.addEventListener('drop', (event) => {
  event.preventDefault();
  windowDragDepth = 0;
  setWindowDragActive(false);
  if (!hasDraggedFiles(event)) return;
  handleDroppedFiles(event.dataTransfer.files);
});

els.btnChangeFile.addEventListener('click', openFilePicker);

els.btnAddSegment.addEventListener('click', addSegment);

els.btnSplit.addEventListener('click', () => {
  if (state.splitting || !state.fileName) return;
  const firstInvalid = validateAllSegments();
  if (firstInvalid) {
    const { segment, refs } = firstInvalid;
    refs.card.classList.add('shake');
    setTimeout(() => refs.card.classList.remove('shake'), 350);
    const startText = String(segment.start ?? '').trim();
    const focusStart = startText === '' || !/^\d+$/.test(startText) || Number(startText) < 1;
    (focusStart ? refs.startInput : refs.endInput).focus();
    toast('有分段填写不正确，请检查红色提示', true);
    return;
  }
  runRealSplit();
});

els.btnChooseOutput.addEventListener('click', async () => {
  if (state.splitting) return;
  const result = await window.pdfTool.chooseOutput();
  if (result.ok) {
    state.customOutputDir = result.dir;
    updateOutputDirUi();
    toast('已选择输出文件夹');
  }
});

els.btnResetOutput.addEventListener('click', () => {
  if (state.splitting || !state.customOutputDir) return;
  state.customOutputDir = null;
  updateOutputDirUi();
  toast('已恢复默认输出位置');
});

els.btnOpenFolder.addEventListener('click', async () => {
  const dir = state.lastOutputDir;
  if (!dir) return;
  const result = await window.pdfTool.openFolder(dir);
  if (!result.ok) toast(result.error || '打开文件夹失败', true);
});

els.btnPasswordOk.addEventListener('click', submitPassword);
els.btnPasswordCancel.addEventListener('click', cancelPasswordModal);
els.passwordInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    submitPassword();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && isPasswordModalOpen()) {
    event.preventDefault();
    cancelPasswordModal();
  }
});
els.btnTogglePassword.addEventListener('click', () => {
  const isPassword = els.passwordInput.type === 'password';
  els.passwordInput.type = isPassword ? 'text' : 'password';
  els.btnTogglePassword.setAttribute('aria-pressed', String(isPassword));
  els.btnTogglePassword.setAttribute('aria-label', isPassword ? '隐藏密码' : '显示密码');
  els.btnTogglePassword.title = isPassword ? '隐藏密码' : '显示密码';
  els.btnTogglePassword.querySelector('.eye-show').classList.toggle('hidden', isPassword);
  els.btnTogglePassword.querySelector('.eye-hide').classList.toggle('hidden', !isPassword);
});

function syncMaximizeButton(maximized) {
  const iconMax = els.btnMaximize.querySelector('.icon-max');
  const iconRestore = els.btnMaximize.querySelector('.icon-restore');
  iconMax.classList.toggle('hidden', maximized);
  iconRestore.classList.toggle('hidden', !maximized);
  const label = maximized ? '还原窗口' : '最大化';
  els.btnMaximize.title = label;
  els.btnMaximize.setAttribute('aria-label', label);
}

window.pdfTool.onSplitProgress(handleSplitProgress);
window.pdfTool.onMaximizedChange(syncMaximizeButton);
window.pdfTool.isMaximized().then(syncMaximizeButton);

els.btnMinimize.addEventListener('click', () => window.pdfTool.minimize());
els.btnMaximize.addEventListener('click', () => window.pdfTool.toggleMaximize());
els.btnClose.addEventListener('click', () => window.pdfTool.close());

// 初始状态
updateOutputDirUi();
renderSegments();
