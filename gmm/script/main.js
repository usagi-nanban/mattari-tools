const canvas = document.getElementById('previewCanvas');
const ctx = canvas.getContext('2d');
const playBtn = document.getElementById('playBtn');
const stopBtn = document.getElementById('stopBtn');
const previewSpeedSelect = document.getElementById('previewSpeedSelect');
const timeInput = document.getElementById('timeInput');
const timeTotal = document.getElementById('timeTotal');
const aspectRatioSelect = document.getElementById('aspectRatioSelect');
const zoomRange = document.getElementById('zoomRange');
const trackHeaders = document.getElementById('trackHeaders');
const tracksContent = document.getElementById('tracksContent');
const tracksScrollArea = document.getElementById('tracksScrollArea');
const playhead = document.getElementById('playhead');
const playheadHandle = document.getElementById('playheadHandle');
const rulerCanvas = document.getElementById('rulerCanvas');

const fileInput = document.getElementById('fileInput');
const dropArea = document.getElementById('dropArea');
const assetList = document.getElementById('assetList');

const clipProps = document.getElementById('clipProps');
const noSelectionMsg = document.getElementById('noSelectionMsg');
const multiSelectionMsg = document.getElementById('multiSelectionMsg');
const textPropsGroup = document.getElementById('textPropsGroup');
const effectPropsGroup = document.getElementById('effectPropsGroup');
const shapePropsGroup = document.getElementById('shapePropsGroup');
const audioPropsGroup = document.getElementById('audioPropsGroup');
const transformPropsGroup = document.getElementById('transformPropsGroup');
const chromaPropsGroup = document.getElementById('chromaPropsGroup');
const playbackRateGroup = document.getElementById('playbackRateGroup');
const propTrackSelect = document.getElementById('propTrackSelect');
const deselectBtn = document.getElementById('deselectBtn');

const quickSubInput = document.getElementById('quickSubInput');
const quickSubBtn = document.getElementById('quickSubBtn');
const snapToggleBtn = document.getElementById('snapToggleBtn');

const chromaCanvas = document.createElement('canvas');
const chromaCtx = chromaCanvas.getContext('2d', { willReadFrequently: true });

let lastTimestamp = 0;
let playStartTime = 0;
let playStartCurrentTime = 0;
let lastPreviewRenderTimestamp = 0;
let lastPreviewSyncTimestamp = 0;
// 再生中に直前まで使用していた素材だけを追跡し、全素材への毎フレーム走査を避ける。
const previewActiveAssetIds = new Set();
let draggedTrackIndex = null;
let previewAlignSnapEnabled = true;
let previewAlignGuideElements = [];

let missingAssetsMeta = []; // 読み込み時に見つからなかった素材のメタデータを保持
let missingCustomFontsMeta = []; // IndexedDBから消失したカスタムフォントの復元情報
let assetLibrarySelectedIds = new Set();
let assetLibraryPreviewUrls = [];
let assetLibraryRecordsCache = [];
let assetLibraryRenderedCount = 0;
let assetLibraryScrollHandler = null;
let assetLibraryPreviewObserver = null;
let assetLibraryPreviewEnabled = false;
let assetListRenderRecords = [];
let assetListRenderedCount = 0;
let assetListScrollHandler = null;
let isBulkClipMutation = false;
let isBulkAssetImport = false;
let timelineRenderQueued = false;
let previewRenderTimer = null;
let lastQueuedPreviewRenderAt = 0;
let waveformGenerationQueue = [];
let waveformGenerationQueuedIds = new Set();
let waveformGenerationRunning = false;
let exportCancelRequested = false;

function throwIfExportCancelled() {
  if (exportCancelRequested) {
    const error = new Error('書き出しがキャンセルされました。');
    error.name = 'AbortError';
    throw error;
  }
}

function requestExportCancel() {
  if (!isExporting || exportCancelRequested) return;
  exportCancelRequested = true;
  const button = document.getElementById('exportCancelBtn');
  if (button) { button.disabled = true; button.textContent = 'キャンセル処理中...'; }
  const status = document.getElementById('exportStatus');
  if (status) status.textContent = 'キャンセル処理中です。一時データを整理しています...';
}

function schedulePreviewRender() {
  if (isPlaying || isExporting || previewRenderTimer !== null) return;
  const wait = Math.max(0, 34 - (performance.now() - lastQueuedPreviewRenderAt));
  previewRenderTimer = setTimeout(() => {
    previewRenderTimer = null;
    lastQueuedPreviewRenderAt = performance.now();
    if (!isPlaying && !isExporting) renderCanvas();
  }, wait);
}

const DEFAULT_SHORTCUTS = { undo: 'z', redo: 'y', split: 'b', selectAll: 'a', arrangeHorizontal: 'shift+h', arrangeVertical: 'shift+v' };
let appShortcuts = { ...DEFAULT_SHORTCUTS };
let capturingShortcutInput = null;

const EQ_BANDS = [
  { key: 'eq31', label: '31 Hz', frequency: 31 },
  { key: 'eq62', label: '62 Hz', frequency: 62 },
  { key: 'eq125', label: '125 Hz', frequency: 125 },
  { key: 'eq250', label: '250 Hz', frequency: 250 },
  { key: 'eq500', label: '500 Hz', frequency: 500 },
  { key: 'eq1k', label: '1 kHz', frequency: 1000 },
  { key: 'eq2k', label: '2 kHz', frequency: 2000 },
  { key: 'eq4k', label: '4 kHz', frequency: 4000 },
  { key: 'eq8k', label: '8 kHz', frequency: 8000 },
  { key: 'eq16k', label: '16 kHz', frequency: 16000 }
];

function getEqBandValue(effect, key) {
  if (effect?.[key] !== undefined) return Number(effect[key]) || 0;
  // 旧形式（低・中・高）のプロジェクトも従来の音作りをできるだけ維持する。
  if (key === 'eq250') return Number(effect?.low) || 0;
  if (key === 'eq1k') return Number(effect?.mid) || 0;
  if (key === 'eq4k') return Number(effect?.high) || 0;
  return 0;
}

function getAudioEffectDefaults(type) {
  if (type === 'equalizer') return Object.fromEntries(EQ_BANDS.map(band => [band.key, 0]));
  if (type === 'pan') return { pan: 0 };
  if (type === 'reverb') return { amount: 25, room: 1.5 };
  if (type === 'pitch') return { semitones: 0, mode: 'preserve' };
  return {};
}

function getEffectAnimValueAt(effect, propKey, clip, timelineTime, defaultVal = 0) {
  const anim = effect?.anim?.[propKey];
  if (!anim) return effect?.[propKey] !== undefined ? Number(effect[propKey]) : defaultVal;
  const start = Number(anim.start ?? effect[propKey] ?? defaultVal);
  if ((anim.mode || 'none') === 'none') return start;
  const end = Number(anim.end ?? start);
  const duration = Math.max(0.001, Number(clip?.duration) || 1);
  const progress = Math.max(0, Math.min(1, (timelineTime - (Number(clip?.start) || 0)) / duration));
  const easing = Math.max(1, Math.min(8, Number(anim.easing) || 3));
  let eased = progress;
  if (anim.mode === 'easeIn') eased = Math.pow(progress, easing);
  else if (anim.mode === 'easeOut') eased = 1 - Math.pow(1 - progress, easing);
  else if (anim.mode === 'easeInOut') eased = progress < 0.5 ? 0.5 * Math.pow(progress * 2, easing) : 1 - 0.5 * Math.pow((1 - progress) * 2, easing);
  return start + (end - start) * eased;
}

function scheduleAudioEffectParam(param, effect, propKey, clip, audioContext, timelineStart, timelineEnd, contextOffset = 0, defaultVal = 0) {
  if (!param || !effect?.anim?.[propKey] || (effect.anim[propKey].mode || 'none') === 'none') return;
  const duration = Math.max(0, timelineEnd - timelineStart);
  const steps = Math.max(2, Math.min(80, Math.ceil(duration * 24)));
  const startContextTime = Math.max(0, timelineStart + contextOffset);
  try {
    param.cancelScheduledValues(startContextTime);
    param.setValueAtTime(getEffectAnimValueAt(effect, propKey, clip, timelineStart, defaultVal), startContextTime);
    for (let i = 1; i <= steps; i++) {
      const timelineTime = timelineStart + duration * i / steps;
      param.linearRampToValueAtTime(getEffectAnimValueAt(effect, propKey, clip, timelineTime, defaultVal), Math.max(startContextTime, timelineTime + contextOffset));
    }
  } catch (_) {}
}

function createAudioEffectNodes(audioContext, clip, sampleTime = currentTime) {
  const nodes = [];
  const effects = Array.isArray(clip?.audioEffects) ? clip.audioEffects : [];
  effects.filter(effect => effect && effect.enabled !== false).forEach(effect => {
    if (effect.type === 'equalizer') {
      EQ_BANDS.forEach((band, index) => {
        const filter = audioContext.createBiquadFilter();
        filter.type = band.key === 'eq250' ? 'lowshelf' : band.key === 'eq4k' ? 'highshelf' : 'peaking';
        filter.frequency.value = band.frequency;
        filter.Q.value = 1.15;
        const legacyKey = band.key === 'eq250' ? 'low' : band.key === 'eq1k' ? 'mid' : band.key === 'eq4k' ? 'high' : null;
        const value = effect[band.key] !== undefined
          ? getEffectAnimValueAt(effect, band.key, clip, sampleTime, 0)
          : (legacyKey ? getEffectAnimValueAt(effect, legacyKey, clip, sampleTime, 0) : 0);
        filter.gain.value = value;
        filter.__effectParam = { effect, key: effect[band.key] !== undefined ? band.key : (legacyKey || band.key), defaultVal: 0 }; 
        nodes.push(filter);
      });
    } else if (effect.type === 'pan' && typeof audioContext.createStereoPanner === 'function') {
      const pan = audioContext.createStereoPanner(); pan.pan.value = Math.max(-1, Math.min(1, getEffectAnimValueAt(effect, 'pan', clip, sampleTime, 0) / 100)); pan.__effectParam = { effect, key: 'pan', defaultVal: 0, scale: 0.01 }; nodes.push(pan);
    } else if (effect.type === 'reverb') {
      const amount = Math.max(0, Math.min(100, getEffectAnimValueAt(effect, 'amount', clip, sampleTime, 25))) / 100;
      if (amount <= 0 && !effect.anim?.amount) return;
      const convolver = audioContext.createConvolver();
      const seconds = Math.max(0.3, Math.min(3, getEffectAnimValueAt(effect, 'room', clip, sampleTime, 1.5)));
      const length = Math.max(1, Math.floor(audioContext.sampleRate * seconds));
      const impulse = audioContext.createBuffer(2, length, audioContext.sampleRate);
      for (let channel = 0; channel < 2; channel++) {
        const data = impulse.getChannelData(channel);
        for (let i = 0; i < length; i++) {
          const seeded = Math.sin((i + 1) * 12.9898 + channel * 78.233) * 43758.5453;
          const noise = (seeded - Math.floor(seeded)) * 2 - 1;
          data[i] = noise * Math.pow(1 - i / length, 2.5);
        }
      }
      convolver.buffer = impulse;
      const dry = audioContext.createGain(); dry.gain.value = 1 - amount * 0.45;
      const wet = audioContext.createGain(); wet.gain.value = amount * 0.65;
      const output = audioContext.createGain(); const input = audioContext.createGain();
      input.connect(dry); dry.connect(output); input.connect(convolver); convolver.connect(wet); wet.connect(output);
      const wrapper = { input, output, connect: destination => output.connect(destination), disconnect: () => { input.disconnect(); output.disconnect(); }, __effectParam: { effect, key: 'amount', dry, wet } };
      nodes.push(wrapper);
    }
  });
  return nodes;
}

function connectAudioEffectChain(audioContext, inputNode, clip, destination, timing = null) {
  const timelineStart = Number.isFinite(timing?.timelineStart) ? timing.timelineStart : clip.start;
  const timelineEnd = Number.isFinite(timing?.timelineEnd) ? timing.timelineEnd : clip.start + clip.duration;
  const contextOffset = Number(timing?.contextOffset) || 0;
  const nodes = createAudioEffectNodes(audioContext, clip, timelineStart);
  let previous = inputNode;
  nodes.forEach(node => {
    previous.connect(node.input || node);
    const descriptor = node.__effectParam;
    if (descriptor) {
      const param = node.pan || node.gain;
      if (descriptor.key === 'amount' && descriptor.dry && descriptor.wet) {
        const anim = descriptor.effect.anim?.amount;
        if (anim && anim.mode !== 'none') {
          const duration = Math.max(0, timelineEnd - timelineStart);
          const steps = Math.max(2, Math.min(80, Math.ceil(duration * 24)));
          const t0 = Math.max(0, timelineStart + contextOffset);
          const setAmount = (time, timelineTime) => {
            const amount = Math.max(0, Math.min(100, getEffectAnimValueAt(descriptor.effect, 'amount', clip, timelineTime, 25))) / 100;
            descriptor.dry.gain.linearRampToValueAtTime(1 - amount * 0.45, time);
            descriptor.wet.gain.linearRampToValueAtTime(amount * 0.65, time);
          };
          const initial = Math.max(0, Math.min(100, getEffectAnimValueAt(descriptor.effect, 'amount', clip, timelineStart, 25))) / 100;
          descriptor.dry.gain.setValueAtTime(1 - initial * 0.45, t0);
          descriptor.wet.gain.setValueAtTime(initial * 0.65, t0);
          for (let i = 1; i <= steps; i++) { const timelineTime = timelineStart + duration * i / steps; setAmount(Math.max(t0, timelineTime + contextOffset), timelineTime); }
        }
      } else if (param) {
        const scale = descriptor.scale || 1;
        if (descriptor.key === 'pan') {
          const anim = descriptor.effect.anim?.pan;
          if (anim && anim.mode !== 'none') {
            const steps = Math.max(2, Math.min(80, Math.ceil((timelineEnd - timelineStart) * 24)));
            const t0 = Math.max(0, timelineStart + contextOffset); param.cancelScheduledValues(t0); param.setValueAtTime(getEffectAnimValueAt(descriptor.effect, 'pan', clip, timelineStart, 0) * scale, t0);
            for (let i=1;i<=steps;i++){ const t=timelineStart+(timelineEnd-timelineStart)*i/steps; param.linearRampToValueAtTime(getEffectAnimValueAt(descriptor.effect,'pan',clip,t,0)*scale,Math.max(t0,t+contextOffset)); }
          }
        } else scheduleAudioEffectParam(param, descriptor.effect, descriptor.key, clip, audioContext, timelineStart, timelineEnd, contextOffset, descriptor.defaultVal);
      }
    }
    previous = node.output || node;
  });
  previous.connect(destination);
  return nodes;
}

function configurePreviewAudioEffects(asset, clip) {
  if (!asset?.gainNode || !globalAudioCtx) return;
  const effects = Array.isArray(clip?.audioEffects) ? clip.audioEffects : [];
  const structure = JSON.stringify(effects.map(effect => ({ type: effect.type, enabled: effect.enabled !== false })));
  if (asset.previewEffectStructure !== structure) {
    try { asset.previewEffectNodes?.forEach(node => node.disconnect()); } catch (_) {}
    try { asset.gainNode.disconnect(); } catch (_) {}
    asset.previewEffectNodes = createAudioEffectNodes(globalAudioCtx, clip, currentTime);
    let previous = asset.gainNode;
    asset.previewEffectNodes.forEach(node => { previous.connect(node.input || node); previous = node.output || node; });
    previous.connect(globalAudioCtx.destination);
    asset.previewEffectStructure = structure;
  }
  asset.previewEffectNodes?.forEach(node => {
    const descriptor = node.__effectParam;
    if (!descriptor) return;
    const { effect, key } = descriptor;
    if (key === 'amount' && descriptor.dry && descriptor.wet) {
      const amount = Math.max(0, Math.min(100, getEffectAnimVal(effect, 'amount', clip, 25))) / 100;
      descriptor.dry.gain.setTargetAtTime(1 - amount * 0.45, globalAudioCtx.currentTime, 0.015);
      descriptor.wet.gain.setTargetAtTime(amount * 0.65, globalAudioCtx.currentTime, 0.015);
    } else {
      const param = node.pan || node.gain;
      if (!param) return;
      const raw = getEffectAnimVal(effect, key, clip, descriptor.defaultVal || 0);
      param.setTargetAtTime(raw * (descriptor.scale || 1), globalAudioCtx.currentTime, 0.015);
    }
  });
}

function getAudioSourceNode(asset) {
  if (!asset || !asset.element) return null;
  if (asset.sourceNode) return asset.sourceNode;

  try {
    if (!globalAudioCtx) {
      globalAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    const ctx = globalAudioCtx;
    const source = ctx.createMediaElementSource(asset.element);
    const gainNode = ctx.createGain();

    source.connect(gainNode);
    gainNode.connect(ctx.destination);

    asset.sourceNode = source;
    asset.gainNode = gainNode;
    return source;
  } catch (err) {
    console.warn("Web Audio API接続をスキップし、直接再生に切り替えます:", err.message);
    return null;
  }
}

function refreshUI() {
  if (typeof canvas !== 'undefined' && project) {
    const w = Math.max(1, Math.min(16384, Math.round(Number(project.width) || 1920)));
    const h = Math.max(1, Math.min(16384, Math.round(Number(project.height) || 1080)));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const wi = document.getElementById('projectWidthInput'); if (wi) wi.value = w;
    const hi = document.getElementById('projectHeightInput'); if (hi) hi.value = h;
    const fi = document.getElementById('exportFpsSelect'); if (fi) fi.value = String(project.fps || 30);
    if (RESOLUTIONS[project.aspectRatio] && aspectRatioSelect) aspectRatioSelect.value = project.aspectRatio;
    else if (aspectRatioSelect) aspectRatioSelect.value = 'custom';
  }
  recalcProjectDuration();
  updateTimelineScale();
  renderTracksUI();
  updateClipPropsUI();
  renderTimelineClips();
  renderCanvas();
}

function recalcProjectDuration() {
  let maxEnd = 0;
  project.clips.forEach(clip => {
    const end = clip.start + clip.duration;
    if (end > maxEnd) maxEnd = end;
  });
  project.duration = maxEnd > 0 ? maxEnd : 10;
  if (currentTime > project.duration) {
    currentTime = project.duration;
  }
}


const BUNDLED_FONT_SAMPLES = {
  'Noto Sans JP': '日本語の字幕テスト 駅 電車 0123456789',
  'Noto Serif JP': '日本語の字幕テスト 駅 電車 0123456789',
  'Noto Sans Mono JP': '日本語 ABC 0123456789'
};
const bundledFontLoadPromises = new Map();
const userFontFaces = new Map();
const userFontRecords = new Map();

function quoteFontFamily(name) { return `"${String(name).replace(/["\\]/g, '')}"`; }
function addFontOptionToSelect(select, family, label) {
  if (!select || Array.from(select.options).some(option => option.dataset.userFontFamily === family)) return;
  const option = document.createElement('option');
  option.value = quoteFontFamily(family); option.textContent = `${label || family}（ユーザー追加）`;
  option.dataset.userFontFamily = family; select.appendChild(option);
}
async function registerUserFontRecord(record) {
  if (!record || !record.family || !record.data) return false;
  try {
    const oldFace = userFontFaces.get(record.id); if (oldFace) document.fonts.delete(oldFace);
    const face = new FontFace(record.family, record.data, { style: record.style || 'normal', weight: record.weight || '400' });
    await face.load(); document.fonts.add(face);
    userFontFaces.set(record.id, face); userFontRecords.set(record.id, record);
    addFontOptionToSelect(document.getElementById('propFontFamily'), record.family, record.label || record.family);
    addFontOptionToSelect(document.getElementById('defaultTextFont'), record.family, record.label || record.family);
    renderCustomFontList();
    return true;
  } catch (error) { console.warn('ユーザーフォントを読み込めませんでした:', record.label || record.family, error); return false; }
}
function normalizeCustomFontFamily(value) {
  return String(value || '').trim().replace(/^['\"]|['\"]$/g, '').toLocaleLowerCase();
}

async function loadStoredCustomFonts() {
  try {
    const records = await getAllCustomFontsFromDB();
    for (const record of records) await registerUserFontRecord(record);
    return records;
  } catch (error) {
    console.warn('保存済みフォントの読み込みに失敗しました:', error);
    return [];
  }
}

function findMissingCustomFonts(projectFontRecords, storedRecords) {
  const storedIds = new Set(storedRecords.map(record => record.id));
  const storedFamilies = new Set(storedRecords.map(record => normalizeCustomFontFamily(record.family)));
  // 保存プロジェクトに記録されたユーザーフォントだけを復元対象にする。
  // 任意のシステムフォントまで欠損扱いにしないため、古い形式に customFonts がない場合は推測しない。
  missingCustomFontsMeta = (Array.isArray(projectFontRecords) ? projectFontRecords : [])
    .filter(record => record && record.family && !storedIds.has(record.id) && !storedFamilies.has(normalizeCustomFontFamily(record.family)))
    .map(record => ({ ...record }));
  return missingCustomFontsMeta;
}

function renderCustomFontList() {
  const list = document.getElementById('customFontList'); if (!list) return;
  list.innerHTML = '';
  if (!userFontRecords.size) { list.textContent = '登録フォントはありません。'; return; }
  userFontRecords.forEach(record => {
    const row = document.createElement('div'); row.className = 'custom-font-row';
    const name = document.createElement('span'); name.textContent = `${record.label || record.family} — ${record.family}`;
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '削除'; remove.dataset.fontId = record.id;
    remove.addEventListener('click', async () => {
      if (!confirm(`フォント「${record.label || record.family}」を登録一覧から削除しますか？`)) return;
      const face = userFontFaces.get(record.id); if (face) document.fonts.delete(face);
      userFontFaces.delete(record.id); userFontRecords.delete(record.id); await deleteCustomFontFromDB(record.id);
      if (![...userFontRecords.values()].some(other => other.family === record.family)) {
        document.querySelectorAll('option[data-user-font-family]').forEach(option => { if (option.dataset.userFontFamily === record.family) option.remove(); });
      }
      renderCustomFontList(); renderCanvas();
    });
    row.append(name, remove); list.appendChild(row);
  });
}
function setupCustomFontImporter() {
  const button = document.getElementById('importCustomFontsBtn'); const input = document.getElementById('customFontFilesInput');
  button?.addEventListener('click', () => input?.click());
  input?.addEventListener('change', async () => {
    const files = Array.from(input.files || []); let loaded = 0; let failed = 0;
    for (const file of files) {
      if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) continue;
      try {
        let base = file.name.replace(/\.(ttf|otf|woff2?)$/i, '').replace(/[\\/:*?"<>|]/g, '').trim() || 'UserFont';
        let weight = '400';
        const weightMatch = base.match(/[-_ ](Thin|ExtraLight|Light|Regular|Medium|SemiBold|DemiBold|Bold|ExtraBold|Black|Heavy)$/i);
        if (weightMatch) {
          const token = weightMatch[1].toLowerCase();
          weight = ({ thin: '100', extralight: '200', light: '300', regular: '400', medium: '500', semibold: '600', demibold: '600', bold: '700', extrabold: '800', black: '900', heavy: '900' })[token] || '400';
          base = base.slice(0, weightMatch.index).trim() || 'UserFont';
        }
        const family = base; const sourceKey = file.webkitRelativePath || file.name;
        const missingIndex = missingCustomFontsMeta.findIndex(item => normalizeCustomFontFamily(item.family) === normalizeCustomFontFamily(family));
        const missing = missingIndex >= 0 ? missingCustomFontsMeta[missingIndex] : null;
        const id = missing && missing.id ? missing.id : `userfont_${encodeURIComponent(sourceKey.toLowerCase())}`;
        const record = { id, family: missing ? missing.family : family, label: missing && missing.label ? missing.label : file.name, data: await file.arrayBuffer(), style: missing && missing.style ? missing.style : 'normal', weight: missing && missing.weight ? String(missing.weight) : weight };
        await saveCustomFontToDB(record);
        if (await registerUserFontRecord(record)) {
          loaded++;
          if (missingIndex >= 0) missingCustomFontsMeta.splice(missingIndex, 1);
        } else failed++;
      } catch (error) { console.warn('フォント登録エラー:', file.name, error); failed++; }
    }
    input.value = '';
    alert(`${loaded}個のフォントを登録しました。${failed ? ` 読み込み失敗：${failed}個` : ''}`);
    renderCanvas();
  });
}

const DEFAULT_ITEM_SETTINGS = { mediaScale: 100, mediaOpacity: 100, mediaPosX: 50, mediaPosY: 50, mediaPosXPx: 960, mediaPosYPx: 540, audioVolume: 100, audioFadeIn: 0, audioFadeOut: 0, textFont: 'sans-serif', textSize: 60, textWeight: '700', textColor: '#ffffff', textStrokeColor: '#000000', textStrokeSize: 8, textPositionX: 50, textPositionY: 85, textPositionXPx: 960, textPositionYPx: 918, textPattern: 'solid', textPatternBg: '#172554', textPatternSize: 64, shapeColor: '#38bdf8', shapeType: 'rect', shapeStrokeColor: '#ffffff', shapeStrokeSize: 4, shapePattern: 'solid', shapePatternBg: '#0f172a', shapePatternSize: 64, shapeWidthPx: 384, shapeHeightPx: 216, shapePosXPx: 960, shapePosYPx: 540, shapeTriangleAngle: 60, shapePolygonSides: 6, effectType: 'mosaic', effectShape: 'rect', effectStrength: 20 };
function getDefaultItemSettings() {
  const width = Number(project?.width) || 1920;
  const height = Number(project?.height) || 1080;
  return { ...DEFAULT_ITEM_SETTINGS,
    mediaPosXPx: width * 0.5, mediaPosYPx: height * 0.5,
    textPositionXPx: width * 0.5, textPositionYPx: height * 0.85,
    shapePosXPx: width * 0.5, shapePosYPx: height * 0.5
  };
}
function loadItemDefaults() {
  try {
    const parsed = JSON.parse(localStorage.getItem('movieEditorItemDefaults') || '{}');
    const saved = parsed && typeof parsed === 'object' ? { ...parsed } : {};
    const defaults = getDefaultItemSettings();
    // 旧版の%設定しかない場合は、その位置を現在のプロジェクト寸法に換算して引き継ぐ。
    if (saved.mediaPosXPx === undefined && saved.mediaPosX !== undefined) saved.mediaPosXPx = Number(saved.mediaPosX) / 100 * (Number(project?.width) || 1920);
    if (saved.mediaPosYPx === undefined && saved.mediaPosY !== undefined) saved.mediaPosYPx = Number(saved.mediaPosY) / 100 * (Number(project?.height) || 1080);
    if (saved.textPositionXPx === undefined && saved.textPositionX !== undefined) saved.textPositionXPx = Number(saved.textPositionX) / 100 * (Number(project?.width) || 1920);
    if (saved.textPositionYPx === undefined && saved.textPositionY !== undefined) saved.textPositionYPx = Number(saved.textPositionY) / 100 * (Number(project?.height) || 1080);
    return { ...defaults, ...saved };
  } catch (_) { return getDefaultItemSettings(); }
}
function saveItemDefaults(values) { try { localStorage.setItem('movieEditorItemDefaults', JSON.stringify(values)); } catch (error) { console.warn('デフォルト設定を保存できませんでした:', error); } }
function setupItemDefaultSettings() {
  const ids = { mediaScale: 'defaultMediaScale', mediaOpacity: 'defaultMediaOpacity', mediaPosX: 'defaultMediaPosX', mediaPosY: 'defaultMediaPosY', mediaPosXPx: 'defaultMediaPosXPx', mediaPosYPx: 'defaultMediaPosYPx', audioVolume: 'defaultAudioVolume', audioFadeIn: 'defaultAudioFadeIn', audioFadeOut: 'defaultAudioFadeOut', textFont: 'defaultTextFont', textSize: 'defaultTextSize', textWeight: 'defaultTextWeight', textColor: 'defaultTextColor', textStrokeColor: 'defaultTextStrokeColor', textStrokeSize: 'defaultTextStrokeSize', textPositionX: 'defaultTextPositionX', textPositionY: 'defaultTextPositionY', textPositionXPx: 'defaultTextPositionXPx', textPositionYPx: 'defaultTextPositionYPx', textPattern: 'defaultTextPattern', textPatternBg: 'defaultTextPatternBg', textPatternSize: 'defaultTextPatternSize', shapeColor: 'defaultShapeColor', shapeType: 'defaultShapeType', shapeStrokeColor: 'defaultShapeStrokeColor', shapeStrokeSize: 'defaultShapeStrokeSize', shapePattern: 'defaultShapePattern', shapePatternBg: 'defaultShapePatternBg', shapePatternSize: 'defaultShapePatternSize', shapeWidthPx: 'defaultShapeWidthPx', shapeHeightPx: 'defaultShapeHeightPx', shapePosXPx: 'defaultShapePosXPx', shapePosYPx: 'defaultShapePosYPx', shapeTriangleAngle: 'defaultShapeTriangleAngle', shapePolygonSides: 'defaultShapePolygonSides', effectType: 'defaultEffectType', effectShape: 'defaultEffectShape', effectStrength: 'defaultEffectStrength' };
  const defaults = loadItemDefaults();
  Object.entries(ids).forEach(([key, id]) => { const el = document.getElementById(id); if (el) el.value = defaults[key]; });
  const save = () => { const next = {}; Object.entries(ids).forEach(([key, id]) => { const el = document.getElementById(id); next[key] = el ? el.value : DEFAULT_ITEM_SETTINGS[key]; }); saveItemDefaults({ ...DEFAULT_ITEM_SETTINGS, ...next }); }
  Object.values(ids).forEach(id => document.getElementById(id)?.addEventListener('change', save));
  const unitPairs = [
    ['mediaPosX','mediaPosXPx', () => canvas.width], ['mediaPosY','mediaPosYPx', () => canvas.height],
    ['textPositionX','textPositionXPx', () => canvas.width], ['textPositionY','textPositionYPx', () => canvas.height]
  ];
  unitPairs.forEach(([percentKey, pixelKey, dimension]) => {
    const percentEl = document.getElementById(ids[percentKey]);
    const pixelEl = document.getElementById(ids[pixelKey]);
    if (!percentEl || !pixelEl) return;
    percentEl.addEventListener('change', () => { pixelEl.value = Math.round((Number(percentEl.value) || 0) / 100 * dimension()); save(); });
    pixelEl.addEventListener('change', () => { percentEl.value = Math.round((Number(pixelEl.value) || 0) / Math.max(1, dimension()) * 10000) / 100; save(); });
  });
  document.getElementById('resetItemDefaultsBtn')?.addEventListener('click', () => { const defaults = getDefaultItemSettings(); saveItemDefaults(defaults); Object.entries(ids).forEach(([key,id]) => { const el=document.getElementById(id); if(el) el.value=defaults[key]; }); });
}


function getBundledFontFamily(fontFamilyValue) {
  const value = String(fontFamilyValue || '');
  return Object.keys(BUNDLED_FONT_SAMPLES).find(family => value.includes(family)) || null;
}

function getBundledFontFaceWeight(family, requestedWeight) {
  if (family === 'Noto Sans Mono JP') return 400;
  return Number(requestedWeight || 400) >= 600 ? 700 : 400;
}

function ensureBundledFontFamilyReady(family, requestedWeight = 400) {
  if (!family || !BUNDLED_FONT_SAMPLES[family]) return Promise.resolve(false);
  if (!document.fonts || typeof document.fonts.load !== 'function') return Promise.resolve(false);
  const faceWeight = getBundledFontFaceWeight(family, requestedWeight);
  const cacheKey = `${family}:${faceWeight}`;
  if (!bundledFontLoadPromises.has(cacheKey)) {
    const loadPromise = document.fonts.load(`${faceWeight} 16px \"${family}\"`, BUNDLED_FONT_SAMPLES[family])
      .then(faces => faces.length > 0)
      .catch(error => {
        console.warn(`同梱フォントの読み込みに失敗しました: ${family} (${faceWeight})`, error);
        return false;
      });
    bundledFontLoadPromises.set(cacheKey, loadPromise);
  }
  return bundledFontLoadPromises.get(cacheKey);
}

function ensureBundledFontsReady() {
  const usedFaces = new Map();
  project.clips.filter(clip => clip.type === 'text').forEach(clip => {
    const family = getBundledFontFamily(clip.fontFamily);
    if (!family) return;
    const weight = getBundledFontFaceWeight(family, clip.fontWeight);
    usedFaces.set(`${family}:${weight}`, [family, clip.fontWeight]);
  });
  const bundledPromises = Array.from(usedFaces.values(), ([family, weight]) => ensureBundledFontFamilyReady(family, weight));
  const customFamilies = new Set(project.clips.filter(clip => clip.type === 'text').map(clip => {
    const match = String(clip.fontFamily || '').match(/^\"(.+)\"$/); return match ? match[1] : null;
  }).filter(Boolean));
  const customPromises = Array.from(customFamilies, family => document.fonts.load(`400 16px ${quoteFontFamily(family)}`));
  if (!bundledPromises.length && !customPromises.length) return Promise.resolve(true);
  return Promise.all([...bundledPromises, ...customPromises]).then(results => { if (results.some(Boolean)) renderCanvas(); return results.every(Boolean); });
}

function fitMobilePreviewCanvas() {
  if (!document.body.classList.contains('mobile-mode')) {
    canvas.style.removeProperty('width');
    canvas.style.removeProperty('height');
    canvas.style.removeProperty('aspect-ratio');
    return;
  }
  const container = canvas.closest('.canvas-container');
  if (!container) return;
  const rect = container.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const projectRatio = canvas.width / Math.max(1, canvas.height);
  let width = rect.width;
  let height = width / projectRatio;
  if (height > rect.height) {
    height = rect.height;
    width = height * projectRatio;
  }
  canvas.style.width = `${Math.max(1, Math.floor(width))}px`;
  canvas.style.height = `${Math.max(1, Math.floor(height))}px`;
  canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
  canvas.style.transform = 'none';
}

function setupDeviceModeControls() {
  const modeToggle = document.getElementById('deviceModeToggle');
  const fullscreenToggle = document.getElementById('fullscreenToggle');
  const status = document.getElementById('deviceModeStatus');
  const viewButtons = [...document.querySelectorAll('.mobile-navigation-button')];
  const views = ['timeline', 'assets', 'properties'];
  const headerPositionSelect = document.getElementById('mobilePreviewPositionSelect');
  const settingPositionSelect = document.getElementById('mobilePreviewPositionSetting');
  const storageKey = 'gmmMobileUiSettings';

  const clamp = (value, min, max, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  };
  const loadMobileSettings = () => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) || '{}');
    } catch (_) {
      return {};
    }
  };
  const saveMobileSettings = settings => {
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch (error) { console.warn('スマホ表示設定を保存できませんでした:', error); }
  };
  const mobileSettings = loadMobileSettings();
  let previewPosition = ['top', 'left', 'right'].includes(mobileSettings.previewPosition) ? mobileSettings.previewPosition : 'top';
  let previewTopSize = clamp(mobileSettings.previewTopSize, 25, 65, 38);
  let previewSideSize = clamp(mobileSettings.previewSideSize, 30, 70, 42);
  let buttonHeight = clamp(mobileSettings.buttonHeight, 44, 64, 44);
  let buttonFontSize = clamp(mobileSettings.buttonFontSize, 12, 18, 16);
  let navigationHeight = clamp(mobileSettings.navigationHeight, 48, 72, 58);

  const setPreviewPosition = position => {
    previewPosition = ['top', 'left', 'right'].includes(position) ? position : 'top';
    document.body.classList.remove('mobile-preview-top', 'mobile-preview-left', 'mobile-preview-right');
    document.body.classList.add(`mobile-preview-${previewPosition}`);
    if (headerPositionSelect) headerPositionSelect.value = previewPosition;
    if (settingPositionSelect) settingPositionSelect.value = previewPosition;
  };
  const applyMobileUiSettings = () => {
    document.body.style.setProperty('--mobile-preview-top', `${previewTopSize}%`);
    document.body.style.setProperty('--mobile-preview-side', `${previewSideSize}%`);
    document.body.style.setProperty('--mobile-button-height', `${buttonHeight}px`);
    document.body.style.setProperty('--mobile-button-font-size', `${buttonFontSize}px`);
    document.body.style.setProperty('--mobile-nav-height', `${navigationHeight}px`);
    setPreviewPosition(previewPosition);
  };
  const persistMobileUiSettings = () => {
    saveMobileSettings({
      previewPosition,
      previewTopSize,
      previewSideSize,
      buttonHeight,
      buttonFontSize,
      navigationHeight
    });
  };

  const setView = view => {
    document.body.classList.remove(...views.map(name => `mobile-view-${name}`));
    document.body.classList.add(`mobile-view-${view}`);
    viewButtons.forEach(button => button.setAttribute('aria-selected', String(button.dataset.mobileView === view)));
    requestAnimationFrame(fitMobilePreviewCanvas);
  };

  modeToggle?.addEventListener('click', () => {
    const isMobile = document.body.classList.toggle('mobile-mode');
    modeToggle.setAttribute('aria-pressed', String(isMobile));
    modeToggle.textContent = isMobile ? '🖥 PC表示' : '📱 スマホ表示';
    modeToggle.title = isMobile ? 'PC表示に切り替え' : 'スマートフォン表示に切り替え';
    if (isMobile) {
      applyMobileUiSettings();
      setView('timeline');
      requestAnimationFrame(fitMobilePreviewCanvas);
    } else {
      canvas.style.removeProperty('width');
      canvas.style.removeProperty('height');
      canvas.style.removeProperty('aspect-ratio');
      canvas.style.removeProperty('transform');
    }
    status.textContent = '';
  });

  viewButtons.forEach(button => button.addEventListener('click', () => setView(button.dataset.mobileView)));
  [headerPositionSelect, settingPositionSelect].forEach(select => select?.addEventListener('change', () => {
    setPreviewPosition(select.value);
    persistMobileUiSettings();
  }));

  const bindRangeSetting = (id, valueId, initial, apply) => {
    const input = document.getElementById(id);
    const output = document.getElementById(valueId);
    if (!input) return;
    input.value = String(initial);
    const suffix = id.includes('Font') || id.includes('ButtonHeight') || id.includes('Navigation') ? 'px' : '%';
    if (output) output.textContent = `${initial}${suffix}`;
    input.addEventListener('input', () => {
      const suffix = id.includes('Font') || id.includes('ButtonHeight') || id.includes('Navigation') ? 'px' : '%';
      if (output) output.textContent = `${input.value}${suffix}`;
      apply(Number(input.value));
      persistMobileUiSettings();
    });
  };
  bindRangeSetting('mobilePreviewTopSize', 'mobilePreviewTopSizeValue', previewTopSize, value => { previewTopSize = value; applyMobileUiSettings(); });
  bindRangeSetting('mobilePreviewSideSize', 'mobilePreviewSideSizeValue', previewSideSize, value => { previewSideSize = value; applyMobileUiSettings(); });
  bindRangeSetting('mobileButtonHeight', 'mobileButtonHeightValue', buttonHeight, value => { buttonHeight = value; applyMobileUiSettings(); });
  bindRangeSetting('mobileButtonFontSize', 'mobileButtonFontSizeValue', mobileSettings.buttonFontSize ?? 16, value => { buttonFontSize = value; applyMobileUiSettings(); });
  bindRangeSetting('mobileNavigationHeight', 'mobileNavigationHeightValue', navigationHeight, value => { navigationHeight = value; applyMobileUiSettings(); });

  if (headerPositionSelect) headerPositionSelect.value = previewPosition;
  if (settingPositionSelect) settingPositionSelect.value = previewPosition;
  applyMobileUiSettings();
  window.addEventListener('resize', () => requestAnimationFrame(fitMobilePreviewCanvas));
  if (window.ResizeObserver) {
    const previewContainer = canvas.closest('.canvas-container');
    if (previewContainer) new ResizeObserver(() => requestAnimationFrame(fitMobilePreviewCanvas)).observe(previewContainer);
  }
  document.querySelectorAll('.dropdown-item').forEach(item => item.addEventListener('click', () => {
    item.closest('.dropdown')?.querySelector('.menu-btn')?.blur();
  }));

  const syncFullscreenButton = () => {
    const isFullscreen = Boolean(document.fullscreenElement);
    fullscreenToggle.textContent = isFullscreen ? '⤢ 全画面終了' : '⛶ 全画面';
    fullscreenToggle.title = isFullscreen ? '全画面表示を終了' : 'ブラウザの全画面表示にする';
  };
  fullscreenToggle?.addEventListener('click', async () => {
    status.textContent = '';
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } else {
        status.textContent = 'このブラウザは全画面表示に対応していません。';
      }
    } catch (error) {
      status.textContent = '全画面表示を開始できませんでした。ブラウザの設定をご確認ください。';
      console.warn('全画面表示を切り替えられませんでした:', error);
    }
    syncFullscreenButton();
  });
  document.addEventListener('fullscreenchange', syncFullscreenButton);
}

function init() {
  ensureBundledFontsReady();
  setupDeviceModeControls();
  loadStoredCustomFonts().then(() => { const defaults = loadItemDefaults(); const select = document.getElementById('defaultTextFont'); if (select) select.value = defaults.textFont; });
  setupCustomFontImporter();
  setupItemDefaultSettings();
  setupAnimParamBoxes();
  setupPropertyListeners();
  const savedWidthInput = document.getElementById('projectWidthInput');
  const savedHeightInput = document.getElementById('projectHeightInput');
  const savedFpsInput = document.getElementById('exportFpsSelect');
  if (savedWidthInput) savedWidthInput.value = project.width || 1920;
  if (savedHeightInput) savedHeightInput.value = project.height || 1080;
  if (savedFpsInput) savedFpsInput.value = String(project.fps || 30);
  if (aspectRatioSelect && RESOLUTIONS[project.aspectRatio]) aspectRatioSelect.value = project.aspectRatio;
  canvas.width = project.width || 1920; canvas.height = project.height || 1080;
  recalcProjectDuration();
  updateTimelineScale();
  renderTracksUI();
  renderTimelineClips();
  renderCanvas();
  setupPlayheadDrag();
  setupShortcuts();
  setupFileMenuEvents();
  setupSettingsModal();
  setupTimeInputEvents();
  setupCanvasInteraction();
  setupTimelineDrop();
  setupScrollSync();
  setupSnapToggle();
  setupPanelResizers();
  setupContextMenu();

  deselectBtn.addEventListener('click', () => {
    selectedClipIds.clear();
    updateClipPropsUI();
    renderTimelineClips();
    renderCanvas();
  });

  aspectRatioSelect.addEventListener('change', (e) => {
    saveUndoState();
    const ratio = e.target.value;
    if (ratio === 'custom') { project.aspectRatio = 'custom'; return; }
    project.aspectRatio = ratio;
    const res = RESOLUTIONS[ratio] || RESOLUTIONS['16:9'];
    project.width = res.width;
    project.height = res.height;
    canvas.width = res.width;
    canvas.height = res.height;
    const wi = document.getElementById('projectWidthInput');
    const hi = document.getElementById('projectHeightInput');
    if (wi) wi.value = res.width;
    if (hi) hi.value = res.height;
    renderCanvas();
  });

  const widthInput = document.getElementById('projectWidthInput');
  const heightInput = document.getElementById('projectHeightInput');
  const fpsInput = document.getElementById('exportFpsSelect');
  const applyProjectSize = (changed) => {
    const width = Math.max(1, Math.min(16384, Math.round(Number(widthInput.value) || project.width || 1920)));
    const height = Math.max(1, Math.min(16384, Math.round(Number(heightInput.value) || project.height || 1080)));
    saveUndoState();
    project.width = width; project.height = height; project.aspectRatio = 'custom';
    canvas.width = width; canvas.height = height;
    aspectRatioSelect.value = 'custom';
    renderCanvas();
  };
  widthInput?.addEventListener('change', () => applyProjectSize('width'));
  heightInput?.addEventListener('change', () => applyProjectSize('height'));
  fpsInput?.addEventListener('change', () => {
    project.fps = Math.max(1, Math.min(120, Number(fpsInput.value) || 30));
  });

  previewSpeedSelect.addEventListener('change', (e) => {
    const now = performance.now();
    if (isPlaying) {
      // 変更前の速度で進んだ分を確定してから基準時刻を更新し、
      // 再生速度変更時に再生位置が飛ぶ/戻る問題を防ぐ。
      currentTime = Math.min(project.duration, playStartCurrentTime + ((now - playStartTime) / 1000) * previewPlaybackRate);
      playStartCurrentTime = currentTime;
      playStartTime = now;
      lastPreviewRenderTimestamp = 0;
      lastPreviewSyncTimestamp = 0;
    }
    previewPlaybackRate = parseFloat(e.target.value) || 1.0;
    syncElements();
    updatePlayheadPosition();
    if (!isPlaying) renderCanvas();
  });

  const previewZoomRange = document.getElementById('previewZoomRange');
  const previewZoomVal = document.getElementById('previewZoomVal');
  const applyPreviewZoom = (value) => {
    const val = Math.max(30, Math.min(150, Number(value) || 100));
    previewZoomRange.value = String(val);
    previewZoomVal.textContent = `${val}%`;
    canvas.style.transform = `scale(${val / 100})`;
  };
  previewZoomRange.addEventListener('input', (e) => applyPreviewZoom(e.target.value));
  document.getElementById('previewZoomResetBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    applyPreviewZoom(100);
  });
  applyPreviewZoom(previewZoomRange.value || 100);

  document.getElementById('closeHelpBtn').addEventListener('click', () => {
    document.getElementById('helpModal').style.display = 'none';
  });
  document.getElementById('closeAssetModalBtn').addEventListener('click', () => {
    document.getElementById('assetListModal').style.display = 'none';
    revokeAssetLibraryPreviewUrls();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && document.getElementById('missingAssetsModal')?.style.display === 'flex') closeMissingAssetsModal();
  });
}

// 数値入力上でのホイール操作は、ブラウザ標準の連続増減に任せず、
// フォーカス中の入力欄だけを1ステップずつ変更する。
if (!document.documentElement.dataset.numericWheelBound) {
  document.documentElement.dataset.numericWheelBound = 'true';
  document.addEventListener('wheel', event => {
    const input = event.target.closest('input[type="number"]');
    if (!input || document.activeElement !== input || input.disabled || input.readOnly) return;
    event.preventDefault();
    event.stopPropagation();
    const step = Number(input.step) > 0 ? Number(input.step) : 1;
    const direction = event.deltaY < 0 ? 1 : -1;
    const current = input.value === '' ? 0 : Number(input.value);
    if (!Number.isFinite(current)) return;
    const precision = Math.max(0, (String(step).split('.')[1] || '').length);
    let next = Number((current + direction * step).toFixed(Math.min(8, precision + 2)));
    if (input.min !== '') next = Math.max(Number(input.min), next);
    if (input.max !== '') next = Math.min(Number(input.max), next);
    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, { passive: false, capture: true });
}

function createYMMParamUI(containerId, label, propKey, min, max, step, defaultVal) {
  const parent = document.getElementById(containerId);
  if (!parent) return;

  parent.innerHTML = `
    <div class="ymm-param-box" data-prop="${propKey}">
      <div class="ymm-param-header">
        <span class="ymm-param-label">${label}</span>
        <select class="ymm-param-mode">
          <option value="none">固定</option>
          <option value="linear">直線移動</option>
          <option value="easeInOut">加減速</option>
          <option value="easeIn">イーズイン</option>
          <option value="easeOut">イーズアウト</option>
        </select>
      </div>
      <div class="ymm-param-inputs">
        <input type="number" class="ymm-param-start" min="${min}" max="${propKey === 'volume' ? 1000 : max}" step="${step}" value="${defaultVal}">
        <span class="ymm-arrow" style="display:none;">➔</span>
        <input type="number" class="ymm-param-end" min="${min}" max="${propKey === 'volume' ? 1000 : max}" step="${step}" value="${defaultVal}" style="display:none;">
      </div>
      ${['posX','posY','positionX','positionY','scaleX','scaleY'].includes(propKey) ? `<div class="ymm-pixel-input"><label>${['posX','positionX'].includes(propKey) ? 'X位置' : ['posY','positionY'].includes(propKey) ? 'Y位置' : propKey === 'scaleX' ? '幅' : '高さ'} (px)</label><input type="number" class="ymm-param-pixel" min="-100000" max="100000" step="1"></div>` : ''}
      <div class="ymm-easing-control" style="display:none;">
        <label>加減速の強さ <output class="ymm-easing-output">3</output></label>
        <input type="range" class="ymm-param-easing" min="1" max="8" step="0.25" value="3">
      </div>
      ${propKey === 'volume' ? `<input type="range" class="ymm-volume-slider-start" min="0" max="500" step="1" value="${defaultVal}" aria-label="音量スライダー">` : ''}
    </div>
  `;

  const modeSelect = parent.querySelector('.ymm-param-mode');
  const startInput = parent.querySelector('.ymm-param-start');
  const endInput = parent.querySelector('.ymm-param-end');
  const arrow = parent.querySelector('.ymm-arrow');
  const volumeSlider = parent.querySelector('.ymm-volume-slider-start');
  const easingInput = parent.querySelector('.ymm-param-easing');
  const easingWrap = parent.querySelector('.ymm-easing-control');
  const easingOutput = parent.querySelector('.ymm-easing-output');

  const updateAnimState = (commit = false) => {
    if (selectedClipIds.size === 0) return;
    if (startInput.value === '' || (modeSelect.value !== 'none' && endInput.value === '')) return;
    const selectedClips = project.clips.filter(c => selectedClipIds.has(c.id));
    if (!selectedClips.length) return;
    const mode = modeSelect.value;
    const limit = propKey === 'volume' ? 1000 : max;
    const isCoordinate = ['posX', 'posY', 'positionX', 'positionY'].includes(propKey);
    const normalizeValue = value => {
      // 編集中は入力値をそのままモデルへ反映し、確定時だけ範囲補正する。
      const bounded = commit ? Math.min(limit, Math.max(min, Number.isFinite(value) ? value : 0)) : value;
      return isCoordinate && commit ? Math.round(bounded * 10) / 10 : bounded;
    };
    const parsedStart = parseFloat(startInput.value);
    const parsedEnd = modeSelect.value === 'none' ? parsedStart : parseFloat(endInput.value);
    if (!Number.isFinite(parsedStart) || !Number.isFinite(parsedEnd)) return;
    const sVal = normalizeValue(parsedStart);
    const eVal = normalizeValue(parsedEnd);
    const easing = Math.max(1, Math.min(8, Number(easingInput?.value) || 3));
    if (easingOutput) easingOutput.value = easing.toFixed(2).replace(/\.?0+$/, '');
    // 入力中はカーソル位置と入力文字列を維持し、確定時だけ範囲内へ丸める。
    if (commit) { startInput.value = sVal; if (modeSelect.value !== 'none') endInput.value = eVal; }
    if (volumeSlider) volumeSlider.value = Math.min(500, Math.max(0, sVal));

    const clip = selectedClips[0];
    const playbackDurationById = new Map();
    const validTargets = [];
    selectedClips.forEach(target => {
      if (propKey !== 'playbackRate' || !['video', 'audio'].includes(target.type)) {
        validTargets.push(target);
        return;
      }
      let nextDuration = target.duration;
      const source = assets[target.assetId];
      if (source && Number.isFinite(source.duration) && source.duration > 0) {
        const averageRate = getAveragePlaybackRate({ ...target, anim: { ...(target.anim || {}), playbackRate: { mode, start: sVal, end: eVal, easing } } });
        const sourceStart = Math.max(0, Number(target.sourceOffset) || 0);
        const sourceEnd = Number.isFinite(Number(target.sourceEnd)) ? Math.min(source.duration, Number(target.sourceEnd)) : source.duration;
        nextDuration = Math.max(0.001, (sourceEnd - sourceStart) / Math.max(0.01, averageRate));
      }
      // 再生速度に応じて、素材の残り使用可能時間からアイテム長を再計算する。
      // 速度変更で後続アイテムと重なる場合も、速度とアイテム長の整合性を優先して反映する。
      if (Number.isFinite(nextDuration) && nextDuration > 0) {
        playbackDurationById.set(target.id, nextDuration);
      }
      validTargets.push(target);
    });
    if (!validTargets.length) {
      // 入力途中の一時値で重なりが発生しても、編集中の文字列は保持する。
      if (commit) syncYMMParamUI(containerId, propKey, clip);
      return;
    }

    const undoControl = [startInput, endInput, modeSelect, easingInput, volumeSlider].find(control => control && control === document.activeElement) || startInput;
    if (undoControl.dataset.undoSaved !== 'true') { saveUndoState(); undoControl.dataset.undoSaved = 'true'; }
    validTargets.forEach(target => {
      target.anim = target.anim || {};
      target.anim[propKey] = { mode, start: sVal, end: eVal, easing };
      target[propKey] = sVal;
      if (propKey === 'playbackRate' && playbackDurationById.has(target.id)) target.duration = playbackDurationById.get(target.id);
    });

    arrow.style.display = mode === 'none' ? 'none' : 'inline';
    endInput.style.display = mode === 'none' ? 'none' : 'inline-block';
    if (easingWrap) easingWrap.style.display = ['easeIn', 'easeOut', 'easeInOut'].includes(mode) ? 'block' : 'none';
    if (propKey === 'volume' && selectedClips.length === 1) {
      const mirrorId = containerId === 'param_volume' ? 'param_volume_basic' : 'param_volume';
      syncYMMParamUI(mirrorId, 'volume', clip);
    }

    if (propKey === 'playbackRate') {
      recalcProjectDuration();
      updateTimelineScale();
      renderTimelineClips();
      // プロパティパネル全体の再生成は、別の入力欄へ移動した直後にも
      // フォーカスを奪うため行わない。必要なタイムライン情報だけ更新する。
    }
    schedulePreviewRender();
  };

  [modeSelect, startInput, endInput, easingInput, volumeSlider].filter(Boolean).forEach(control => {
    control.addEventListener('focus', () => { control.dataset.undoSaved = 'false'; });
  });
  modeSelect.addEventListener('change', () => updateAnimState(true));
  startInput.addEventListener('input', () => updateAnimState(false));
  endInput.addEventListener('input', () => updateAnimState(false));
  const commitParamInput = (input, event) => {
    if (event?.key === 'Enter') event.preventDefault();
    // Enter時にblur()を呼ぶと、blur/change/keydownで確定処理が重複するため、
    // ここでは確定処理を1回だけ実行し、フォーカスは維持する。
    updateAnimState(true);
  };
  startInput.addEventListener('keydown', event => { if (event.key === 'Enter') commitParamInput(startInput, event); });
  endInput.addEventListener('keydown', event => { if (event.key === 'Enter') commitParamInput(endInput, event); });
  startInput.addEventListener('change', () => updateAnimState(true));
  endInput.addEventListener('change', () => updateAnimState(true));
  startInput.addEventListener('blur', () => updateAnimState(true));
  endInput.addEventListener('blur', () => updateAnimState(true));
  easingInput?.addEventListener('input', () => updateAnimState(false));
  if (volumeSlider) volumeSlider.addEventListener('pointerdown', () => { volumeSlider.dataset.undoSaved = 'false'; });
  if (volumeSlider) volumeSlider.addEventListener('input', () => {
    startInput.value = volumeSlider.value;
    updateAnimState(false);
  });
  const pixelInput = parent.querySelector('.ymm-param-pixel');
  if (pixelInput) pixelInput.addEventListener('change', () => {
    if (!selectedClipIds.size) return;
    const px = Number(pixelInput.value);
    if (!Number.isFinite(px)) return;
    const dimension = ['posX','positionX','scaleX'].includes(propKey) ? canvas.width : canvas.height;
    const converted = (px / Math.max(1, dimension)) * 100;
    const targets = project.clips.filter(item => selectedClipIds.has(item.id));
    if (!targets.length) return;
    saveUndoState();
    targets.forEach(item => {
      item.anim = item.anim || {};
      item.anim[propKey] = { mode: 'none', start: converted, end: converted, easing: 3 };
      item[propKey] = converted;
    });
    startInput.value = converted;
    endInput.value = converted;
    modeSelect.value = 'none';
    arrow.style.display = 'none'; endInput.style.display = 'none';
    renderCanvas();
    if (selectedClipIds.size === 1) syncYMMParamUI(containerId, propKey, targets[0]);
  });
}


function calculateAverageAbsolutePlaybackRate(startPercent, endPercent, mode = 'none', easingValue = 3) {
  const start = Number(startPercent) / 100;
  const end = Number(endPercent) / 100;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 1;
  if (!mode || mode === 'none') return Math.max(0.01, Math.abs(start));
  const easing = Math.max(1, Math.min(8, Number(easingValue) || 3));
  const steps = 64;
  let total = 0;
  let previous = Math.abs(start);
  for (let i = 1; i <= steps; i++) {
    const progress = i / steps;
    let eased = progress;
    if (mode === 'easeIn') eased = Math.pow(progress, easing);
    else if (mode === 'easeOut') eased = 1 - Math.pow(1 - progress, easing);
    else if (mode === 'easeInOut') eased = progress < 0.5 ? 0.5 * Math.pow(progress * 2, easing) : 1 - 0.5 * Math.pow((1 - progress) * 2, easing);
    const value = Math.abs(start + (end - start) * eased);
    total += (previous + value) * 0.5 / steps;
    previous = value;
  }
  return Math.max(0.01, total);
}

function getLinkedPitchRate(clip, time = currentTime) {
  const effect = (Array.isArray(clip?.audioEffects) ? clip.audioEffects : []).find(item => item?.type === 'pitch' && item.enabled !== false && item.mode === 'linked');
  if (!effect) return 1;
  const semitones = getEffectAnimVal(effect, 'semitones', clip, Number(effect.semitones) || 0, time);
  return Math.pow(2, Math.max(-24, Math.min(24, Number(semitones) || 0)) / 12);
}

function getAveragePlaybackRate(clip) {
  const anim = clip && clip.anim && clip.anim.playbackRate;
  const start = anim && anim.start !== undefined ? anim.start : (clip && clip.playbackRate !== undefined ? clip.playbackRate : 100);
  const end = anim && anim.end !== undefined ? anim.end : start;
  const hasLinkedPitch = (Array.isArray(clip?.audioEffects) ? clip.audioEffects : []).some(item => item?.type === 'pitch' && item.enabled !== false && item.mode === 'linked');
  if (!hasLinkedPitch) return calculateAverageAbsolutePlaybackRate(start, end, anim?.mode || 'none', anim?.easing);
  const duration = Math.max(0.001, Number(clip.duration) || 1);
  const steps = Math.max(16, Math.min(96, Math.ceil(duration * 12)));
  let total = 0;
  for (let i = 0; i <= steps; i++) {
    const time = clip.start + duration * i / steps;
    total += Math.abs(getClipPlaybackRate(clip, time) * getLinkedPitchRate(clip, time));
  }
  return Math.max(0.01, total / (steps + 1));
}

function getAverageAbsoluteBasePlaybackRate(clip, start = clip?.start || 0, end = (clip?.start || 0) + (clip?.duration || 1)) {
  const span = Math.max(0.001, end - start);
  const steps = Math.max(4, Math.min(64, Math.ceil(span * 8)));
  let total = 0;
  for (let i = 0; i <= steps; i++) {
    const time = start + span * i / steps;
    total += Math.abs(getClipPlaybackRate(clip, time));
  }
  return Math.max(0.01, total / (steps + 1));
}

function recalculateClipDurationForRateAndPitch(clip) {
  const asset = assets[clip?.assetId];
  if (!asset || !Number.isFinite(asset.duration) || asset.duration <= 0) return false;
  const sourceStart = Math.max(0, Number(clip.sourceOffset) || 0);
  const sourceEnd = Number.isFinite(Number(clip.sourceEnd)) ? Math.min(asset.duration, Number(clip.sourceEnd)) : asset.duration;
  const available = Math.max(0.001, sourceEnd - sourceStart);
  const nextDuration = Math.max(0.001, available / Math.max(0.01, getAveragePlaybackRate(clip)));
  if (Math.abs(nextDuration - clip.duration) < 0.001) return false;
  // 再生速度・連動ピッチによる長さ変更は、後続アイテムとの重なりを理由に拒否しない。
  clip.duration = nextDuration;
  return true;
}

function getClipPlaybackRate(clip, time = currentTime) {
  const anim = clip?.anim?.playbackRate;
  const base = Number(anim?.start ?? clip?.playbackRate ?? 100);
  let value = base;
  if (anim && (anim.mode || 'none') !== 'none') {
    const end = Number(anim.end ?? base);
    const progress = Math.max(0, Math.min(1, (time - clip.start) / Math.max(0.001, clip.duration)));
    const easing = Math.max(1, Math.min(8, Number(anim.easing) || 3));
    let eased = progress;
    if (anim.mode === 'easeIn') eased = Math.pow(progress, easing);
    else if (anim.mode === 'easeOut') eased = 1 - Math.pow(1 - progress, easing);
    else if (anim.mode === 'easeInOut') eased = progress < 0.5 ? 0.5 * Math.pow(progress * 2, easing) : 1 - 0.5 * Math.pow((1 - progress) * 2, easing);
    value = base + (end - base) * eased;
  }
  value /= 100;
  return !Number.isFinite(value) || Math.abs(value) < 0.0001 ? 0.01 : value;
}

function integrateClipPlaybackRate(clip, time) {
  const end = Math.max(clip.start, Math.min(clip.start + clip.duration, time));
  if (end <= clip.start) return 0;
  const anim = clip?.anim?.playbackRate;
  const effectiveRateAt = time => getClipPlaybackRate(clip, time) * getLinkedPitchRate(clip, time);
  if (!anim || (anim.mode || 'none') === 'none') return (end - clip.start) * effectiveRateAt(clip.start);
  const steps = Math.max(4, Math.min(48, Math.ceil((end - clip.start) * 8)));
  const step = (end - clip.start) / steps;
  let total = 0;
  let previous = effectiveRateAt(clip.start);
  for (let i = 1; i <= steps; i++) {
    const next = effectiveRateAt(clip.start + step * i);
    total += (previous + next) * 0.5 * step;
    previous = next;
  }
  return total;
}

function getClipSourceTime(clip, time = currentTime, sourceDuration = null) {
  const offset = Math.max(0, Number(clip.sourceOffset) || 0);
  const initialRate = getClipPlaybackRate(clip, clip.start);
  const elapsedDelta = integrateClipPlaybackRate(clip, time);
  let sourceStart = offset;
  if (initialRate < 0 && clip.anim?.playbackRate && (clip.anim.playbackRate.mode || 'none') !== 'none') {
    // 逆方向から始まる速度アニメーションでは、後半に正方向へ戻る場合も考慮し、
    // クリップ内で最も低くなる累積位置を下限へ合わせる。
    let minimumDelta = 0;
    const steps = 32;
    for (let i = 1; i <= steps; i++) {
      minimumDelta = Math.min(minimumDelta, integrateClipPlaybackRate(clip, clip.start + clip.duration * i / steps));
    }
    sourceStart = offset - minimumDelta;
  } else if (initialRate < 0) {
    sourceStart = offset + Math.abs(integrateClipPlaybackRate(clip, clip.start + clip.duration));
  }
  const assetEnd = sourceDuration !== null && Number.isFinite(sourceDuration) ? sourceDuration : Infinity;
  const clipEnd = Number.isFinite(Number(clip.sourceEnd)) ? Number(clip.sourceEnd) : assetEnd;
  const maxSource = Math.min(assetEnd, clipEnd);
  return Math.max(offset, Math.min(maxSource, sourceStart + elapsedDelta));
}

function stopReversePreviewAudio(asset) {
  if (!asset?.reversePreviewSource) return;
  try { asset.reversePreviewSource.stop(); } catch (_) {}
  try { asset.reversePreviewSource.disconnect(); } catch (_) {}
  asset.reversePreviewSource = null;
  asset.reversePreviewState = null;
}

function getReverseAudioCacheKey(clip) {
  return JSON.stringify({
    clipId: clip.id, sourceOffset: Number(clip.sourceOffset) || 0, duration: clip.duration,
    playbackRate: clip.anim?.playbackRate || clip.playbackRate || 100
  });
}

async function ensureReversedAudioBuffer(asset, clip) {
  if (!asset || !asset.blob || !clip) throw new Error('音声素材またはクリップがありません。');
  if (!globalAudioCtx) globalAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const cacheKey = getReverseAudioCacheKey(clip);
  if (asset.reverseAudioBuffer && asset.reverseAudioBufferKey === cacheKey) return asset.reverseAudioBuffer;
  asset.reverseAudioBuffer = null;
  asset.reverseAudioBufferKey = null;
  if (!asset.audioBuffer) {
    const bytes = await asset.blob.arrayBuffer();
    asset.audioBuffer = await globalAudioCtx.decodeAudioData(bytes);
  }
  const sourceBuffer = asset.audioBuffer;
  let rangeStart = Infinity, rangeEnd = -Infinity;
  const samples = 32;
  for (let i = 0; i <= samples; i++) {
    const sampleTime = clip.start + clip.duration * i / samples;
    const sourceTime = getClipSourceTime(clip, sampleTime, sourceBuffer.duration);
    rangeStart = Math.min(rangeStart, sourceTime);
    rangeEnd = Math.max(rangeEnd, sourceTime);
  }
  rangeStart = Math.max(0, Math.min(sourceBuffer.duration - 0.001, rangeStart));
  rangeEnd = Math.max(rangeStart + 0.001, Math.min(sourceBuffer.duration, rangeEnd));
  asset.reverseAudioBuffer = createReversedAudioSlice(globalAudioCtx, sourceBuffer, rangeStart, rangeEnd);
  asset.reverseAudioBufferStart = rangeStart;
  asset.reverseAudioBufferEnd = rangeEnd;
  asset.reverseAudioBufferKey = cacheKey;
  // 反転用の区間バッファを作成した後は、素材全体のデコード済みPCMを保持しない。
  asset.audioBuffer = null;
  return asset.reverseAudioBuffer;
}

function stopPitchPreviewAudio(asset, releaseBuffer = false) {
  if (!asset) return;
  if (asset.pitchPreviewSource) {
    try { asset.pitchPreviewSource.stop(); } catch (_) {}
    try { asset.pitchPreviewSource.disconnect(); } catch (_) {}
  }
  asset.pitchPreviewSource = null;
  asset.pitchPreviewState = null;
  if (releaseBuffer) {
    asset.pitchPreviewBuffer = null;
    asset.pitchPreviewBufferKey = null;
  }
}

function getPitchPreviewCacheKey(clip, pitchEffect) {
  return JSON.stringify({ clipId: clip.id, sourceOffset: Number(clip.sourceOffset) || 0, duration: clip.duration,
    playbackRate: clip.anim?.playbackRate || clip.playbackRate || 100, previewPlaybackRate,
    semitones: Number(pitchEffect?.semitones) || 0, effectAnim: pitchEffect?.anim || null, mode: pitchEffect?.mode || 'preserve' });
}

async function ensurePitchPreviewBuffer(asset, clip, pitchEffect) {
  if (!asset?.blob || !clip) throw new Error('音程変更に必要な素材がありません。');
  if (!globalAudioCtx) globalAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const cacheKey = getPitchPreviewCacheKey(clip, pitchEffect);
  if (asset.pitchPreviewBuffer && asset.pitchPreviewBufferKey === cacheKey) return asset.pitchPreviewBuffer;
  if (!asset.audioBuffer) asset.audioBuffer = await globalAudioCtx.decodeAudioData(await asset.blob.arrayBuffer());
  const sourceBuffer = asset.audioBuffer;
  const startsReverse = getClipPlaybackRate(clip, clip.start) < 0;

  // 低メモリ書き出しと同じ1秒タイムライン区間でピッチ補正を行う。
  // 旧実装はクリップ全体の平均速度と先頭の音程値だけで1本のバッファを作っていたため、
  // 速度・音程のアニメーション中にプレビューと書き出しで補正量がずれていた。
  const segments = [];
  const clipEnd = clip.start + clip.duration;
  const pushSegment = (start, end) => {
    if (end - start <= 0.00001) return;
    const mid = (start + end) / 2;
    const rate = getClipPlaybackRate(clip, mid);
    const sourceA = getClipSourceTime(clip, start, sourceBuffer.duration);
    const sourceB = getClipSourceTime(clip, end, sourceBuffer.duration);
    const startFrame = Math.max(0, Math.min(sourceBuffer.length - 1, Math.floor(Math.min(sourceA, sourceB) * sourceBuffer.sampleRate)));
    const endFrame = Math.max(startFrame + 1, Math.min(sourceBuffer.length, Math.ceil(Math.max(sourceA, sourceB) * sourceBuffer.sampleRate)));
    segments.push({ start, end, mid, rate, sourceA, sourceB, frames: endFrame - startFrame });
  };
  for (let t = clip.start; t < clipEnd - 0.00001;) {
    const next = Math.min(clipEnd, t + 1);
    const rateA = getClipPlaybackRate(clip, t);
    const rateB = getClipPlaybackRate(clip, Math.max(t, next - 0.00001));
    if (rateA * rateB < 0) {
      let low = t, high = next;
      const sign = Math.sign(rateA);
      for (let i = 0; i < 24; i++) {
        const middle = (low + high) / 2;
        if (Math.sign(getClipPlaybackRate(clip, middle)) === sign) low = middle;
        else high = middle;
      }
      const crossing = (low + high) / 2;
      pushSegment(t, crossing);
      pushSegment(crossing, next);
    } else pushSegment(t, next);
    t = next;
  }
  if (!segments.length) throw new Error('音程変更の対象区間を作成できませんでした。');

  const minFrames = Math.min(...segments.map(segment => segment.frames));
  const boundaryFadeFrames = segments.length > 1 ? Math.min(96, Math.floor(minFrames / 2)) : 0; // 2ms
  // 区間を重ねて短縮せず、各境界の前後を短くフェードしてタイムライン長を保持する。
  const totalFrames = Math.max(1, segments.reduce((sum, segment) => sum + segment.frames, 0));
  const output = globalAudioCtx.createBuffer(sourceBuffer.numberOfChannels, totalFrames, sourceBuffer.sampleRate);
  const outputChannels = Array.from({ length: output.numberOfChannels }, (_, channel) => output.getChannelData(channel));
  let writePosition = 0;

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    let part = segment.rate < 0
      ? createReversedAudioSlice(globalAudioCtx, sourceBuffer, Math.min(segment.sourceA, segment.sourceB), Math.max(segment.sourceA, segment.sourceB))
      : createAudioSlice(globalAudioCtx, sourceBuffer, Math.min(segment.sourceA, segment.sourceB), Math.max(segment.sourceA, segment.sourceB));
    const averageRate = getAverageAbsoluteBasePlaybackRate(clip, segment.start, segment.end) * Math.max(0.01, previewPlaybackRate);
    const speedCompensation = -12 * Math.log2(Math.max(0.01, averageRate));
    const effectSemitones = (pitchEffect?.mode || 'preserve') === 'preserve'
      ? getEffectAnimVal(pitchEffect, 'semitones', clip, 0, segment.mid) : 0;
    const correctionSemitones = Math.max(-36, Math.min(36, speedCompensation + effectSemitones));
    if (Math.abs(correctionSemitones) > 0.001) part = pitchShiftAudioBuffer(globalAudioCtx, part, correctionSemitones);

    const partFrames = Math.min(segment.frames, part.length);
    const sourceChannels = Array.from({ length: part.numberOfChannels }, (_, channel) => part.getChannelData(channel));
    for (let channel = 0; channel < output.numberOfChannels; channel++) {
      const src = sourceChannels[Math.min(channel, sourceChannels.length - 1)];
      const dst = outputChannels[channel];
      dst.set(src.subarray(0, partFrames), writePosition);
      if (boundaryFadeFrames > 0 && index > 0) {
        for (let i = 0; i < Math.min(boundaryFadeFrames, partFrames); i++) dst[writePosition + i] *= (i + 1) / boundaryFadeFrames;
      }
      if (boundaryFadeFrames > 0 && index < segments.length - 1) {
        const fadeStart = Math.max(0, partFrames - boundaryFadeFrames);
        for (let i = fadeStart; i < partFrames; i++) dst[writePosition + i] *= (partFrames - i - 1) / Math.max(1, partFrames - fadeStart);
      }
    }
    writePosition += partFrames;
    // 長いクリップでも一度に多数の加工用AudioBufferを保持しない。
    part = null;
    if (index % 8 === 7) await new Promise(resolve => setTimeout(resolve, 0));
  }

  asset.pitchPreviewBuffer = output;
  asset.pitchPreviewBufferKey = cacheKey;
  asset.pitchPreviewBufferReverse = startsReverse;
  asset.audioBuffer = null;
  return output;
}

function syncPitchPreviewAudio(asset, clip, rate, pitchEffect) {
  if (!isPlaying || !asset?.gainNode || !globalAudioCtx) {
    stopPitchPreviewAudio(asset, true);
    return;
  }
  const cacheKey = getPitchPreviewCacheKey(clip, pitchEffect);
  if (asset.pitchPreviewBuffer && asset.pitchPreviewBufferKey !== cacheKey) stopPitchPreviewAudio(asset, true);
  if (!asset.pitchPreviewBuffer) {
    if (!asset.pitchPreviewLoading) {
      asset.pitchPreviewLoading = ensurePitchPreviewBuffer(asset, clip, pitchEffect).then(() => {
        asset.pitchPreviewLoading = null;
        if (isPlaying) syncElements();
      }).catch(error => {
        asset.pitchPreviewLoading = null;
        stopPitchPreviewAudio(asset, true);
        console.warn('音程変更プレビューの準備に失敗しました:', error);
      });
    }
    return;
  }
  const expectedTimeline = asset.pitchPreviewState
    ? asset.pitchPreviewState.timelineStart + (globalAudioCtx.currentTime - asset.pitchPreviewState.contextStart) * previewPlaybackRate
    : NaN;
  const mustRestart = !asset.pitchPreviewSource || asset.pitchPreviewState?.clipId !== clip.id ||
    !Number.isFinite(expectedTimeline) || Math.abs(expectedTimeline - currentTime) > 0.22;
  const linkedSemitones = pitchEffect ? getEffectAnimVal(pitchEffect, 'semitones', clip, 0) : 0;
  const linkedFactor = (pitchEffect?.mode || 'preserve') === 'linked'
    ? Math.pow(2, Math.max(-24, Math.min(24, linkedSemitones)) / 12) : 1;
  const playback = Math.max(0.01, Math.abs(rate) * Math.max(0.01, previewPlaybackRate) * linkedFactor);
  if (mustRestart) {
    stopPitchPreviewAudio(asset, false);
    const source = globalAudioCtx.createBufferSource();
    source.buffer = asset.pitchPreviewBuffer;
    source.playbackRate.value = playback;
    source.connect(asset.gainNode);
    const elapsed = Math.abs(integrateClipPlaybackRate(clip, currentTime));
    const offset = Math.max(0, Math.min(source.buffer.duration - 0.001, elapsed));
    source.onended = () => { if (asset.pitchPreviewSource === source) { asset.pitchPreviewSource = null; asset.pitchPreviewState = null; } };
    source.start(0, offset);
    asset.pitchPreviewSource = source;
    asset.pitchPreviewState = { clipId: clip.id, contextStart: globalAudioCtx.currentTime, timelineStart: currentTime };
  } else {
    asset.pitchPreviewSource.playbackRate.setTargetAtTime(playback, globalAudioCtx.currentTime, 0.02);
  }
}

function syncReversePreviewAudio(asset, clip, rate) {
  if (!isPlaying || !asset?.gainNode || !globalAudioCtx) {
    stopReversePreviewAudio(asset);
    if (!isPlaying && asset) { asset.reverseAudioBuffer = null; asset.reverseAudioBufferKey = null; asset.audioBuffer = null; }
    return;
  }
  const cacheKey = getReverseAudioCacheKey(clip);
  if (asset.reverseAudioBuffer && asset.reverseAudioBufferKey !== cacheKey) {
    stopReversePreviewAudio(asset);
    asset.reverseAudioBuffer = null;
    asset.reverseAudioBufferKey = null;
  }
  const reversed = asset.reverseAudioBuffer;
  if (!reversed) {
    if (!asset.reverseAudioLoading) {
      asset.reverseAudioLoading = ensureReversedAudioBuffer(asset, clip).then(() => {
        asset.reverseAudioLoading = null;
        if (isPlaying) syncElements();
        else { asset.reverseAudioBuffer = null; asset.reverseAudioBufferKey = null; asset.audioBuffer = null; }
      }).catch(error => {
        asset.reverseAudioLoading = null;
        asset.reverseAudioBuffer = null;
        asset.reverseAudioBufferKey = null;
        asset.audioBuffer = null;
        console.warn('逆再生音声の準備に失敗しました:', error);
      });
    }
    return;
  }
  const expectedTimeline = asset.reversePreviewState
    ? asset.reversePreviewState.timelineStart + (globalAudioCtx.currentTime - asset.reversePreviewState.contextStart) * previewPlaybackRate
    : NaN;
  const mustRestart = !asset.reversePreviewSource || asset.reversePreviewState?.clipId !== clip.id ||
    !Number.isFinite(expectedTimeline) || Math.abs(expectedTimeline - currentTime) > 0.22 ||
    asset.reversePreviewState?.direction !== Math.sign(rate);
  if (mustRestart) {
    stopReversePreviewAudio(asset);
    const source = globalAudioCtx.createBufferSource();
    source.buffer = reversed;
    source.playbackRate.value = Math.max(0.01, Math.abs(rate) * Math.max(0.01, previewPlaybackRate));
    source.connect(asset.gainNode);
    const reversedOffset = Math.max(0, asset.reverseAudioBufferEnd - getClipSourceTime(clip, currentTime, asset.reverseAudioBufferEnd));
    source.onended = () => {
      if (asset.reversePreviewSource === source) {
        asset.reversePreviewSource = null;
        asset.reversePreviewState = null;
      }
    };
    source.start(0, Math.min(reversed.duration - 0.001, reversedOffset));
    asset.reversePreviewSource = source;
    asset.reversePreviewState = { clipId: clip.id, contextStart: globalAudioCtx.currentTime, timelineStart: currentTime, direction: Math.sign(rate) };
  } else {
    asset.reversePreviewSource.playbackRate.setTargetAtTime(Math.max(0.01, Math.abs(rate) * Math.max(0.01, previewPlaybackRate)), globalAudioCtx.currentTime, 0.02);
  }
}

function syncYMMParamUI(containerId, propKey, clip) {
  const parent = document.getElementById(containerId);
  if (!parent) return;

  const modeSelect = parent.querySelector('.ymm-param-mode');
  const startInput = parent.querySelector('.ymm-param-start');
  const endInput = parent.querySelector('.ymm-param-end');
  const arrow = parent.querySelector('.ymm-arrow');
  const easingInput = parent.querySelector('.ymm-param-easing');
  const easingWrap = parent.querySelector('.ymm-easing-control');
  const easingOutput = parent.querySelector('.ymm-easing-output');
  if (!modeSelect) return;

  const anim = (clip.anim && clip.anim[propKey]) ? clip.anim[propKey] : {
    mode: 'none',
    start: clip[propKey] !== undefined ? clip[propKey] : 0,
    end: clip[propKey] !== undefined ? clip[propKey] : 0
  };

  modeSelect.value = anim.mode || 'none';
  const isCoordinate = ['posX', 'posY', 'positionX', 'positionY'].includes(propKey);
  const displayValue = value => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 0;
    return isCoordinate ? Math.round(numeric * 10) / 10 : numeric;
  };
  startInput.value = displayValue(anim.start !== undefined ? anim.start : 0);
  endInput.value = displayValue(anim.end !== undefined ? anim.end : 0);
  const pixelInput = parent.querySelector('.ymm-param-pixel');
  if (pixelInput) {
    const dimension = ['posX','positionX','scaleX'].includes(propKey) ? canvas.width : canvas.height;
    pixelInput.value = Math.round((Number(anim.start !== undefined ? anim.start : clip[propKey] || 0) / 100) * dimension);
  }
  if (easingInput) easingInput.value = String(Math.max(1, Math.min(8, Number(anim.easing) || 3)));
  if (easingOutput && easingInput) easingOutput.value = Number(easingInput.value).toFixed(2).replace(/\.?0+$/, '');
  if (easingWrap) easingWrap.style.display = ['easeIn', 'easeOut', 'easeInOut'].includes(anim.mode) ? 'block' : 'none';
  const volumeSlider = parent.querySelector('.ymm-volume-slider-start');
  if (volumeSlider) volumeSlider.value = Math.min(500, Math.max(0, Number(startInput.value) || 0));

  arrow.style.display = anim.mode === 'none' ? 'none' : 'inline';
  endInput.style.display = anim.mode === 'none' ? 'none' : 'inline-block';
}

async function generateWaveform(audioElement, width = 300, height = 50) {
  if (!audioElement) return null;
  
  try {
    let audioBuffer = null;
    const asset = Object.values(assets).find(a => a.element === audioElement);
    
    if (asset && asset.blob) {
      const arrayBuffer = await asset.blob.arrayBuffer();
      const offlineCtx = new OfflineAudioContext(1, 44100, 44100);
      audioBuffer = await offlineCtx.decodeAudioData(arrayBuffer);
    } else {
      const response = await fetch(audioElement.src);
      const arrayBuffer = await response.arrayBuffer();
      const offlineCtx = new OfflineAudioContext(1, 44100, 44100);
      audioBuffer = await offlineCtx.decodeAudioData(arrayBuffer);
    }

    if (!audioBuffer) return null;

    const channelData = audioBuffer.getChannelData(0);
    const samples = width; 
    const blockSize = Math.floor(channelData.length / samples);
    if (blockSize <= 0) return null;

    const filteredData = [];
    for (let i = 0; i < samples; i++) {
      const blockStart = blockSize * i;
      let sum = 0;
      for (let j = 0; j < blockSize; j++) {
        sum += Math.abs(channelData[blockStart + j] || 0);
      }
      filteredData.push(sum / blockSize);
    }
    
    const maxVal = Math.max(...filteredData) || 1;
    const multiplier = Math.pow(maxVal, -1);
    const normalizedData = filteredData.map(n => n * multiplier);
    
    const waveCanvas = document.createElement('canvas');
    waveCanvas.width = width;
    waveCanvas.height = height;
    const ctx = waveCanvas.getContext('2d');
    
    ctx.fillStyle = '#2d6a4f';
    ctx.strokeStyle = '#2d6a4f';
    ctx.lineWidth = 1;
    
    ctx.beginPath();
    const sliceWidth = width / normalizedData.length;
    let x = 0;
    
    for (let i = 0; i < normalizedData.length; i++) {
      const v = normalizedData[i];
      const y = (1 - v) * height / 2;
      
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
      x += sliceWidth;
    }
    
    ctx.lineTo(width, height / 2);
    ctx.stroke();
    
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.globalAlpha = 0.3;
    ctx.fill();
    
    return waveCanvas.toDataURL();
  } catch (error) {
    console.warn("波形生成スキップ:", error);
    return null;
  }
}

function setupAnimParamBoxes() {
  createYMMParamUI('param_playbackRate', '再生速度 (%)（負の値で逆再生）', 'playbackRate', -1000, 1000, 5, 100);
  createYMMParamUI('param_posX', 'X位置 (%)', 'posX', -10000, 10000, 1, 50);
  createYMMParamUI('param_posY', 'Y位置 (%)', 'posY', -10000, 10000, 1, 50);
  createYMMParamUI('param_scale', '拡大率 (%)', 'scale', 1, 2000, 1, 100);
  createYMMParamUI('param_rotation', '回転 (度)', 'rotation', -36000, 36000, 1, 0);
  createYMMParamUI('param_opacity', '不透明度 (%)', 'opacity', 0, 100, 1, 100);

  createYMMParamUI('param_volume', '音量 (%)', 'volume', 0, 500, 1, 100);
  createYMMParamUI('param_volume_basic', '音量 (%)', 'volume', 0, 500, 1, 100);

  createYMMParamUI('param_textPosX', 'X位置 (%)', 'positionX', -10000, 10000, 1, 50);
  createYMMParamUI('param_textPosY', 'Y位置 (%)', 'positionY', -10000, 10000, 1, 85);
  createYMMParamUI('param_fontSize', 'サイズ (px)', 'fontSize', 10, 2000, 1, 60);
  createYMMParamUI('param_textRotation', '回転 (度)', 'rotation', -36000, 36000, 1, 0);
  createYMMParamUI('param_textOpacity', '不透明度 (%)', 'opacity', 0, 100, 1, 100);

  createYMMParamUI('param_effectStrength', '強度 / ピクセル', 'effectStrength', 1, 1000, 1, 20);
  createYMMParamUI('param_effectPosX', 'X位置 (%)', 'posX', -10000, 10000, 1, 50);
  createYMMParamUI('param_effectPosY', 'Y位置 (%)', 'posY', -10000, 10000, 1, 50);
  createYMMParamUI('param_effectScaleX', '幅 (%)', 'scaleX', 1, 1000, 1, 30);
  createYMMParamUI('param_effectScaleY', '高さ (%)', 'scaleY', 1, 1000, 1, 20);
  createYMMParamUI('param_effectRotation', '回転 (度)', 'rotation', -36000, 36000, 1, 0);
  createYMMParamUI('param_effectOpacity', '不透明度 (%)', 'opacity', 0, 100, 1, 100);

  createYMMParamUI('param_shapePosX', 'X位置 (%)', 'posX', -10000, 10000, 1, 50);
  createYMMParamUI('param_shapePosY', 'Y位置 (%)', 'posY', -10000, 10000, 1, 50);
  createYMMParamUI('param_shapeScaleX', '幅 (%)', 'scaleX', 1, 1000, 1, 20);
  createYMMParamUI('param_shapeScaleY', '高さ (%)', 'scaleY', 1, 1000, 1, 20);
  createYMMParamUI('param_shapeRotation', '回転 (度)', 'rotation', -36000, 36000, 1, 0);
  createYMMParamUI('param_shapeOpacity', '不透明度 (%)', 'opacity', 0, 100, 1, 100);
}

function setupSnapToggle() {
  snapToggleBtn.addEventListener('click', () => {
    isSnapEnabled = !isSnapEnabled;
    if (isSnapEnabled) {
      snapToggleBtn.classList.add('active');
      snapToggleBtn.textContent = '🧲 スナップ: ON';
    } else {
      snapToggleBtn.classList.remove('active');
      snapToggleBtn.textContent = '🧲 スナップ: OFF';
    }
  });
}

function setupScrollSync() {
  tracksScrollArea.addEventListener('scroll', () => {
    trackHeaders.scrollTop = tracksScrollArea.scrollTop;
    // 画面外のクリップDOMを保持しない。横スクロールに合わせて可視範囲だけ再生成する。
    if (!timelineRenderQueued) {
      timelineRenderQueued = true;
      requestAnimationFrame(() => {
        timelineRenderQueued = false;
        renderTimelineClips();
      });
    }
  });
}

function setupPanelResizers() {
  const assetsPanel = document.getElementById('assetsPanel');
  const propertiesPanel = document.getElementById('propertiesPanel');
  const timelinePanel = document.getElementById('timelinePanel');
  const workspace = document.getElementById('workspace');
  const resizerAssets = document.getElementById('resizerAssets');
  const resizerProps = document.getElementById('resizerProps');
  const resizerTimeline = document.getElementById('resizerTimeline');

  if (!assetsPanel || !propertiesPanel || !timelinePanel || !workspace) return;

  const FIXED_TOP = 24 + 38;

  function applyWorkspaceHeight(timelineH) {
    const h = Math.max(120, window.innerHeight - FIXED_TOP - timelineH - 4);
    workspace.style.height = h + 'px';
  }

  applyWorkspaceHeight(timelinePanel.offsetHeight || 260);

  function makeVerticalResizer(resizer, panel, isLeftPanel) {
    if (!resizer || !panel) return;

    resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      resizer.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const startX = e.clientX;
      const startWidth = panel.offsetWidth;

      const onMove = (me) => {
        const dx = me.clientX - startX;
        let newWidth = isLeftPanel ? (startWidth + dx) : (startWidth - dx);
        newWidth = Math.max(120, Math.min(isLeftPanel ? 500 : 600, newWidth));
        panel.style.width = newWidth + 'px';
      };

      const onUp = () => {
        resizer.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  makeVerticalResizer(resizerAssets, assetsPanel, true);
  makeVerticalResizer(resizerProps, propertiesPanel, false);

  if (resizerTimeline) {
    resizerTimeline.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      resizerTimeline.classList.add('dragging');
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';

      const startY = e.clientY;
      const startHeight = timelinePanel.offsetHeight;

      const onMove = (me) => {
        const dy = me.clientY - startY;
        let newHeight = startHeight - dy;
        newHeight = Math.max(120, Math.min(window.innerHeight * 0.7, newHeight));
        timelinePanel.style.height = newHeight + 'px';
        applyWorkspaceHeight(newHeight);
      };

      const onUp = () => {
        resizerTimeline.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  window.addEventListener('resize', () => {
    applyWorkspaceHeight(timelinePanel.offsetHeight || 260);
  });
}

function setupFileMenuEvents() {
  document.getElementById('menuSaveProj').addEventListener('click', saveProject);
  document.getElementById('menuLoadProj').addEventListener('click', () => document.getElementById('projFileInput').click());
  document.getElementById('projFileInput').addEventListener('change', loadProject);
  document.getElementById('menuExport').addEventListener('click', startExport);
  document.getElementById('exportCancelBtn')?.addEventListener('click', requestExportCancel);
  document.getElementById('menuSaveThumb').addEventListener('click', saveThumbnail);

  document.getElementById('menuUndo').addEventListener('click', () => undo());
  document.getElementById('menuRedo').addEventListener('click', () => redo());

  document.getElementById('menuShowAssets').addEventListener('click', () => {
    assetLibrarySelectedIds.clear();
    document.getElementById('assetListModal').style.display = 'flex';
    renderModalAssetList();
  });
  document.getElementById('menuShowMissingAssets')?.addEventListener('click', () => {
    renderMissingAssetsList();
    const modal = document.getElementById('missingAssetsModal');
    if (modal) { modal.style.display = 'flex'; modal.setAttribute('aria-hidden', 'false'); }
  });
  document.getElementById('closeMissingAssetsBtn')?.addEventListener('click', closeMissingAssetsModal);
  document.getElementById('reuploadMissingAssetsBtn')?.addEventListener('click', () => {
    const input = document.getElementById('fileInput');
    if (input) { input.value = ''; input.click(); }
  });
  document.getElementById('missingAssetsModal')?.addEventListener('pointerdown', event => {
    if (event.target.id === 'missingAssetsModal') closeMissingAssetsModal();
  });
  document.getElementById('assetLibrarySelectAllBtn')?.addEventListener('click', async () => {
    const records = await getAllAssetMetadataFromDB();
    assetLibrarySelectedIds = new Set(records.map(record => record.id));
    updateAssetLibraryToolbar(records.length);
    document.querySelectorAll('#modalAssetList .asset-library-card').forEach(card => {
      card.classList.add('selected');
      const checkbox = card.querySelector('input[type="checkbox"]'); if (checkbox) checkbox.checked = true;
    });
  });
  document.getElementById('assetLibraryClearSelectionBtn')?.addEventListener('click', () => {
    assetLibrarySelectedIds.clear();
    renderModalAssetList();
  });
  document.getElementById('assetLibraryDeleteBtn')?.addEventListener('click', deleteSelectedLibraryAssets);
  document.getElementById('assetLibraryPlaceBtn')?.addEventListener('click', placeSelectedLibraryAssets);
  document.getElementById('menuHelp').addEventListener('click', () => {
    document.getElementById('helpModal').style.display = 'flex';
  });
}

function setupSettingsModal() {
  const modal = document.getElementById('settingsModal');
  if (!modal) return;
  const open = () => { modal.style.display = 'flex'; modal.setAttribute('aria-hidden', 'false'); };
  const close = () => {
    modal.style.display = 'none'; modal.setAttribute('aria-hidden', 'true');
    if (capturingShortcutInput) capturingShortcutInput.classList.remove('capturing');
    capturingShortcutInput = null;
  };
  document.getElementById('menuOpenSettings')?.addEventListener('click', open);
  document.getElementById('closeSettingsBtn')?.addEventListener('click', close);
  document.getElementById('closeSettingsFooterBtn')?.addEventListener('click', close);
  // ポップアップの中身を押した場合は閉じず、外側だけを押した場合に閉じる。
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.style.display === 'flex') close();
  });

  const loadShortcuts = () => {
    try {
      const saved = JSON.parse(localStorage.getItem('movieEditorShortcuts') || '{}');
      appShortcuts = { ...DEFAULT_SHORTCUTS, ...Object.fromEntries(Object.keys(DEFAULT_SHORTCUTS).filter(k => saved[k] === null || (typeof saved[k] === 'string' && /^(shift\+)?[a-z0-9]$/.test(saved[k]))).map(k => [k, saved[k]])) };
    } catch (_) { appShortcuts = { ...DEFAULT_SHORTCUTS }; }
    updateShortcutLabels();
  };
  const saveShortcuts = () => {
    try { localStorage.setItem('movieEditorShortcuts', JSON.stringify(appShortcuts)); } catch (err) { console.warn('ショートカット設定を保存できませんでした:', err); }
    updateShortcutLabels();
  };
  function updateShortcutLabels() {
    const map = { undo: 'shortcutUndoInput', redo: 'shortcutRedoInput', split: 'shortcutSplitInput', selectAll: 'shortcutSelectAllInput', arrangeHorizontal: 'shortcutArrangeHorizontalInput', arrangeVertical: 'shortcutArrangeVerticalInput' };
    Object.entries(map).forEach(([key, id]) => { const el = document.getElementById(id); if (el) el.value = appShortcuts[key] ? `Ctrl + ${appShortcuts[key].replace('shift+', 'Shift + ').toUpperCase()}` : '設定なし'; });
  }
  const inputMap = { shortcutUndoInput: 'undo', shortcutRedoInput: 'redo', shortcutSplitInput: 'split', shortcutSelectAllInput: 'selectAll', shortcutArrangeHorizontalInput: 'arrangeHorizontal', shortcutArrangeVerticalInput: 'arrangeVertical' };
  Object.entries(inputMap).forEach(([id, action]) => {
    const input = document.getElementById(id);
    input?.addEventListener('click', () => {
      if (capturingShortcutInput) capturingShortcutInput.classList.remove('capturing');
      capturingShortcutInput = input; input.classList.add('capturing'); input.value = 'キーを押してください';
    });
  });
  document.addEventListener('keydown', (e) => {
    if (!capturingShortcutInput) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { capturingShortcutInput.classList.remove('capturing'); capturingShortcutInput = null; updateShortcutLabels(); return; }
    if (e.key.length !== 1 || !/^[a-z0-9]$/i.test(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    const action = inputMap[capturingShortcutInput.id];
    if (!action) return;
    const captured = `${e.shiftKey ? 'shift+' : ''}${e.key.toLowerCase()}`;
    const duplicate = Object.entries(appShortcuts).some(([k, v]) => k !== action && v && v === captured);
    if (duplicate) { capturingShortcutInput.value = '使用中のキーです'; return; }
    appShortcuts[action] = captured;
    capturingShortcutInput.classList.remove('capturing'); capturingShortcutInput = null; saveShortcuts();
  }, true);
  document.querySelectorAll('.shortcut-disable-btn').forEach(btn => btn.addEventListener('click', () => { const action = btn.dataset.action; if (!Object.prototype.hasOwnProperty.call(appShortcuts, action)) return; appShortcuts[action] = null; if (capturingShortcutInput) capturingShortcutInput.classList.remove('capturing'); capturingShortcutInput = null; saveShortcuts(); }));
  const resetShortcuts = () => { appShortcuts = { ...DEFAULT_SHORTCUTS }; saveShortcuts(); };
  document.getElementById('resetShortcutSettingsBtn')?.addEventListener('click', resetShortcuts);
  const assetPreviewToggle = document.getElementById('assetLibraryPreviewToggle');
  try { assetLibraryPreviewEnabled = localStorage.getItem('movieEditorAssetLibraryPreview') === 'true'; } catch (_) { assetLibraryPreviewEnabled = false; }
  if (assetPreviewToggle) {
    assetPreviewToggle.checked = assetLibraryPreviewEnabled;
    assetPreviewToggle.addEventListener('change', () => {
      assetLibraryPreviewEnabled = assetPreviewToggle.checked;
      try { localStorage.setItem('movieEditorAssetLibraryPreview', String(assetLibraryPreviewEnabled)); } catch (_) {}
      const modal = document.getElementById('assetListModal');
      if (modal && modal.style.display !== 'none') renderModalAssetList();
    });
  }
  const alignSnapToggle = document.getElementById('previewAlignSnapToggle');
  try { previewAlignSnapEnabled = localStorage.getItem('movieEditorPreviewAlignSnap') !== 'false'; } catch (_) { previewAlignSnapEnabled = true; }
  if (alignSnapToggle) {
    alignSnapToggle.checked = previewAlignSnapEnabled;
    alignSnapToggle.addEventListener('change', () => {
      previewAlignSnapEnabled = alignSnapToggle.checked;
      try { localStorage.setItem('movieEditorPreviewAlignSnap', String(previewAlignSnapEnabled)); } catch (_) {}
      clearPreviewAlignGuides();
    });
  }
  const resetPreview = () => {
    aspectRatioSelect.value = '16:9'; aspectRatioSelect.dispatchEvent(new Event('change'));
    const zoom = document.getElementById('previewZoomRange');
    if (zoom) { zoom.value = '100'; zoom.dispatchEvent(new Event('input')); }
    previewAlignSnapEnabled = true;
    if (alignSnapToggle) alignSnapToggle.checked = true;
    assetLibraryPreviewEnabled = false;
    if (assetPreviewToggle) assetPreviewToggle.checked = false;
    const mobileResetValues = {
      mobilePreviewPositionSetting: 'top',
      mobilePreviewTopSize: '38',
      mobilePreviewSideSize: '42',
      mobileButtonHeight: '44',
      mobileButtonFontSize: '16',
      mobileNavigationHeight: '58'
    };
    Object.entries(mobileResetValues).forEach(([id, value]) => {
      const input = document.getElementById(id);
      if (input) { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    const headerPosition = document.getElementById('mobilePreviewPositionSelect');
    if (headerPosition) { headerPosition.value = 'top'; headerPosition.dispatchEvent(new Event('change', { bubbles: true })); }
    try { localStorage.setItem('movieEditorAssetLibraryPreview', 'false'); } catch (_) {}
    try { localStorage.setItem('movieEditorPreviewAlignSnap', 'true'); } catch (_) {}
  };
  document.getElementById('resetPreviewSettingsBtn')?.addEventListener('click', resetPreview);
  document.getElementById('resetAllSettingsBtn')?.addEventListener('click', () => { resetPreview(); resetShortcuts(); document.getElementById('resetItemDefaultsBtn')?.click(); });
  loadShortcuts();
}

function closeMissingAssetsModal() {
  const modal = document.getElementById('missingAssetsModal');
  if (modal) { modal.style.display = 'none'; modal.setAttribute('aria-hidden', 'true'); }
}

function renderMissingAssetsList() {
  const container = document.getElementById('missingAssetsList');
  const count = document.getElementById('missingAssetsCount');
  if (!container || !count) return;
  const pending = Array.isArray(missingAssetsMeta) ? missingAssetsMeta : [];
  count.textContent = `復元待ち ${pending.length} 件`;
  container.innerHTML = '';
  if (pending.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'missing-assets-empty';
    empty.textContent = '復元待ちのファイルはありません。プロジェクトを開いたときに素材が見つからなかった場合、ここに表示されます。';
    container.appendChild(empty);
    return;
  }
  pending.forEach((meta, index) => {
    const row = document.createElement('div'); row.className = 'missing-assets-row';
    const info = document.createElement('div'); info.className = 'missing-assets-info';
    const name = document.createElement('strong'); name.textContent = meta.name || '名称未設定'; name.title = meta.name || '';
    const details = document.createElement('span');
    const typeLabel = meta.type === 'video' ? '動画' : (meta.type === 'audio' ? '音声' : (meta.type === 'image' ? '画像' : '種類不明'));
    const duration = Number(meta.duration) > 0 ? ` ・ ${Number(meta.duration).toFixed(2)}秒` : '';
    details.textContent = `${typeLabel}${duration} ・ 再アップロード待ち`;
    info.append(name, details);
    const order = document.createElement('span'); order.className = 'missing-assets-index'; order.textContent = `#${index+1}`;
    row.append(info, order); container.appendChild(row);
  });
}

function revokeAssetLibraryPreviewUrls() {
  if (assetLibraryPreviewObserver) { try { assetLibraryPreviewObserver.disconnect(); } catch (_) {} assetLibraryPreviewObserver = null; }
  assetLibraryPreviewUrls.forEach(url => { try { URL.revokeObjectURL(url); } catch (_) {} });
  assetLibraryPreviewUrls = [];
}

function formatAssetSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function updateAssetLibraryToolbar(total) {
  const count = document.getElementById('assetLibraryCount');
  const deleteButton = document.getElementById('assetLibraryDeleteBtn');
  const placeButton = document.getElementById('assetLibraryPlaceBtn');
  const selectedCount = assetLibrarySelectedIds.size;
  if (count) count.textContent = `保存素材 ${total} 件 ／ 選択中 ${selectedCount} 件`;
  if (deleteButton) deleteButton.disabled = selectedCount === 0;
  if (placeButton) placeButton.disabled = selectedCount === 0;
}

function observeAssetLibraryPreview(card, record) {
  if (!assetLibraryPreviewEnabled || !assetLibraryPreviewObserver) return;
  assetLibraryPreviewObserver.observe(card);
}

async function loadAssetLibraryCardPreview(card, record) {
  if (!assetLibraryPreviewEnabled || !card?.isConnected || card.dataset.previewLoaded === 'true') return;
  card.dataset.previewLoaded = 'true';
  try {
    const stored = await getAssetFromDB(record.id);
    if (!assetLibraryPreviewEnabled || !card.isConnected || !stored?.blob) return;
    const url = URL.createObjectURL(stored.blob);
    assetLibraryPreviewUrls.push(url);
    const preview = card.querySelector('.asset-library-preview');
    if (!preview) return;
    preview.textContent = '';
    let media;
    if (record.type === 'image') {
      media = document.createElement('img');
      media.alt = record.name || '素材プレビュー';
      media.loading = 'lazy';
    } else if (record.type === 'video') {
      media = document.createElement('video');
      media.controls = true; media.muted = true; media.preload = 'metadata';
      media.playsInline = true;
    } else {
      media = document.createElement('audio');
      media.controls = true; media.preload = 'none';
    }
    media.src = url;
    media.className = 'asset-library-preview-media';
    preview.appendChild(media);
  } catch (error) {
    card.dataset.previewLoaded = 'false';
    console.warn('素材ライブラリのプレビューを読み込めませんでした:', record.name, error);
  }
}

function appendAssetLibraryCards(container, records, startIndex, pageSize = 100) {
  const endIndex = Math.min(records.length, startIndex + pageSize);
  for (let i = startIndex; i < endIndex; i++) {
    const record = records[i];
    const card = document.createElement('div');
    card.className = 'asset-library-card' + (assetLibrarySelectedIds.has(record.id) ? ' selected' : '');
    card.dataset.assetId = record.id;
    const top = document.createElement('div');
    top.className = 'asset-library-card-top';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox'; checkbox.checked = assetLibrarySelectedIds.has(record.id);
    checkbox.setAttribute('aria-label', `${record.name}を選択`);
    const name = document.createElement('span'); name.className = 'asset-library-name';
    name.textContent = record.name || '名称未設定'; name.title = record.name || '';
    top.append(checkbox, name);
    const preview = document.createElement('div');
    preview.className = 'asset-library-preview';
    preview.textContent = record.type === 'video' ? '📹' : (record.type === 'audio' ? '🎵' : '🖼');
    const meta = document.createElement('div'); meta.className = 'asset-library-meta';
    const typeLabel = record.type === 'video' ? '動画' : (record.type === 'audio' ? '音声' : '画像');
    meta.textContent = `${typeLabel} ・ ${formatAssetSize(record.size || 0)} ・ ${Number(record.duration || 0) > 0 ? `${Number(record.duration).toFixed(2)}秒` : '長さ不明'}`;
    const buttons = document.createElement('div'); buttons.className = 'asset-library-card-buttons';
    const place = document.createElement('button'); place.className = 'primary'; place.textContent = '＋配置';
    place.addEventListener('click', async event => { event.stopPropagation(); assetLibrarySelectedIds = new Set([record.id]); updateAssetLibraryToolbar(records.length); await placeSelectedLibraryAssets(); });
    const remove = document.createElement('button'); remove.className = 'danger'; remove.textContent = '削除';
    remove.addEventListener('click', async event => { event.stopPropagation(); assetLibrarySelectedIds = new Set([record.id]); updateAssetLibraryToolbar(records.length); await deleteSelectedLibraryAssets(); });
    buttons.append(place, remove);
    const toggle = () => {
      if (assetLibrarySelectedIds.has(record.id)) assetLibrarySelectedIds.delete(record.id);
      else assetLibrarySelectedIds.add(record.id);
      checkbox.checked = assetLibrarySelectedIds.has(record.id);
      card.classList.toggle('selected', checkbox.checked);
      updateAssetLibraryToolbar(records.length);
    };
    checkbox.addEventListener('change', toggle);
    card.addEventListener('click', event => { if (event.target.closest('button, input, audio, video, label')) return; toggle(); });
    card.append(top, preview, meta, buttons);
    container.appendChild(card);
    observeAssetLibraryPreview(card, record);
  }
  assetLibraryRenderedCount = endIndex;
}

async function renderModalAssetList() {
  const container = document.getElementById('modalAssetList');
  if (!container) return;
  revokeAssetLibraryPreviewUrls();
  if (assetLibraryScrollHandler) container.removeEventListener('scroll', assetLibraryScrollHandler);
  container.innerHTML = '<p style="color:var(--text-muted);padding:12px;">IndexedDBから素材一覧を取得しています...</p>';
  const records = await getAllAssetMetadataFromDB();
  if (!document.getElementById('assetListModal') || document.getElementById('assetListModal').style.display === 'none') return;
  const availableIds = new Set(records.map(record => record.id));
  assetLibrarySelectedIds = new Set(Array.from(assetLibrarySelectedIds).filter(id => availableIds.has(id)));
  records.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ja'));
  assetLibraryRecordsCache = records;
  container.innerHTML = '';
  updateAssetLibraryToolbar(records.length);
  if (!records.length) {
    container.innerHTML = '<p style="color:var(--text-muted);padding:12px;">IndexedDBに保存されている素材はありません。</p>';
    return;
  }
  assetLibraryRenderedCount = 0;
  if (assetLibraryPreviewEnabled && 'IntersectionObserver' in window) {
    assetLibraryPreviewObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const card = entry.target;
        assetLibraryPreviewObserver?.unobserve(card);
        const record = assetLibraryRecordsCache.find(item => item.id === card.dataset.assetId);
        if (record) loadAssetLibraryCardPreview(card, record);
      });
    }, { root: container, rootMargin: '180px' });
  } else if (assetLibraryPreviewEnabled) {
    // IntersectionObserver非対応環境では、表示中の先頭ページのみ読み込む。
    assetLibraryPreviewObserver = { observe: card => { const record = assetLibraryRecordsCache.find(item => item.id === card.dataset.assetId); if (record) loadAssetLibraryCardPreview(card, record); }, disconnect() {} };
  }
  appendAssetLibraryCards(container, records, 0, 100);
  assetLibraryScrollHandler = () => {
    if (assetLibraryRenderedCount >= assetLibraryRecordsCache.length) return;
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 500) {
      appendAssetLibraryCards(container, assetLibraryRecordsCache, assetLibraryRenderedCount, 100);
    }
  };
  container.addEventListener('scroll', assetLibraryScrollHandler, { passive: true });
}

async function deleteSelectedLibraryAssets() {
  const ids = Array.from(assetLibrarySelectedIds);
  if (!ids.length) return;
  const selectedIdSet = new Set(ids);
  const allRecords = await getAllAssetMetadataFromDB();
  const byId = new Map(allRecords.filter(record => selectedIdSet.has(record.id)).map(record => [record.id, record]));
  const referencedIds = new Set(project.clips.filter(clip => selectedIdSet.has(clip.assetId)).map(clip => clip.assetId));
  const names = ids.map(id => byId.get(id)?.name || id);
  const warning = referencedIds.size ? `\n\nこのうち${referencedIds.size}件は現在のプロジェクトで使用中です。削除すると該当クリップは素材欠損状態になり、再追加による再リンクが必要です。` : '';
  if (!confirm(`選択した${ids.length}件の素材をIndexedDBから削除しますか？\n\n${names.slice(0, 8).join('\n')}${names.length > 8 ? `\nほか${names.length - 8}件` : ''}${warning}\n\n元のファイル自体は削除されません。`)) return;

  for (const id of referencedIds) {
    const record = byId.get(id);
    if (record && !missingAssetsMeta.some(item => item.id === id)) missingAssetsMeta.push({ id, name: record.name, type: record.type, duration: record.duration || 5 });
  }
  // メディア要素・URLだけを解放し、各素材ごとの再描画とDBトランザクションを避ける。
  ids.forEach(id => { if (assets[id]) releaseAsset(id, { skipDeleteDB: true, skipRender: true }); });
  await deleteAssetsFromDB(ids);
  assetLibrarySelectedIds.clear();
  await renderModalAssetList();
  renderAssetList();
  refreshUI();
}

function findFreeTrackAtTime(start, duration, reservedClips = []) {
  const targetStart = Math.max(0, Number(start) || 0);
  const targetDuration = Math.max(0.001, Number(duration) || 0.001);
  const targetEnd = targetStart + targetDuration;
  const isFree = trackId => {
    const occupied = project.clips.concat(reservedClips || []);
    return !occupied.some(clip => clip.trackId === trackId &&
      Math.max(targetStart, Number(clip.start) || 0) < Math.min(targetEnd, (Number(clip.start) || 0) + Math.max(0.001, Number(clip.duration) || 0.001) - 0.001));
  };
  const available = project.tracks.find(track => isFree(track.id));
  return available ? available.id : addNewTrack();
}

async function placeSelectedLibraryAssets() {
  const ids = Array.from(assetLibrarySelectedIds);
  if (!ids.length) return;
  let placed = 0;
  const occupiedByTrack = new Map(project.tracks.map(track => [track.id, []]));
  project.clips.forEach(clip => {
    if (!occupiedByTrack.has(clip.trackId)) occupiedByTrack.set(clip.trackId, []);
    occupiedByTrack.get(clip.trackId).push({ start: clip.start, duration: clip.duration });
  });
  const addedClipIds = [];
  saveUndoState();
  isBulkClipMutation = true;
  try {
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index];
    const record = await getAssetFromDB(id);
    if (!record || !record.blob) continue;
    let asset = assets[id];
    if (!asset) {
      await restoreAssetFromBlob(id, record.name, record.type, record.blob, record.duration || 5);
      asset = assets[id];
      // 一括配置中は波形画像を作らない。波形生成は配置操作後に必要になった時だけ行う。
    }
    if (!asset) continue;
    missingAssetsMeta = missingAssetsMeta.filter(item => item.id !== id);
    const duration = Math.max(0.001, Number(asset.duration || record.duration) || 5);
    const start = currentTime;
    let track = project.tracks.find(candidate => {
      const occupied = occupiedByTrack.get(candidate.id) || [];
      const end = start + duration;
      return !occupied.some(item => Math.max(start, item.start) < Math.min(end, item.start + item.duration) - 0.001);
    });
    if (!track) {
      const newTrackId = addNewTrack();
      track = project.tracks.find(candidate => candidate.id === newTrackId);
      occupiedByTrack.set(newTrackId, []);
    }
    const trackId = track.id;
    const clip = addClip({ trackId, type: asset.type, name: asset.name, assetId: asset.id, start, duration, skipOverlapCheck: true }, true);
    if (clip && typeof clip === 'object' && clip.id) addedClipIds.push(clip.id);
    occupiedByTrack.get(trackId).push({ start, duration });
    placed++;
    if (index % 4 === 3) await new Promise(resolve => setTimeout(resolve, 0));
  }
  } finally {
    isBulkClipMutation = false;
  }
  if (addedClipIds.length) selectedClipIds = new Set(addedClipIds);
  recalcProjectDuration();
  updateTimelineScale();
  renderTracksUI();
  updateClipPropsUI();
  renderTimelineClips();
  renderCanvas();
  renderAssetList();
  if (placed === 0) alert('配置できる素材がありませんでした。素材データが破損または欠損している可能性があります。');
}

function releaseAsset(id, options = {}) {
  const asset = assets[id];
  if (!asset) return;

  if (asset.url && asset.url.startsWith('blob:')) {
    URL.revokeObjectURL(asset.url);
  }
  stopReversePreviewAudio(asset);
  stopPitchPreviewAudio(asset, true);
  if (asset.gainNode) {
    try { asset.gainNode.disconnect(); } catch (e) {}
  }
  if (asset.sourceNode) {
    try { asset.sourceNode.disconnect(); } catch (e) {}
  }
  if (asset.gifFrame) { try { asset.gifFrame.close(); } catch (e) {} asset.gifFrame = null; }
  if (asset.gifDecoder) { try { asset.gifDecoder.close(); } catch (e) {} asset.gifDecoder = null; }
  if (asset.element) {
    if (asset.element.pause) asset.element.pause();
    asset.element.src = '';
    asset.element = null;
  }

  delete assets[id];
  if (!options.skipDeleteDB) deleteAssetFromDB(id).catch(() => {});

  if (!options.skipRender) { renderAssetList(); renderCanvas(); }
}

function releaseAllAssets() {
  Object.keys(assets).forEach(id => {
    const asset = assets[id];
    stopReversePreviewAudio(asset);
    stopPitchPreviewAudio(asset, true);
    if (asset.url && asset.url.startsWith('blob:')) {
      URL.revokeObjectURL(asset.url);
    }
    if (asset.gainNode) {
      try { asset.gainNode.disconnect(); } catch (e) {}
    }
    if (asset.sourceNode) {
      try { asset.sourceNode.disconnect(); } catch (e) {}
    }
    if (asset.gifFrame) { try { asset.gifFrame.close(); } catch (e) {} asset.gifFrame = null; }
    if (asset.gifDecoder) { try { asset.gifDecoder.close(); } catch (e) {} asset.gifDecoder = null; }
    if (asset.element) {
      if (asset.element.pause) asset.element.pause();
      asset.element.src = '';
      asset.element = null;
    }
  });
  assets = {};
}

// 【最適化】メタデータのみを保存し、保存時のフリーズ（メモリ圧迫）を防止
async function saveProject() {
  const serializedAssets = [];
  for (const id of Object.keys(assets)) {
    const asset = assets[id];
    serializedAssets.push({
      id: asset.id,
      name: asset.name,
      type: asset.type,
      duration: asset.duration,
      size: asset.blob ? asset.blob.size : 0
    });
  }

  const exportData = {
    version: "2.3",
    aspectRatio: project.aspectRatio,
    width: project.width,
    height: project.height,
    fps: project.fps || 30,
    duration: project.duration,
    tracks: project.tracks,
    clips: project.clips,
    assets: serializedAssets,
    customFonts: Array.from(userFontRecords.values()).map(record => ({ id: record.id, family: record.family, label: record.label || record.family, style: record.style || 'normal', weight: String(record.weight || '400') }))
  };

  const jsonStr = JSON.stringify(exportData, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const downloadAnchor = document.createElement('a');
  const url = URL.createObjectURL(blob);
  downloadAnchor.setAttribute("href", url);
  downloadAnchor.setAttribute("download", `gmm_project_${Date.now()}.vproj`);
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();
  URL.revokeObjectURL(url);
}

function restoreAssetFromBlob(id, name, type, blob, duration = 5) {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(blob);
    const assetObj = {
      id: id,
      name: name,
      type: type,
      blob: blob,
      url: objectUrl,
      duration: duration
    };
    assets[id] = assetObj;

    if (type === 'video' || type === 'audio') {
      const el = document.createElement(type);
      el.src = objectUrl;
      el.preload = 'metadata'; // 素材動画の全体先読みを避け、シーク時に必要な範囲を読み込む
      el.onloadedmetadata = () => {
        assetObj.duration = el.duration || duration;
        assetObj.element = el;
        resolve();
      };
      el.onerror = () => resolve();
    } else if (type === 'image') {
      const img = new Image();
      img.src = objectUrl;
      img.onload = async () => {
        assetObj.element = img;
        assetObj.isAnimatedImage = /\.gif$/i.test(name) || (blob && blob.type === 'image/gif');
        if (assetObj.isAnimatedImage) await initializeGifDecoder(assetObj);
        resolve();
      };
      img.onerror = () => resolve();
    } else {
      resolve();
    }
  });
}

// 【ハイブリッド復元】IndexedDBから取得し、見つからない場合は欠損リストに保持して再追加による自動復元に備える
async function loadProject(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async (event) => {
    try {
      const loaded = JSON.parse(event.target.result);
      if (loaded && loaded.tracks && loaded.clips) {
        saveUndoState();

        releaseAllAssets();

        project = {
          aspectRatio: loaded.aspectRatio || "16:9",
          width: loaded.width || 1920,
          height: loaded.height || 1080,
          fps: loaded.fps || 30,
          duration: loaded.duration || 10,
          tracks: loaded.tracks || [],
          clips: loaded.clips || []
        };
        selectedClipIds.clear();

        assets = {};
        missingAssetsMeta = [];
        missingCustomFontsMeta = [];
        let missingNames = [];

        if (loaded.assets && Array.isArray(loaded.assets)) {
          for (const assetMeta of loaded.assets) {
            let blob = null;

            const dbAsset = await getAssetFromDB(assetMeta.id);
            if (dbAsset && dbAsset.blob) {
              blob = dbAsset.blob;
            }

            if (blob) {
              await restoreAssetFromBlob(assetMeta.id, assetMeta.name, assetMeta.type, blob, assetMeta.duration);

            } else {
              missingAssetsMeta.push(assetMeta);
              missingNames.push(assetMeta.name);
            }
          }
        }

        if (missingNames.length > 0) {
          alert(`以下の素材データが見つかりませんでした。\n同じファイルを素材ライブラリに追加すると、自動的に復元されます:\n- ${missingNames.join('\n- ')}`);
        }

        const storedFonts = await loadStoredCustomFonts();
        const missingFonts = findMissingCustomFonts(loaded.customFonts, storedFonts);
        if (missingFonts.length > 0) {
          const names = missingFonts.map(item => item.label || item.family);
          alert(`以下のカスタムフォントが見つかりませんでした。\nフォントファイルを「設定 ＞ ユーザーフォント」から再アップロードすると、該当するテキストに自動的に再適用されます。\n- ${names.join('\n- ')}`);
        }

        refreshUI();
        renderAssetList();
        if (document.getElementById('missingAssetsModal')?.style.display === 'flex') renderMissingAssetsList();
        ensureBundledFontsReady();
      } else {
        alert('無効なプロジェクトファイルです。');
      }
    } catch (err) {
      alert('ファイルの読み込みに失敗しました: ' + err.message);
    }
  };
  reader.readAsText(file);
}

function saveThumbnail() {
  try {
    const dataURL = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.download = `thumbnail_${Math.floor(currentTime)}s.png`;
    link.href = dataURL;
    link.click();
  } catch (e) {
    console.log("サムネイル保存エラー");
  }
}

function waitForVideoSeek(videoEl, targetTime) {
  return new Promise((resolve, reject) => {
    if (!videoEl || !Number.isFinite(targetTime)) {
      reject(new Error('動画フレームの取得先または時刻が無効です。'));
      return;
    }

    // すでに目的時刻に十分近く、描画可能なフレームがある場合は再シークしない。
    if (Math.abs(videoEl.currentTime - targetTime) < 0.005 &&
        videoEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      resolve();
      return;
    }

    let settled = false;
    const cleanup = () => {
      clearTimeout(timeoutId);
      videoEl.removeEventListener('seeked', onSeeked);
      videoEl.removeEventListener('error', onError);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onSeeked = () => {
      // seeked が発生するまでは絶対に次の出力フレームへ進まない。
      // 以前の処理は300ms経過時に未完了でも成功扱いにしており、
      // 古い映像フレームをそのままエンコードする原因になり得た。
      if (videoEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        finish();
      } else {
        const onData = () => {
          videoEl.removeEventListener('loadeddata', onData);
          videoEl.removeEventListener('canplay', onData);
          if (videoEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) finish();
        };
        videoEl.addEventListener('loadeddata', onData, { once: true });
        videoEl.addEventListener('canplay', onData, { once: true });
      }
    };
    const onError = () => finish(new Error('動画素材のデコード中にエラーが発生しました。'));

    // 無限待ちを避けるための監視。時間切れなら古いフレームで続行せず、
    // 書き出しをエラーとして停止し、静止画のような出力を防ぐ。
    const timeoutId = setTimeout(() => {
      finish(new Error(`動画フレームの準備がタイムアウトしました（${targetTime.toFixed(3)}秒）。素材の読み込み状態を確認してください。`));
    }, 30000);

    videoEl.addEventListener('seeked', onSeeked);
    videoEl.addEventListener('error', onError);
    try {
      videoEl.currentTime = Math.max(0, Math.min(targetTime, Number.isFinite(videoEl.duration) ? Math.max(0, videoEl.duration - 0.001) : targetTime));
    } catch (error) {
      finish(error);
    }
  });
}

function writeEBMLVarInt(num) {
  let bytes = [];
  if (num < 0x7F) {
    bytes.push(0x80 | num);
  } else if (num < 0x3FFF) {
    bytes.push(0x40 | (num >> 8), num & 0xFF);
  } else if (num < 0x1FFFFF) {
    bytes.push(0x20 | (num >> 16), (num >> 8) & 0xFF, num & 0xFF);
  } else if (num < 0x0FFFFFFF) {
    bytes.push(0x10 | (num >> 24), (num >> 16) & 0xFF, (num >> 8) & 0xFF, num & 0xFF);
  } else {
    let b = BigInt(num);
    bytes.push(0x08 | Number(b >> 32n));
    for (let i = 3; i >= 0; i--) bytes.push(Number((b >> BigInt(i * 8)) & 0xFFn));
  }
  return new Uint8Array(bytes);
}

function makeEBMLElement(idHex, data) {
  let idBytes = new Uint8Array(idHex.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
  let payload = data instanceof Uint8Array ? data : new Uint8Array(data);
  let lenBytes = writeEBMLVarInt(payload.length);
  let result = new Uint8Array(idBytes.length + lenBytes.length + payload.length);
  result.set(idBytes, 0);
  result.set(lenBytes, idBytes.length);
  result.set(payload, idBytes.length + lenBytes.length);
  return result;
}

function concatUint8Arrays(arrays) {
  let totalLen = 0;
  for (let i = 0; i < arrays.length; i++) {
    totalLen += arrays[i].length;
  }
  let res = new Uint8Array(totalLen);
  let offset = 0;
  for (let i = 0; i < arrays.length; i++) {
    res.set(arrays[i], offset);
    offset += arrays[i].length;
  }
  return res;
}

function makeEBMLUint(idHex, val) {
  let bytes = [];
  let temp = val;
  while (temp > 0) {
    bytes.unshift(temp & 0xFF);
    temp = Math.floor(temp / 256);
  }
  if (bytes.length === 0) bytes.push(0);
  return makeEBMLElement(idHex, new Uint8Array(bytes));
}

function makeEBMLFloat(idHex, val) {
  let buf = new ArrayBuffer(4);
  let view = new DataView(buf);
  view.setFloat32(0, val, false);
  return makeEBMLElement(idHex, new Uint8Array(buf));
}

function makeEBMLString(idHex, str) {
  let enc = new TextEncoder();
  return makeEBMLElement(idHex, enc.encode(str));
}

function makeOpusHead(sampleRate = 48000, channels = 2) {
  const buf = new ArrayBuffer(19);
  const view = new DataView(buf);
  const enc = new TextEncoder();
  new Uint8Array(buf).set(enc.encode('OpusHead'), 0);
  view.setUint8(8, 1);
  view.setUint8(9, channels);
  view.setUint16(10, 312, true);
  view.setUint32(12, sampleRate, true);
  view.setUint16(16, 0, true);
  view.setUint8(18, 0);
  return new Uint8Array(buf);
}

function buildSimpleBlock(trackNum, timecode, isKeyFrame, payload) {
  let flags = isKeyFrame ? 0x80 : 0x00;
  let trackNumBytes = writeEBMLVarInt(trackNum);
  let header = new Uint8Array(trackNumBytes.length + 3);
  header.set(trackNumBytes, 0);
  let view = new DataView(header.buffer, trackNumBytes.length, 3);
  view.setInt16(0, timecode, false);
  view.setUint8(2, flags);
  return makeEBMLElement('A3', concatUint8Arrays([header, payload]));
}

function createWebMHeaderParts(width, height, durationSec, hasAudio) {
  const ebmlHeader = makeEBMLElement('1A45DFA3', concatUint8Arrays([
    makeEBMLUint('4286', 1), makeEBMLUint('42F7', 1), makeEBMLUint('42F2', 4),
    makeEBMLUint('42F3', 8), makeEBMLString('4282', 'webm'),
    makeEBMLUint('4287', 4), makeEBMLUint('4285', 2)
  ]));
  const segmentHeader = new Uint8Array([
    0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF
  ]);
  const info = makeEBMLElement('1549A966', concatUint8Arrays([
    makeEBMLUint('2AD7B1', 1000000), makeEBMLString('4D80', 'YMM_JS_Exporter'),
    makeEBMLString('5741', 'YMM_JS_Exporter'), makeEBMLFloat('4489', durationSec * 1000)
  ]));
  const videoTrack = makeEBMLElement('AE', concatUint8Arrays([
    makeEBMLUint('D7', 1), makeEBMLUint('73C5', 1), makeEBMLUint('83', 1),
    makeEBMLString('86', 'V_VP8'), makeEBMLElement('E0', concatUint8Arrays([
      makeEBMLUint('B0', width), makeEBMLUint('BA', height)
    ]))
  ]));
  const tracksArr = [videoTrack];
  if (hasAudio) {
    const audioTrack = makeEBMLElement('AE', concatUint8Arrays([
      makeEBMLUint('D7', 2), makeEBMLUint('73C5', 2), makeEBMLUint('83', 2),
      makeEBMLString('86', 'A_OPUS'), makeEBMLElement('63A2', makeOpusHead(48000, 2)),
      makeEBMLElement('E1', concatUint8Arrays([makeEBMLFloat('B5', 48000.0), makeEBMLUint('9F', 2)]))
    ]));
    tracksArr.push(audioTrack);
  }
  return [ebmlHeader, segmentHeader, info, makeEBMLElement('1654AE6B', concatUint8Arrays(tracksArr))];
}

// DB内のチャンクをPTS順に1件ずつ読み、最大約5秒分のクラスタだけをメモリ上に組み立てる。
async function assembleWebMClustersInDB(exportId, width, height, durationSec, hasAudio, shouldCancel = null) {
  const db = await openDB();
  const headerParts = createWebMHeaderParts(width, height, durationSec, hasAudio);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['exportChunks', 'exportClusters'], 'readwrite');
    const chunkStore = tx.objectStore('exportChunks');
    const clusterStore = tx.objectStore('exportClusters');
    headerParts.forEach((part, index) => {
      clusterStore.put({ id: `${exportId}:cluster:${index - 4}`, exportId, sequence: index - 4, blob: new Blob([part]) });
    });

    let clusterSequence = 0;
    let currentClusterTimecode = 0;
    let currentClusterBlocks = [];
    let chunkCount = 0;
    let assemblyError = null;

    const flushCluster = () => {
      if (!currentClusterBlocks.length) return;
      try {
        const timecodeElem = makeEBMLUint('E7', currentClusterTimecode);
        const clusterPayload = concatUint8Arrays([timecodeElem, ...currentClusterBlocks]);
        const clusterBytes = makeEBMLElement('1F43B675', clusterPayload);
        clusterStore.put({
          id: `${exportId}:cluster:${clusterSequence + 10}`,
          exportId,
          sequence: clusterSequence,
          blob: new Blob([clusterBytes])
        });
        clusterSequence++;
        currentClusterBlocks = [];
      } catch (err) { assemblyError = err; }
    };

    const range = IDBKeyRange.bound(
      [exportId, Number.MIN_SAFE_INTEGER, 0],
      [exportId, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]
    );
    const req = chunkStore.index('byExportOrder').openCursor(range);
    req.onsuccess = () => {
      if (shouldCancel && shouldCancel()) {
        assemblyError = Object.assign(new Error('書き出しがキャンセルされました。'), { name: 'AbortError' });
        try { tx.abort(); } catch (_) {}
        return;
      }
      if (assemblyError) { try { tx.abort(); } catch (_) {} return; }
      const cursor = req.result;
      if (!cursor) {
        flushCluster();
        return;
      }
      try {
        const c = cursor.value;
        const ptsMs = Math.max(0, Math.round(c.pts));
        if (!currentClusterBlocks.length) {
          currentClusterTimecode = ptsMs;
        } else if (ptsMs - currentClusterTimecode >= 1000 && (c.track === 2 || c.isKey)) {
          flushCluster();
          currentClusterTimecode = ptsMs;
        }
        const relPts = Math.round(ptsMs - currentClusterTimecode);
        currentClusterBlocks.push(buildSimpleBlock(c.track, relPts, !!c.isKey, c.data));
        // SimpleBlock側へペイロードをコピーしたため、元チャンクはこの場で削除する。
        // 組み立て中に元チャンク全件と完成クラスタが同時に残る時間を短縮する。
        cursor.delete();
        chunkCount++;
        cursor.continue();
      } catch (err) {
        assemblyError = err;
        try { tx.abort(); } catch (_) {}
      }
    };
    req.onerror = () => { assemblyError = req.error || new Error('チャンクの読み込みに失敗しました。'); try { tx.abort(); } catch (_) {} };
    tx.oncomplete = () => {
      if (assemblyError) reject(assemblyError);
      else if (chunkCount === 0) reject(new Error('書き出しチャンクがありません。'));
      else resolve({ chunkCount, clusterCount: clusterSequence });
    };
    tx.onerror = () => reject(assemblyError || tx.error || new Error('WebMの組み立てに失敗しました。'));
    tx.onabort = () => reject(assemblyError || tx.error || new Error('WebMの組み立てが中断されました。'));
  });
}

async function renderOfflineAudio() {
  const totalDuration = Math.max(project.duration, 0.1);
  const sampleRate = 48000;
  const offlineCtx = new OfflineAudioContext(2, Math.ceil(sampleRate * totalDuration), sampleRate);

  // 100%を超えるクリップ音量をそのまま反映できるよう、強いマスター圧縮は行わない。
  const masterGain = offlineCtx.createGain();
  masterGain.gain.value = 1.0;
  masterGain.connect(offlineCtx.destination);

  const audioClips = project.clips.filter(c => c.type === 'video' || c.type === 'audio');
  
  for (const clip of audioClips) {
    const asset = assets[clip.assetId];
    if (!asset || !asset.blob) continue;

    try {
      if (!asset.audioBuffer) {
        const arrayBuffer = await asset.blob.arrayBuffer();
        asset.audioBuffer = await offlineCtx.decodeAudioData(arrayBuffer);
      }

      const source = offlineCtx.createBufferSource();
      const clipRate = getClipPlaybackRate(clip, clip.start);
      const totalSourceDelta = Math.abs(integrateClipPlaybackRate(clip, clip.start + clip.duration));
      source.playbackRate.value = Math.max(0.01, totalSourceDelta / Math.max(0.001, clip.duration));
      if (clipRate < 0) {
        const sourceStart = Math.max(0, Number(clip.sourceOffset) || 0);
        const sourceEnd = Math.max(sourceStart + 0.001, sourceStart + totalSourceDelta);
        source.buffer = createReversedAudioSlice(offlineCtx, asset.audioBuffer, sourceStart, sourceEnd);
      } else {
        source.buffer = asset.audioBuffer;
      }

      const gainNode = offlineCtx.createGain();
      const volPct = getAnimVal(clip, 'volume', 100) / 100;
      
      const fadeIn = clip.fadeIn || 0;
      const fadeOut = clip.fadeOut || 0;
      const startTime = clip.start;
      const duration = clip.duration;
      const endTime = startTime + duration;

      gainNode.gain.setValueAtTime(0, startTime);
      if (fadeIn > 0) {
        gainNode.gain.linearRampToValueAtTime(volPct, startTime + Math.min(fadeIn, duration));
      } else {
        gainNode.gain.setValueAtTime(volPct, startTime);
      }

      if (fadeOut > 0) {
        gainNode.gain.setValueAtTime(volPct, Math.max(startTime, endTime - fadeOut));
        gainNode.gain.linearRampToValueAtTime(0, endTime);
      }

      source.connect(gainNode);
      connectAudioEffectChain(offlineCtx, gainNode, clip, masterGain, { timelineStart: startTime, timelineEnd: endTime, contextOffset: 0 });

      const offset = clipRate < 0 ? 0 : (clip.sourceOffset || 0);
      source.start(startTime, offset, clipRate < 0 ? source.buffer.duration : totalSourceDelta);
    } catch (err) {
      console.warn("Audio clip render skipped:", clip.name, err);
    }
  }

  return await offlineCtx.startRendering();
}


function createReversedAudioSlice(audioContext, sourceBuffer, sourceStart, sourceEnd) {
  const sampleRate = sourceBuffer.sampleRate;
  const startFrame = Math.max(0, Math.min(sourceBuffer.length - 1, Math.floor(sourceStart * sampleRate)));
  const endFrame = Math.max(startFrame + 1, Math.min(sourceBuffer.length, Math.ceil(sourceEnd * sampleRate)));
  const length = Math.max(1, endFrame - startFrame);
  const reversed = audioContext.createBuffer(sourceBuffer.numberOfChannels, length, sampleRate);
  for (let channel = 0; channel < sourceBuffer.numberOfChannels; channel++) {
    const src = sourceBuffer.getChannelData(channel);
    const dst = reversed.getChannelData(channel);
    for (let i = 0; i < length; i++) dst[i] = src[endFrame - 1 - i];
  }
  return reversed;
}

function createAudioSlice(audioContext, sourceBuffer, sourceStart, sourceEnd) {
  const sr = sourceBuffer.sampleRate;
  const startFrame = Math.max(0, Math.min(sourceBuffer.length - 1, Math.floor(sourceStart * sr)));
  const endFrame = Math.max(startFrame + 1, Math.min(sourceBuffer.length, Math.ceil(sourceEnd * sr)));
  const length = endFrame - startFrame;
  const slice = audioContext.createBuffer(sourceBuffer.numberOfChannels, length, sr);
  for (let ch = 0; ch < sourceBuffer.numberOfChannels; ch++) slice.copyToChannel(sourceBuffer.getChannelData(ch).subarray(startFrame, endFrame), ch);
  return slice;
}

// WSOLA方式：先にリサンプリングして音程を変え、その後に時間伸縮して元の長さへ戻す。
// 旧処理のように同じ位置からグレインを重ね続けず、相関の高い位置を探索して接続する。
function pitchShiftAudioBuffer(audioContext, inputBuffer, semitones) {
  const shift = Math.max(-24, Math.min(24, Number(semitones) || 0));
  if (Math.abs(shift) < 0.001) return inputBuffer;
  const ratio = Math.pow(2, shift / 12);
  const channels = inputBuffer.numberOfChannels;
  const sampleRate = inputBuffer.sampleRate;
  const targetLength = inputBuffer.length;
  const intermediateLength = Math.max(1, Math.round(targetLength / ratio));
  const intermediate = Array.from({ length: channels }, () => new Float32Array(intermediateLength));
  // リサンプリングで音程を変更する（ratio > 1 は高音化）。
  for (let ch = 0; ch < channels; ch++) {
    const src = inputBuffer.getChannelData(ch);
    const dst = intermediate[ch];
    for (let i = 0; i < intermediateLength; i++) {
      const pos = Math.min(targetLength - 1, i * ratio);
      const i0 = Math.floor(pos), frac = pos - i0;
      dst[i] = src[i0] * (1 - frac) + src[Math.min(targetLength - 1, i0 + 1)] * frac;
    }
  }
  // WSOLAで中間バッファを targetLength へ時間伸縮する。
  const output = audioContext.createBuffer(channels, targetLength, sampleRate);
  const windowSize = Math.min(2048, Math.max(512, Math.floor(sampleRate * 0.042)));
  const synthesisHop = Math.max(128, Math.floor(windowSize / 2));
  const overlap = windowSize - synthesisHop;
  const stretch = targetLength / intermediateLength;
  const analysisHop = synthesisHop / Math.max(0.01, stretch);
  const searchRadius = Math.min(512, Math.max(64, Math.floor(sampleRate * 0.008)));
  const window = new Float32Array(windowSize);
  for (let i = 0; i < windowSize; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / Math.max(1, windowSize - 1));
  const weights = new Float32Array(targetLength);
  const outChannels = Array.from({ length: channels }, (_, ch) => output.getChannelData(ch));
  let previousAnalysis = 0;
  let first = true;
  for (let outStart = 0; outStart < targetLength; outStart += synthesisHop) {
    const expected = first ? 0 : Math.round(outStart / stretch);
    let best = Math.max(0, Math.min(Math.max(0, intermediateLength - windowSize), expected));
    if (!first && overlap > 0) {
      let bestScore = -Infinity;
      const minCandidate = Math.max(0, expected - searchRadius);
      const maxCandidate = Math.min(Math.max(0, intermediateLength - windowSize), expected + searchRadius);
      const ref = outChannels[0];
      const src = intermediate[0];
      for (let candidate = minCandidate; candidate <= maxCandidate; candidate += 8) {
        let dot = 0, aa = 0, bb = 0;
        for (let j = 0; j < overlap; j += 8) {
          const a = ref[outStart + j] || 0;
          const b = src[candidate + j] || 0;
          dot += a * b; aa += a * a; bb += b * b;
        }
        const score = dot / Math.sqrt(Math.max(1e-12, aa * bb));
        if (score > bestScore) { bestScore = score; best = candidate; }
      }
    }
    const count = Math.min(windowSize, targetLength - outStart, intermediateLength - best);
    if (count <= 0) break;
    for (let j = 0; j < count; j++) {
      const w = window[j];
      weights[outStart + j] += w;
      for (let ch = 0; ch < channels; ch++) outChannels[ch][outStart + j] += intermediate[ch][best + j] * w;
    }
    previousAnalysis = best;
    first = false;
  }
  for (let ch = 0; ch < channels; ch++) {
    const dst = outChannels[ch];
    for (let i = 0; i < targetLength; i++) dst[i] = weights[i] > 1e-5 ? dst[i] / weights[i] : 0;
  }
  return output;
}

async function renderOfflineAudioChunkLowMemory(chunkStart, chunkDuration) {
  const sampleRate = 48000;
  const frameCount = Math.max(1, Math.ceil(sampleRate * chunkDuration));
  const mixedLeft = new Float32Array(frameCount);
  const mixedRight = new Float32Array(frameCount);
  const chunkEnd = chunkStart + chunkDuration;
  const audioClips = project.clips.filter(clip => clip.type === 'video' || clip.type === 'audio');

  // 1クリップずつ独立レンダリングし、デコード済み素材を複数本同時に保持しない。
  for (const clip of audioClips) {
    const clipEnd = clip.start + clip.duration;
    const overlapStart = Math.max(chunkStart, clip.start);
    const overlapEnd = Math.min(chunkEnd, clipEnd);
    if (overlapEnd <= overlapStart) continue;
    const asset = assets[clip.assetId];
    if (!asset?.blob) continue;
    let rendered = null;
    try {
      const offlineCtx = new OfflineAudioContext(2, frameCount, sampleRate);
      if (!asset.audioBuffer) asset.audioBuffer = await offlineCtx.decodeAudioData(await asset.blob.arrayBuffer());
      const playbackSegments = [{ start: overlapStart, end: overlapEnd }];
      const initialRate = getClipPlaybackRate(clip, overlapStart);
      const finalRate = getClipPlaybackRate(clip, Math.max(overlapStart, overlapEnd - 0.001));
      if (initialRate * finalRate < 0) {
        let low = overlapStart, high = overlapEnd;
        const initialSign = Math.sign(initialRate);
        for (let i = 0; i < 24; i++) {
          const middle = (low + high) / 2;
          if (Math.sign(getClipPlaybackRate(clip, middle)) === initialSign) low = middle; else high = middle;
        }
        const crossing = (low + high) / 2;
        playbackSegments.splice(0, 1, { start: overlapStart, end: crossing }, { start: crossing, end: overlapEnd });
      }
      const masterGain = offlineCtx.createGain();
      masterGain.gain.value = 1;
      masterGain.connect(offlineCtx.destination);
      const gainNode = offlineCtx.createGain();
      const volume = getAnimVal(clip, 'volume', 100) / 100;
      const fadeIn = Math.max(0, clip.fadeIn || 0), fadeOut = Math.max(0, clip.fadeOut || 0);
      const gainAt = t => volume * (fadeIn > 0 ? Math.max(0, Math.min(1, (t - clip.start) / fadeIn)) : 1) * (fadeOut > 0 ? Math.max(0, Math.min(1, (clipEnd - t) / fadeOut)) : 1);
      gainNode.gain.setValueAtTime(gainAt(overlapStart), overlapStart - chunkStart);
      [clip.start + fadeIn, clipEnd - fadeOut, clipEnd].filter(t => t > overlapStart && t < overlapEnd).sort((a,b)=>a-b).forEach(t => gainNode.gain.linearRampToValueAtTime(gainAt(t), t - chunkStart));
      connectAudioEffectChain(offlineCtx, gainNode, clip, masterGain, { timelineStart: overlapStart, timelineEnd: overlapEnd, contextOffset: -chunkStart });

      for (const segment of playbackSegments) {
        if (segment.end - segment.start <= 0.00001) continue;
        const directionRate = getClipPlaybackRate(clip, (segment.start + segment.end) / 2);
        const rateAtStart = getClipPlaybackRate(clip, segment.start);
        const rateAtEnd = getClipPlaybackRate(clip, Math.max(segment.start, segment.end - 0.0001));
        const sourceA = getClipSourceTime(clip, segment.start, asset.audioBuffer.duration);
        const sourceB = getClipSourceTime(clip, segment.end, asset.audioBuffer.duration);
        const pitchEffect = (Array.isArray(clip.audioEffects) ? clip.audioEffects : []).find(effect => effect?.type === 'pitch' && effect.enabled !== false);
        const pitchMode = pitchEffect?.mode || 'preserve';
        const pitchSemitones = pitchEffect ? getEffectAnimValueAt(pitchEffect, 'semitones', clip, (segment.start + segment.end) / 2, 0) : 0;
        const pitchSemitonesStart = pitchEffect ? getEffectAnimValueAt(pitchEffect, 'semitones', clip, segment.start, 0) : 0;
        const pitchSemitonesEnd = pitchEffect ? getEffectAnimValueAt(pitchEffect, 'semitones', clip, segment.end, 0) : 0;
        let sourceBuffer = directionRate < 0
          ? createReversedAudioSlice(offlineCtx, asset.audioBuffer, Math.min(sourceA, sourceB), Math.max(sourceA, sourceB))
          : createAudioSlice(offlineCtx, asset.audioBuffer, Math.min(sourceA, sourceB), Math.max(sourceA, sourceB));
        const averageBaseRate = getAverageAbsoluteBasePlaybackRate(clip, segment.start, segment.end);
        const speedCompensation = -12 * Math.log2(Math.max(0.01, averageBaseRate));
        const preservePitchOffset = pitchEffect && pitchMode === 'preserve' ? pitchSemitones : 0;
        const correctionSemitones = Math.max(-36, Math.min(36, speedCompensation + preservePitchOffset));
        if (Math.abs(correctionSemitones) > 0.001) sourceBuffer = pitchShiftAudioBuffer(offlineCtx, sourceBuffer, correctionSemitones);
        const source = offlineCtx.createBufferSource();
        source.buffer = sourceBuffer;
        const pitchRateStart = pitchEffect && pitchMode === 'linked' ? Math.pow(2, pitchSemitonesStart / 12) : 1;
        const pitchRateEnd = pitchEffect && pitchMode === 'linked' ? Math.pow(2, pitchSemitonesEnd / 12) : 1;
        source.playbackRate.setValueAtTime(Math.max(0.01, Math.abs(rateAtStart) * pitchRateStart), segment.start - chunkStart);
        if (Math.abs(rateAtEnd - rateAtStart) > 0.0001 || Math.abs(pitchRateEnd - pitchRateStart) > 0.0001) source.playbackRate.linearRampToValueAtTime(Math.max(0.01, Math.abs(rateAtEnd) * pitchRateEnd), segment.end - chunkStart);
        source.connect(gainNode);
        source.start(segment.start - chunkStart, 0, Math.max(0.0001, sourceBuffer.duration));
        source.stop(Math.max(segment.start - chunkStart + 0.001, segment.end - chunkStart));
      }
      rendered = await offlineCtx.startRendering();
      const left = rendered.getChannelData(0);
      const right = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : left;
      for (let i = 0; i < frameCount; i++) { mixedLeft[i] += left[i] || 0; mixedRight[i] += right[i] || 0; }
    } catch (error) {
      console.warn('低メモリ音声処理でクリップをスキップ:', clip.name, error);
    } finally {
      asset.audioBuffer = null;
      asset.reverseAudioBuffer = null;
      rendered = null;
    }
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  // クリップを個別処理した後に合成し、最後に全体リミッターを適用する。
  const masterCtx = new OfflineAudioContext(2, frameCount, sampleRate);
  const mixBuffer = masterCtx.createBuffer(2, frameCount, sampleRate);
  mixBuffer.copyToChannel(mixedLeft, 0);
  mixBuffer.copyToChannel(mixedRight, 1);
  const source = masterCtx.createBufferSource(); source.buffer = mixBuffer;
  const limiterEnabled = document.getElementById('exportLimiterEnabled')?.checked ?? true;
  if (limiterEnabled) {
    const limiter = masterCtx.createDynamicsCompressor();
    limiter.threshold.value = -1; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.003; limiter.release.value = 0.08;
    source.connect(limiter); limiter.connect(masterCtx.destination);
  } else source.connect(masterCtx.destination);
  source.start(0);
  return masterCtx.startRendering();
}

async function renderOfflineAudioChunk(chunkStart, chunkDuration, lowMemoryMode = false) {
  if (lowMemoryMode) return renderOfflineAudioChunkLowMemory(chunkStart, chunkDuration);
  const sampleRate = 48000;
  const frameCount = Math.max(1, Math.ceil(sampleRate * chunkDuration));
  const offlineCtx = new OfflineAudioContext(2, frameCount, sampleRate);
  // 100%超の音量差を維持し、必要な場合だけ任意のピークリミッターを通す。
  const masterGain = offlineCtx.createGain();
  masterGain.gain.value = 1.0;
  const limiterEnabled = document.getElementById('exportLimiterEnabled')?.checked ?? true;
  if (limiterEnabled) {
    const limiter = offlineCtx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.08;
    masterGain.connect(limiter);
    limiter.connect(offlineCtx.destination);
  } else {
    masterGain.connect(offlineCtx.destination);
  }

  const chunkEnd = chunkStart + chunkDuration;
  const audioClips = project.clips.filter(c => c.type === 'video' || c.type === 'audio');
  for (const clip of audioClips) {
    const clipEnd = clip.start + clip.duration;
    const overlapStart = Math.max(chunkStart, clip.start);
    const overlapEnd = Math.min(chunkEnd, clipEnd);
    if (overlapEnd <= overlapStart) continue;
    const asset = assets[clip.assetId];
    if (!asset || !asset.blob) continue;
    try {
      if (!asset.audioBuffer) {
        const bytes = await asset.blob.arrayBuffer();
        asset.audioBuffer = await offlineCtx.decodeAudioData(bytes);
      }
      const playbackSegments = [{ start: overlapStart, end: overlapEnd }];
      const initialRate = getClipPlaybackRate(clip, overlapStart);
      const finalRate = getClipPlaybackRate(clip, Math.max(overlapStart, overlapEnd - 0.001));
      if (initialRate * finalRate < 0) {
        let low = overlapStart, high = overlapEnd;
        const initialSign = Math.sign(initialRate);
        for (let i = 0; i < 24; i++) {
          const middle = (low + high) / 2;
          if (Math.sign(getClipPlaybackRate(clip, middle)) === initialSign) low = middle;
          else high = middle;
        }
        const crossing = (low + high) / 2;
        playbackSegments.splice(0, 1,
          { start: overlapStart, end: crossing },
          { start: crossing, end: overlapEnd }
        );
      }
      const gainNode = offlineCtx.createGain();
      const volume = getAnimVal(clip, 'volume', 100) / 100;
      const fadeIn = Math.max(0, clip.fadeIn || 0);
      const fadeOut = Math.max(0, clip.fadeOut || 0);
      const gainAt = (t) => {
        const inFactor = fadeIn > 0 ? Math.max(0, Math.min(1, (t - clip.start) / fadeIn)) : 1;
        const outFactor = fadeOut > 0 ? Math.max(0, Math.min(1, (clipEnd - t) / fadeOut)) : 1;
        return volume * inFactor * outFactor;
      };
      const localStart = overlapStart - chunkStart;
      const localEnd = overlapEnd - chunkStart;
      gainNode.gain.setValueAtTime(gainAt(overlapStart), localStart);
      const boundaries = [clip.start + fadeIn, clipEnd - fadeOut, clipEnd]
        .filter(t => t > overlapStart && t < overlapEnd).sort((a, b) => a - b);
      for (const t of boundaries) gainNode.gain.linearRampToValueAtTime(gainAt(t), t - chunkStart);
      connectAudioEffectChain(offlineCtx, gainNode, clip, masterGain, { timelineStart: overlapStart, timelineEnd: overlapEnd, contextOffset: -chunkStart });
      playbackSegments.forEach(segment => {
        if (segment.end - segment.start <= 0.00001) return;
        const directionRate = getClipPlaybackRate(clip, (segment.start + segment.end) / 2);
        const rateAtStart = getClipPlaybackRate(clip, segment.start);
        const rateAtEnd = getClipPlaybackRate(clip, Math.max(segment.start, segment.end - 0.0001));
        const source = offlineCtx.createBufferSource();
        const sourceA = getClipSourceTime(clip, segment.start, asset.audioBuffer.duration);
        const sourceB = getClipSourceTime(clip, segment.end, asset.audioBuffer.duration);
        const pitchEffect = (Array.isArray(clip.audioEffects) ? clip.audioEffects : []).find(effect => effect?.type === 'pitch' && effect.enabled !== false);
        const pitchMode = pitchEffect?.mode || 'preserve';
        const pitchSemitones = pitchEffect ? getEffectAnimValueAt(pitchEffect, 'semitones', clip, (segment.start + segment.end) / 2, 0) : 0;
        const pitchSemitonesStart = pitchEffect ? getEffectAnimValueAt(pitchEffect, 'semitones', clip, segment.start, 0) : 0;
        const pitchSemitonesEnd = pitchEffect ? getEffectAnimValueAt(pitchEffect, 'semitones', clip, segment.end, 0) : 0;
        let sourceBuffer;
        if (directionRate < 0) sourceBuffer = createReversedAudioSlice(offlineCtx, asset.audioBuffer, Math.min(sourceA, sourceB), Math.max(sourceA, sourceB));
        else sourceBuffer = createAudioSlice(offlineCtx, asset.audioBuffer, Math.min(sourceA, sourceB), Math.max(sourceA, sourceB));
        const averageBaseRate = getAverageAbsoluteBasePlaybackRate(clip, segment.start, segment.end);
        const speedCompensation = -12 * Math.log2(Math.max(0.01, averageBaseRate));
        const preservePitchOffset = pitchEffect && pitchMode === 'preserve' ? pitchSemitones : 0;
        const correctionSemitones = Math.max(-36, Math.min(36, speedCompensation + preservePitchOffset));
        if (Math.abs(correctionSemitones) > 0.001) sourceBuffer = pitchShiftAudioBuffer(offlineCtx, sourceBuffer, correctionSemitones);
        source.buffer = sourceBuffer;
        const pitchRateStart = pitchEffect && pitchMode === 'linked' ? Math.pow(2, pitchSemitonesStart / 12) : 1;
        const pitchRateEnd = pitchEffect && pitchMode === 'linked' ? Math.pow(2, pitchSemitonesEnd / 12) : 1;
        source.playbackRate.setValueAtTime(Math.max(0.01, Math.abs(rateAtStart) * pitchRateStart), segment.start - chunkStart);
        if (Math.abs(rateAtEnd - rateAtStart) > 0.0001 || Math.abs(pitchRateEnd - pitchRateStart) > 0.0001) source.playbackRate.linearRampToValueAtTime(Math.max(0.01, Math.abs(rateAtEnd) * pitchRateEnd), segment.end - chunkStart);
        source.connect(gainNode);
        source.start(segment.start - chunkStart, 0, Math.max(0.0001, sourceBuffer.duration));
        source.stop(Math.max(segment.start - chunkStart + 0.001, segment.end - chunkStart));
      });
    } catch (err) {
      console.warn('音声区間のレンダリングをスキップ:', clip.name, err);
    }
  }
  return offlineCtx.startRendering();
}

async function startExport() {
  if (isExporting) return;
  if (isPlaying) pause();
  const mediaClips = project.clips.filter(clip => ['video','audio','image'].includes(clip.type));
  const missingClips = mediaClips.filter(clip => !assets[clip.assetId] || !assets[clip.assetId].element || ((clip.type === 'audio' || clip.type === 'video') && !assets[clip.assetId].blob));
  if (missingClips.length) {
    const names = [...new Set(missingClips.map(clip => clip.name || missingAssetsMeta.find(meta => meta.id === clip.assetId)?.name || clip.assetId || '名前不明'))];
    const missingAssetCount = new Set(missingClips.map(clip => clip.assetId || clip.name)).size;
    const list = names.slice(0, 12).map(name => `・${name}`).join('\n');
    const more = names.length > 12 ? `\nほか ${names.length - 12} 件` : '';
    const proceed = confirm(`不足している素材が ${missingAssetCount} 件あります。\n\n${list}${more}\n\n続行すると、不足素材の映像・音声だけを描画せず、それ以外の素材は通常どおり書き出します。\n続行しますか？`);
    if (!proceed) return;
  }
  const lowMemoryExport = confirm('書き出し方式を選択してください。\n\n［OK］低メモリ・完走優先（時間がかかります。小分け処理でメモリ負荷を抑えます）\n［キャンセル］従来方式（比較的高速）');
  if (typeof VideoEncoder === 'undefined') {
    alert('お使いのブラウザは WebCodecs API (VideoEncoder) に対応していません。Chrome/Edge/Safari等の最新ブラウザをご利用ください。');
    return;
  }
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    alert('このブラウザでは音声エンコードAPIを利用できません。');
    return;
  }

  const exportModal = document.getElementById('exportModal');
  const exportProgress = document.getElementById('exportProgress');
  const exportPercent = document.getElementById('exportPercent');
  const exportStatus = document.getElementById('exportStatus');
  exportCancelRequested = false;
  const exportCancelButton = document.getElementById('exportCancelBtn');
  if (exportCancelButton) { exportCancelButton.disabled = false; exportCancelButton.textContent = '書き出しをキャンセル'; }
  exportModal.style.display = 'flex';
  exportProgress.style.width = '0%';
  exportPercent.textContent = '0%';
  exportStatus.textContent = '同梱フォントを確認中...';
  isExporting = true;
  let audioEncoder = null;
  let videoEncoder = null;
  try {
    await ensureBundledFontsReady();
    throwIfExportCancelled();
  } catch (fontOrCancelError) {
    if (exportCancelRequested || fontOrCancelError?.name === 'AbortError') {
      exportStatus.textContent = '書き出しをキャンセルしました';
      exportPercent.textContent = 'キャンセル';
      isExporting = false;
      exportCancelRequested = false;
      if (exportCancelButton) { exportCancelButton.disabled = false; exportCancelButton.textContent = '書き出しをキャンセル'; }
      setTimeout(() => { if (exportModal) exportModal.style.display = 'none'; }, 900);
      return;
    }
    isExporting = false;
    exportModal.style.display = 'none';
    throw fontOrCancelError;
  }
  exportStatus.textContent = lowMemoryExport ? '低メモリ方式で書き出し用DBを準備中...' : '従来方式で書き出し用DBを準備中...';

  const exportId = `export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let exportSequence = 0;
  let pendingExportBatch = [];
  let exportWriteChain = Promise.resolve();
  let exportWriteError = null;
  let exportOutstandingChunks = 0;
  let audioChunkCount = 0;
  let videoChunkCount = 0;
  let finalUrl = null;
  const exportBatchLimit = lowMemoryExport ? 4 : 16;
  const exportOutstandingLimit = lowMemoryExport ? 8 : 32;
  const audioEncoderQueueLimit = lowMemoryExport ? 3 : 10;
  // 音程アニメーションのプレビューと書き出しで同じ時間粒度を使い、
  // 1秒ごとの小分けレンダリングで通常方式でも一時メモリを抑える。
  const audioSegmentSeconds = 1;

  const flushExportBatch = () => {
    if (!pendingExportBatch.length) return exportWriteChain;
    const batch = pendingExportBatch;
    pendingExportBatch = [];
    exportWriteChain = exportWriteChain.then(async () => {
      const savedCount = batch.length;
      try {
        await saveExportChunksBatchToDB(batch);
      } finally {
        // IndexedDB transaction完了後は、RAM側の一時チャンク配列と各バイト列を明示的に手放す。
        for (const record of batch) record.data = null;
        batch.length = 0;
        exportOutstandingChunks = Math.max(0, exportOutstandingChunks - savedCount);
      }
    }).catch(err => {
      exportWriteError = err;
    });
    return exportWriteChain;
  };
  const queueExportChunk = (track, chunk, isKey = false) => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    pendingExportBatch.push({
      id: `${exportId}:chunk:${exportSequence}`,
      exportId,
      sequence: exportSequence++,
      track,
      pts: chunk.timestamp / 1000,
      isKey: !!isKey,
      data
    });
    exportOutstandingChunks++;
    if (track === 1) videoChunkCount++;
    else audioChunkCount++;
    if (pendingExportBatch.length >= exportBatchLimit) flushExportBatch();
  };
  const drainExportWrites = async () => {
    await flushExportBatch();
    await exportWriteChain;
    if (exportWriteError) throw exportWriteError;
  };

  try {
    throwIfExportCancelled();
    const totalDuration = Math.max(project.duration, 0.1);
    const fps = Math.max(1, Math.min(120, Number(project.fps || document.getElementById('exportFpsSelect')?.value) || 30));
    project.fps = fps;
    const totalFrames = Math.ceil(totalDuration * fps);
    audioEncoder = new AudioEncoder({
      output: chunk => queueExportChunk(2, chunk, true),
      error: e => { exportWriteError = e || new Error('音声エンコードに失敗しました。'); }
    });
    audioEncoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });

    // 全尺のOfflineAudioContextを作らず、5秒ずつレンダリングする。
    // 素材のデコード済みPCMが長時間キャッシュされないよう、各区間のレンダリング後に必ず解放する。
    // 低メモリモードは1秒、従来モードは5秒単位で処理する。
    // 各区間の先頭でコンプレッサーの状態がリセットされる影響を減らすため、
    // 2区間目以降は直前250msもレンダリングし、先頭250msをエンコードせずに捨てる。
    // これにより区間境界の音声タイムスタンプは元のタイムライン位置を維持する。
    const audioPrerollSeconds = 0.25;
    const audioBoundaryCrossfadeFrames = 480; // 10ms。クリックノイズを抑える短い線形クロスフェード
    let heldAudioTail = null;
    let heldAudioTailTimestamp = 0;
    const encodeAudioArrays = (left, right, startFrame, endFrame, timestampSeconds) => {
      const frameChunkSize = 960;
      for (let offset = startFrame; offset < endFrame; offset += frameChunkSize) {
        const count = Math.min(frameChunkSize, endFrame - offset);
        if (count <= 0) continue;
        const pcmData = new Float32Array(count * 2);
        for (let i = 0; i < count; i++) {
          pcmData[i * 2] = Math.max(-1, Math.min(1, left[offset + i] || 0));
          pcmData[i * 2 + 1] = Math.max(-1, Math.min(1, right[offset + i] || 0));
        }
        const audioData = new AudioData({ format: 'f32', sampleRate: 48000, numberOfChannels: 2, numberOfFrames: count, timestamp: Math.round((timestampSeconds + (offset - startFrame) / 48000) * 1_000_000), data: pcmData });
        audioEncoder.encode(audioData); audioData.close();
      }
    };
    const totalAudioSegments = Math.ceil(totalDuration / audioSegmentSeconds);
    for (let segment = 0; segment < totalAudioSegments; segment++) {
      throwIfExportCancelled();
      const segmentStart = segment * audioSegmentSeconds;
      const segmentDuration = Math.min(audioSegmentSeconds, totalDuration - segmentStart);
      const prerollSeconds = segment > 0 ? Math.min(audioPrerollSeconds, segmentStart) : 0;
      const renderStart = segmentStart - prerollSeconds;
      const renderDuration = segmentDuration + prerollSeconds;
      const prerollFrames = Math.round(prerollSeconds * 48000);
      exportStatus.textContent = `音声を分割レンダリング中 (${segment + 1}/${totalAudioSegments})...`;
      const audioBuffer = await renderOfflineAudioChunk(renderStart, renderDuration, lowMemoryExport);
      throwIfExportCancelled();
      // OfflineAudioContextのレンダリング完了後は元素材のAudioBufferは不要。
      // 以前の「素材の最終使用時刻まで保持」では、長い素材が書き出し終了までRAMを占有し得た。
      for (const asset of Object.values(assets)) { asset.audioBuffer = null; asset.reverseAudioBuffer = null; }
      const channel0 = audioBuffer.getChannelData(0);
      const channel1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : channel0;
      const validStart = prerollFrames;
      const validEnd = Math.min(audioBuffer.length, validStart + Math.round(segmentDuration * 48000));
      const crossfadeFrames = Math.min(audioBoundaryCrossfadeFrames, Math.floor((validEnd - validStart) / 2), heldAudioTail ? heldAudioTail.left.length : audioBoundaryCrossfadeFrames);
      const nextTailStart = Math.max(validStart, validEnd - audioBoundaryCrossfadeFrames);
      if (heldAudioTail && crossfadeFrames > 0) {
        const blendLeft = new Float32Array(crossfadeFrames), blendRight = new Float32Array(crossfadeFrames);
        const previousOffset = heldAudioTail.left.length - crossfadeFrames;
        if (previousOffset > 0) {
          encodeAudioArrays(heldAudioTail.left, heldAudioTail.right, 0, previousOffset, heldAudioTailTimestamp);
        }
        for (let i = 0; i < crossfadeFrames; i++) {
          const t = (i + 0.5) / crossfadeFrames;
          const a = 1 - t, b = t;
          // 次区間のprerollに含まれる「同じ時刻」のPCMを使い、時間軸をずらさずに境界だけを混ぜる。
          blendLeft[i] = heldAudioTail.left[previousOffset + i] * a + channel0[validStart - crossfadeFrames + i] * b;
          blendRight[i] = heldAudioTail.right[previousOffset + i] * a + channel1[validStart - crossfadeFrames + i] * b;
        }
        encodeAudioArrays(blendLeft, blendRight, 0, crossfadeFrames, heldAudioTailTimestamp + previousOffset / 48000);
        encodeAudioArrays(channel0, channel1, validStart, nextTailStart, segmentStart);
      } else {
        encodeAudioArrays(channel0, channel1, validStart, nextTailStart, segmentStart);
      }
      const tailLength = Math.max(0, validEnd - nextTailStart);
      heldAudioTail = tailLength ? { left: channel0.slice(nextTailStart, validEnd), right: channel1.slice(nextTailStart, validEnd) } : null;
      heldAudioTailTimestamp = segmentStart + (nextTailStart - validStart) / 48000;
      while (audioEncoder.encodeQueueSize > audioEncoderQueueLimit) {
        throwIfExportCancelled();
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      if (exportOutstandingChunks > exportOutstandingLimit) await drainExportWrites();
      // 区間ごとに AudioEncoder.flush() すると、Opus エンコーダーの内部状態や
      // パケット出力の区切りが境界で不連続になる可能性があるため、ここでは flush しない。
      // AudioEncoder は全区間を通して同じインスタンスを使い、最後に一度だけ flush する。
      // 元素材のAudioBufferはレンダリング直後に解放済み。次区間では必要な素材だけ再デコードする。
      // これは書き出し時間と引き換えに、長尺素材のPCMを複数本保持し続ける状況を避ける。
      exportProgress.style.width = `${Math.floor(((segment + 1) / totalAudioSegments) * 15)}%`;
      exportPercent.textContent = `${Math.floor(((segment + 1) / totalAudioSegments) * 15)}%`;
    }
    if (heldAudioTail && heldAudioTail.left.length) {
      encodeAudioArrays(heldAudioTail.left, heldAudioTail.right, 0, heldAudioTail.left.length, heldAudioTailTimestamp);
      heldAudioTail = null;
    }
    await audioEncoder.flush();
    await drainExportWrites();
    audioEncoder.close();
    for (const asset of Object.values(assets)) { asset.audioBuffer = null; asset.reverseAudioBuffer = null; }

    videoEncoder = new VideoEncoder({
      output: chunk => queueExportChunk(1, chunk, chunk.type === 'key'),
      error: e => { exportWriteError = e || new Error('映像エンコードに失敗しました。'); }
    });
    videoEncoder.configure({ codec: 'vp8', width: canvas.width, height: canvas.height, bitrate: 8_000_000, framerate: fps });

    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex++) {
      throwIfExportCancelled();
      const targetTime = frameIndex / fps;
      currentTime = Math.min(targetTime, totalDuration);
      // 前フレームのスナップショットを閉じ、メモリを溜めない。
      for (const asset of Object.values(assets)) {
        if (asset.exportFrame) {
          try { asset.exportFrame.close(); } catch (_) {}
          asset.exportFrame = null;
        }
      }

      // 同じ素材を複数クリップが参照しても、1フレーム内では素材ごとに1回だけ取得する。
      // seeked後にVideoFrame相当のImageBitmapへ固定し、描画中にHTMLVideoElementの
      // 表示フレームが変わる/古いフレームを参照する競合を避ける。
      const activeVideoAssets = new Map();
      project.clips.forEach(clip => {
        if (clip.type !== 'video' || currentTime < clip.start || currentTime >= clip.start + clip.duration) return;
        const asset = assets[clip.assetId];
        if (!asset || !asset.element || asset.element.tagName !== 'VIDEO' || activeVideoAssets.has(asset.id)) return;
        const clipRate = getClipPlaybackRate(clip, currentTime);
        const videoTargetTime = getClipSourceTime(clip, currentTime, asset.duration);
        activeVideoAssets.set(asset.id, { asset, videoTargetTime });
      });
      // 高解像度素材が複数同時に有効な場合のデコード用メモリ急増を避け、1素材ずつフレームを固定する。
      for (const { asset, videoTargetTime } of activeVideoAssets.values()) {
        await waitForVideoSeek(asset.element, Math.max(0, Math.min(Math.max(0, (asset.duration || asset.element.duration || 0) - 0.02), videoTargetTime)));
        throwIfExportCancelled();
        if (lowMemoryExport) {
          // 低メモリ方式ではHTMLVideoElement自体を描画元として使い、追加のフレームBitmapを作らない。
          asset.exportFrame = asset.element;
          continue;
        }
        if (typeof createImageBitmap !== 'function') {
          throw new Error('このブラウザでは安全な映像フレーム固定処理（createImageBitmap）が利用できません。');
        }
        let bitmap = null;
        let bitmapError = null;
        for (let attempt = 0; attempt < 3 && !bitmap; attempt++) {
          try {
            bitmap = await createImageBitmap(asset.element);
          } catch (error) {
            bitmapError = error;
            if (attempt < 2) {
              await new Promise(resolve => setTimeout(resolve, 80 * (attempt + 1)));
              await waitForVideoSeek(asset.element, Math.max(0, Math.min(Math.max(0, (asset.duration || asset.element.duration || 0) - 0.02), videoTargetTime)));
            }
          }
        }
        if (!bitmap) throw new Error(`「${asset.name || '動画素材'}」のフレームを固定できませんでした: ${bitmapError?.message || '不明なデコードエラー'}`);
        asset.exportFrame = bitmap;
      }
      await prepareGifFramesForTime(currentTime, lowMemoryExport);
      renderCanvas(true);
      const timestampUs = Math.round(frameIndex * (1_000_000 / fps));
      const videoFrame = new VideoFrame(canvas, { timestamp: timestampUs });
      // Canvasへ描画しVideoFrameを生成した時点でスナップショットは不要。次フレームまで保持しない。
      for (const asset of Object.values(assets)) {
        if (asset.exportFrame) { try { asset.exportFrame.close(); } catch (_) {} asset.exportFrame = null; }
      }
      try {
        videoEncoder.encode(videoFrame, { keyFrame: frameIndex % fps === 0 });
      } finally {
        videoFrame.close();
      }
      while (videoEncoder.encodeQueueSize > 1) {
        throwIfExportCancelled();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (pendingExportBatch.length >= exportBatchLimit) await flushExportBatch();
      if (exportOutstandingChunks > exportOutstandingLimit) await drainExportWrites();
      const progress = 15 + Math.floor(((frameIndex + 1) / totalFrames) * 70);
      exportProgress.style.width = `${Math.min(85, progress)}%`;
      exportPercent.textContent = `${Math.min(85, progress)}%`;
      exportStatus.textContent = `映像フレームを書き出し中 (${frameIndex + 1}/${totalFrames} - ${currentTime.toFixed(1)}s / ${totalDuration.toFixed(1)}s)`;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    await videoEncoder.flush();
    await drainExportWrites();
    videoEncoder.close();
    if (exportWriteError) throw exportWriteError;
    if (videoChunkCount === 0) throw new Error('映像チャンクが生成されませんでした。');

    throwIfExportCancelled();
    exportStatus.textContent = 'IndexedDB上でWebMを組み立て中...';
    exportProgress.style.width = '90%';
    exportPercent.textContent = '90%';
    await assembleWebMClustersInDB(exportId, canvas.width, canvas.height, totalDuration, audioChunkCount > 0, () => exportCancelRequested);
    throwIfExportCancelled();
    exportStatus.textContent = '完成ファイルを準備中...';
    const finalBlob = await createWebMBlobFromExportDB(exportId, () => exportCancelRequested);
    throwIfExportCancelled();
    finalUrl = URL.createObjectURL(finalBlob);
    const a = document.createElement('a');
    a.href = finalUrl;
    a.download = `gmm_export_${Date.now()}.webm`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    exportProgress.style.width = '100%';
    exportPercent.textContent = '100%';
    exportStatus.textContent = '書き出し完了';
    try { await clearExportSessionFromDB(exportId); }
    catch (cleanupErr) { console.warn('書き出し完了後の一時データ削除に失敗:', cleanupErr); }
    setTimeout(() => { if (finalUrl) URL.revokeObjectURL(finalUrl); }, 60000);
    for (const asset of Object.values(assets)) {
      if (asset.exportFrame) { try { asset.exportFrame.close(); } catch (_) {} asset.exportFrame = null; }
    }
    exportModal.style.display = 'none';
    isExporting = false;
    exportCancelRequested = false;
    if (exportCancelButton) { exportCancelButton.disabled = false; exportCancelButton.textContent = '書き出しをキャンセル'; }
    currentTime = 0;
    updatePlayheadPosition();
    syncElements();
    renderCanvas();
    releaseExportScratchMemory();
  } catch (err) {
    const wasCancelled = exportCancelRequested || err?.name === 'AbortError';
    if (wasCancelled) console.info('Export cancelled by user.');
    else console.error('Export error:', err);
    try { if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close(); } catch (_) {}
    try { if (videoEncoder && videoEncoder.state !== 'closed') videoEncoder.close(); } catch (_) {}
    try { await drainExportWrites(); } catch (_) {}
    try { await clearExportSessionFromDB(exportId); } catch (cleanupErr) { console.warn('書き出し一時データの削除に失敗:', cleanupErr); }
    if (finalUrl) URL.revokeObjectURL(finalUrl);
    for (const asset of Object.values(assets)) {
      if (asset.exportFrame) { try { asset.exportFrame.close(); } catch (_) {} asset.exportFrame = null; }
      asset.audioBuffer = null;
      asset.reverseAudioBuffer = null;
    }
    if (wasCancelled) {
      exportStatus.textContent = '書き出しをキャンセルしました';
      exportPercent.textContent = 'キャンセル';
      exportProgress.style.width = '0%';
      if (exportCancelButton) { exportCancelButton.disabled = false; exportCancelButton.textContent = '書き出しをキャンセル'; }
      setTimeout(() => { if (exportModal) exportModal.style.display = 'none'; }, 900);
    } else {
      alert('動画書き出し処理中にエラーが発生しました: ' + err.message);
      exportStatus.textContent = '書き出しに失敗しました';
      exportModal.style.display = 'none';
      if (exportCancelButton) { exportCancelButton.disabled = false; exportCancelButton.textContent = '書き出しをキャンセル'; }
    }
    isExporting = false;
    exportCancelRequested = false;
    releaseExportScratchMemory();
  }
}

function renderTracksUI() {
  trackHeaders.innerHTML = '';
  const spacer = document.createElement('div');
  spacer.className = 'track-header-ruler-spacer';
  trackHeaders.appendChild(spacer);

  const existingRows = tracksContent.querySelectorAll('.track-row');
  existingRows.forEach(row => row.remove());

  project.tracks.forEach((track, index) => {
    const header = document.createElement('div');
    header.className = 'track-header';
    header.draggable = true;
    header.dataset.index = index;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'track-name-span';
    nameSpan.textContent = track.name;
    nameSpan.title = 'クリックして名前を変更';

    nameSpan.addEventListener('click', (e) => {
      e.stopPropagation();
      const input = document.createElement('input');
      input.type = 'text';
      input.value = track.name;
      input.style.width = '80px';
      input.style.fontSize = '0.72rem';

      const finishEditing = () => {
        const newName = input.value.trim();
        if (newName && newName !== track.name) {
          saveUndoState();
          track.name = newName;
        }
        // renderTracksUI() は既存の .track-row を作り直すため、
        // 直後にクリップも再描画しないとタイムライン上の全アイテムが
        // 一時的に消えたように見える。
        renderTracksUI();
        renderTimelineClips();
        updateClipPropsUI();
        renderCanvas();
      };

      input.addEventListener('blur', finishEditing);
      input.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter') finishEditing();
      });

      nameSpan.replaceWith(input);
      input.focus();
      input.select();
    });

    const delBtn = document.createElement('button');
    delBtn.style.cssText = 'padding:0px 4px; font-size:0.6rem;';
    delBtn.className = 'danger';
    delBtn.textContent = '×';
    delBtn.onclick = (e) => {
      e.stopPropagation();
      removeTrack(track.id);
    };

    header.appendChild(nameSpan);
    header.appendChild(delBtn);

    header.addEventListener('dragstart', (e) => {
      draggedTrackIndex = index;
      header.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });

    header.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    });

    header.addEventListener('drop', (e) => {
      e.preventDefault();
      if (draggedTrackIndex === null || draggedTrackIndex === index) return;
      saveUndoState();
      const movedTrack = project.tracks.splice(draggedTrackIndex, 1)[0];
      project.tracks.splice(index, 0, movedTrack);
      draggedTrackIndex = null;
      renderTracksUI();
      renderTimelineClips();
      renderCanvas();
    });

    header.addEventListener('dragend', () => {
      header.classList.remove('dragging');
      draggedTrackIndex = null;
    });

    trackHeaders.appendChild(header);

    const row = document.createElement('div');
    row.className = 'track-row';
    row.dataset.trackId = track.id;
    tracksContent.appendChild(row);
  });

  updateTrackSelectOptions();
  installTimelineMarqueeSelection();
}

// タイムラインの空白をドラッグして範囲選択。Ctrl/Cmd併用で既存選択へ追加。
function installTimelineMarqueeSelection() {
  if (!tracksContent || tracksContent.dataset.marqueeSelectionInstalled === '1') return;
  tracksContent.dataset.marqueeSelectionInstalled = '1';
  let marquee = null, startX = 0, startY = 0, additive = false, didMove = false;
  let baseSelection = new Set();
  let lastBox = { left: 0, top: 0, right: 0, bottom: 0 };
  const pointAt = (x, y) => {
    const rect = tracksContent.getBoundingClientRect();
    return { x: x - rect.left, y: y - rect.top };
  };
  const onMove = (e) => {
    if (!marquee) return;
    const p = pointAt(e.clientX, e.clientY);
    lastBox = { left: Math.min(startX, p.x), top: Math.min(startY, p.y),
      right: Math.max(startX, p.x), bottom: Math.max(startY, p.y) };
    didMove = didMove || Math.abs(p.x - startX) + Math.abs(p.y - startY) > 4;
    Object.assign(marquee.style, { left: `${lastBox.left}px`, top: `${lastBox.top}px`,
      width: `${lastBox.right - lastBox.left}px`, height: `${lastBox.bottom - lastBox.top}px` });
  };
  const onUp = () => {
    if (!marquee) return;
    marquee.remove(); marquee = null;
    document.body.style.userSelect = '';
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    if (!didMove) {
      // 空白の単クリックは選択解除に加え、その位置へ再生ヘッドを移動。
      // ドラッグ操作は従来どおり範囲選択として扱う。
      if (!additive) {
        if (isPlaying) pause();
        currentTime = Math.max(0, Math.min(project.duration, startX / pxPerSec));
        if (isSnapEnabled) {
          const snapDistanceSec = 10 / pxPerSec;
          let nearest = currentTime, minDiff = snapDistanceSec;
          project.clips.forEach(c => [c.start, c.start + c.duration].forEach(t => {
            const diff = Math.abs(t - currentTime);
            if (diff < minDiff) { minDiff = diff; nearest = t; }
          }));
          currentTime = nearest;
        }
        selectedClipIds = new Set();
        updatePlayheadPosition(); syncElements(); updateClipPropsUI(); updateTimelineSelectionClasses(); renderCanvas();
      }
      return;
    }
    const next = additive ? new Set(baseSelection) : new Set();
    document.querySelectorAll('.timeline-clip').forEach(el => {
      const r = el.getBoundingClientRect(), p = pointAt(r.left, r.top);
      if (p.x + r.width >= lastBox.left && p.x <= lastBox.right &&
          p.y + r.height >= lastBox.top && p.y <= lastBox.bottom) {
        const clip = project.clips.find(c => c.id === el.dataset.clipId);
        if (clip) next.add(clip.id);
      }
    });
    selectedClipIds = next;
    updateClipPropsUI(); updateTimelineSelectionClasses(); renderCanvas();
  };
  const onCancel = () => {
    if (!marquee) return;
    marquee.remove(); marquee = null;
    document.body.style.userSelect = '';
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
  };
  tracksContent.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.timeline-clip') || e.target.closest('.playhead')) return;
    const p = pointAt(e.clientX, e.clientY);
    startX = p.x; startY = p.y; additive = e.ctrlKey || e.metaKey;
    baseSelection = new Set(selectedClipIds); didMove = false;
    marquee = document.createElement('div'); marquee.className = 'timeline-selection-box';
    marquee.style.left = `${startX}px`; marquee.style.top = `${startY}px`;
    tracksContent.appendChild(marquee);
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    if (e.pointerType !== 'touch') e.preventDefault();
  });
}

function updateTrackSelectOptions() {
  propTrackSelect.innerHTML = '';
  project.tracks.forEach(track => {
    const opt = document.createElement('option');
    opt.value = track.id;
    opt.textContent = track.name;
    propTrackSelect.appendChild(opt);
  });
  const newOpt = document.createElement('option');
  newOpt.value = 'NEW_TRACK';
  newOpt.textContent = '＋ 新規トラックを作成';
  propTrackSelect.appendChild(newOpt);
}

document.getElementById('addTrackBtn').addEventListener('click', () => {
  saveUndoState();
  addNewTrack();
});

function addNewTrack() {
  const count = project.tracks.length + 1;
  const newTrack = {
    id: 'track_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
    name: `トラック ${count}`
  };
  project.tracks.unshift(newTrack);
  if (!isBulkClipMutation) {
    renderTracksUI();
    renderTimelineClips();
  }
  return newTrack.id;
}

window.removeTrack = function(trackId) {
  if (project.tracks.length <= 1) {
    alert('最低1つのトラックが必要です。');
    return;
  }
  saveUndoState();
  project.tracks = project.tracks.filter(t => t.id !== trackId);
  project.clips = project.clips.filter(c => c.trackId !== trackId);
  recalcProjectDuration();
  updateTimelineScale();
  renderTracksUI();
  renderTimelineClips();
  renderCanvas();
};

function updateTimelineScale() {
  const requestedZoom = Number(zoomRange.value);
  pxPerSec = Math.max(5, Math.min(200, Number.isFinite(requestedZoom) ? requestedZoom : 30));
  const extraPadding = 60;
  const contentWidth = Math.ceil(project.duration * pxPerSec + extraPadding);
  tracksContent.style.width = `${contentWidth}px`;
  updatePlayheadPosition();
  drawRuler();
}

zoomRange.addEventListener('input', () => {
  updateTimelineScale();
  renderTimelineClips();
});

function drawRuler() {
  rulerCanvas.innerHTML = '';
  const step = project.duration <= 10 ? 1 : 2;
  for (let s = 0; s <= project.duration + 2; s += step) {
    const mark = document.createElement('div');
    mark.style.position = 'absolute';
    mark.style.left = `${s * pxPerSec}px`;
    mark.style.top = '2px';
    mark.style.fontSize = '9px';
    mark.style.color = '#777';
    mark.style.borderLeft = '1px solid #444';
    mark.style.paddingLeft = '2px';
    mark.style.height = '12px';
    mark.textContent = `${s}s`;
    rulerCanvas.appendChild(mark);
  }
}

function setupPlayheadDrag() {
  let isDraggingPlayhead = false;

  const updateTimeFromX = (clientX) => {
    const rect = tracksScrollArea.getBoundingClientRect();
    const clickX = clientX - rect.left + tracksScrollArea.scrollLeft;
    let targetTime = Math.max(0, Math.min(project.duration, clickX / pxPerSec));

    if (isSnapEnabled) {
      const snapDistanceSec = 10 / pxPerSec;
      let minDiff = Infinity;
      let bestSnap = targetTime;

      const targets = [0];
      project.clips.forEach(c => {
        targets.push(c.start);
        targets.push(c.start + c.duration);
      });

      for (let t of targets) {
        const diff = Math.abs(targetTime - t);
        if (diff < snapDistanceSec && diff < minDiff) {
          minDiff = diff;
          bestSnap = t;
        }
      }
      targetTime = bestSnap;
    }

    currentTime = targetTime;
    updatePlayheadPosition();
    syncElements();
    renderCanvas();
  };

  const onMouseDown = (e) => {
    if (isPlaying) pause();
    isDraggingPlayhead = true;
    updateTimeFromX(e.clientX);

    const onMouseMove = (me) => {
      if (isDraggingPlayhead) updateTimeFromX(me.clientX);
    };

    const onMouseUp = () => {
      isDraggingPlayhead = false;
      window.removeEventListener('pointermove', onMouseMove);
      window.removeEventListener('pointerup', onMouseUp);
      window.removeEventListener('pointercancel', onMouseUp);
    };

    window.addEventListener('pointermove', onMouseMove);
    window.addEventListener('pointerup', onMouseUp);
    window.addEventListener('pointercancel', onMouseUp);
  };

  rulerCanvas.addEventListener('pointerdown', onMouseDown);
  playheadHandle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    onMouseDown(e);
  });
}

function updatePlayheadPosition() {
  playhead.style.left = `${currentTime * pxPerSec}px`;
  if (!isEditingTimeInput) {
    timeInput.value = formatTime(currentTime);
  }
  timeTotal.textContent = formatTime(project.duration);
}

function formatTime(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
}

function parseTimeToSeconds(str) {
  if (!str) return 0;
  str = str.trim();
  if (str.includes(':')) {
    const parts = str.split(':');
    const m = parseFloat(parts[0]) || 0;
    const s = parseFloat(parts[1]) || 0;
    return m * 60 + s;
  }
  return parseFloat(str) || 0;
}

function setupTimeInputEvents() {
  timeInput.addEventListener('focus', () => { isEditingTimeInput = true; });
  timeInput.addEventListener('blur', () => {
    isEditingTimeInput = false;
    applyTimeInput();
  });
  timeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') timeInput.blur();
  });
}

function applyTimeInput() {
  const parsed = parseTimeToSeconds(timeInput.value);
  currentTime = Math.max(0, Math.min(project.duration, parsed));
  updatePlayheadPosition();
  syncElements();
  renderCanvas();
}

function getClipBounds(clip) {
  if (clip.type === 'video' || clip.type === 'image') {
    const asset = assets[clip.assetId];
    const v = asset ? asset.element : null;
    const vWidth = v ? (v.videoWidth || v.width || v.naturalWidth || canvas.width) : canvas.width;
    const vHeight = v ? (v.videoHeight || v.height || v.naturalHeight || canvas.height) : canvas.height;
    const scale = getAnimVal(clip, 'scale', 100) / 100;
    const fitScale = Math.min(canvas.width / vWidth, canvas.height / vHeight) * scale;
    const autoW = vWidth * fitScale;
    const autoH = vHeight * fitScale;
    const dw = Number.isFinite(Number(clip.mediaWidth)) && Number(clip.mediaWidth) > 0 ? Number(clip.mediaWidth) * scale : autoW;
    const dh = Number.isFinite(Number(clip.mediaHeight)) && Number(clip.mediaHeight) > 0 ? Number(clip.mediaHeight) * scale : autoH;
    const posX = getAnimVal(clip, 'posX', 50) / 100;
    const posY = getAnimVal(clip, 'posY', 50) / 100;
    const cx = canvas.width * posX;
    const cy = canvas.height * posY;
    return { cx, cy, width: dw, height: dh };
  } else if (clip.type === 'text') {
    const fontSize = getAnimVal(clip, 'fontSize', 60);
    const fontFamily = clip.fontFamily || 'sans-serif';
    const fontWeight = String(clip.fontWeight || '700');
      const fontThickness = getEffectiveFontThickness(clip);
    const fontStyle = clip.fontStyle || 'normal';
    const textStr = clip.text || '';
    const lines = textStr.split('\n');

    const posX = getAnimVal(clip, 'positionX', 50) / 100;
    const posY = getAnimVal(clip, 'positionY', 85) / 100;

    if (clip.isVertical) {
      const colWidth = fontSize * 1.2;
      const totalWidth = lines.length * colWidth;
      let maxChars = 0;
      lines.forEach(l => { if (l.length > maxChars) maxChars = l.length; });
      const textHeight = maxChars * fontSize * 1.1;

      let cx = canvas.width * posX;
      let cy = canvas.height * posY;

      const legacyAlign = clip.textAlign || 'center';
      const hAlign = clip.horizontalAlign || 'center';
      const vAlign = clip.verticalAlign || (legacyAlign === 'left' ? 'top' : legacyAlign === 'right' ? 'bottom' : 'middle');
      if (hAlign === 'left') cx += totalWidth / 2;
      else if (hAlign === 'right') cx -= totalWidth / 2;
      if (vAlign === 'top') cy += textHeight / 2;
      else if (vAlign === 'bottom') cy -= textHeight / 2;

      return {
        cx: Number.isFinite(cx) ? cx : canvas.width / 2,
        cy: Number.isFinite(cy) ? cy : canvas.height / 2,
        width: Number.isFinite(totalWidth) ? Math.max(12, totalWidth) : 12,
        height: Number.isFinite(textHeight) ? Math.max(12, textHeight) : 12
      };
    } else {
      ctx.save();
      ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
      let maxWidth = 0;
      lines.forEach(l => {
        const m = ctx.measureText(l);
        if (m.width > maxWidth) maxWidth = m.width;
      });
      ctx.restore();

      const textWidth = maxWidth || (fontSize * textStr.length);
      const textHeight = fontSize * 1.2 * lines.length;

      let cx = canvas.width * posX;
      const cy = canvas.height * posY;

      const hAlign = clip.horizontalAlign || clip.textAlign || 'center';
      const vAlign = clip.verticalAlign || 'middle';
      if (hAlign === 'left') cx += textWidth / 2;
      else if (hAlign === 'right') cx -= textWidth / 2;
      if (vAlign === 'top') cy += textHeight / 2;
      else if (vAlign === 'bottom') cy -= textHeight / 2;

      return {
        cx: Number.isFinite(cx) ? cx : canvas.width / 2,
        cy: Number.isFinite(cy) ? cy : canvas.height / 2,
        width: Number.isFinite(textWidth) ? Math.max(12, textWidth) : 12,
        height: Number.isFinite(textHeight) ? Math.max(12, textHeight) : 12
      };
    }
  } else if (clip.type === 'effect' || clip.type === 'shape') {
    const posX = getAnimVal(clip, 'posX', 50) / 100;
    const posY = getAnimVal(clip, 'posY', 50) / 100;
    const scaleX = getAnimVal(clip, 'scaleX', clip.type === 'effect' ? 30 : 20) / 100;
    const scaleY = getAnimVal(clip, 'scaleY', 20) / 100;

    const cx = canvas.width * posX;
    const cy = canvas.height * posY;
    const width = canvas.width * scaleX;
    const height = canvas.height * scaleY;

    return { cx, cy, width, height };
  }
  return null;
}

function applyChromaKey(sourceEl, keyColorHex, threshold) {
  try {
    const w = sourceEl.videoWidth || sourceEl.width || sourceEl.naturalWidth || 640;
    const h = sourceEl.videoHeight || sourceEl.height || sourceEl.naturalHeight || 360;

    if (w === 0 || h === 0) return sourceEl;

    if (chromaCanvas.width !== w || chromaCanvas.height !== h) {
      chromaCanvas.width = w;
      chromaCanvas.height = h;
    }

    chromaCtx.drawImage(sourceEl, 0, 0, w, h);
    const imgData = chromaCtx.getImageData(0, 0, w, h);
    const data = imgData.data;

    const rKey = parseInt(keyColorHex.substr(1, 2), 16);
    const gKey = parseInt(keyColorHex.substr(3, 2), 16);
    const bKey = parseInt(keyColorHex.substr(5, 2), 16);

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      const diff = Math.sqrt((r - rKey) ** 2 + (g - gKey) ** 2 + (b - bKey) ** 2);
      if (diff < threshold) {
        data[i + 3] = 0;
      }
    }

    chromaCtx.putImageData(imgData, 0, 0);
    return chromaCanvas;
  } catch (e) {
    console.warn("Canvas Security Errorのためクロマキーをバイパスしました:", e);
    return sourceEl;
  }
}

function getSyntheticFontWeightStroke(fontThickness) {
  const value = Number(fontThickness);
  return Number.isFinite(value) ? Math.max(0, Math.min(30, value)) : 0;
}

// Canvasがフォントごとの500～900を同じ太さに描画する環境でも差が出るよう、
// ウェイトに応じた追加ストロークを文字サイズ比例で加える。
function getFontWeightExpansion(fontWeight, fontSize) {
  const weight = Math.max(400, Math.min(900, Number(fontWeight) || 700));
  const ratioByWeight = { 400: 0, 500: 0.018, 600: 0.036, 700: 0.058, 800: 0.082, 900: 0.11 };
  const ratio = ratioByWeight[weight] !== undefined ? ratioByWeight[weight] : Math.max(0, (weight - 400) / 500) * 0.11;
  return Math.max(0, Number(fontSize) || 60) * ratio;
}

function getEffectiveFontThickness(clip) {
  return getSyntheticFontWeightStroke(clip.fontThickness) + getFontWeightExpansion(clip.fontWeight, getAnimVal(clip, 'fontSize', 60));
}

// 文字本体の太さ補正を先に描き、外側の縁取りをその外周に描画する。
// これにより、太さ補正が縁取りに食い込んで見える現象を抑える。
function drawSyntheticFontWeight(ctx, text, x, y, fontThickness, fontSize, color) {
  const width = getSyntheticFontWeightStroke(fontThickness);
  if (!width) return;
  ctx.save();
  ctx.strokeStyle = color || '#ffffff';
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.strokeText(text, x, y);
  ctx.restore();
}

function getActiveRoundedCorners(clip) {
  return (Array.isArray(clip?.videoEffects) ? clip.videoEffects : []).find(effect => effect && effect.type === 'round-corners' && effect.enabled !== false) || null;
}
function clipToRoundedRect(context, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(Math.abs(width) / 2, Math.abs(height) / 2, Number(radius) || 0));
  context.beginPath();
  if (typeof context.roundRect === 'function') context.roundRect(x, y, width, height, r);
  else { context.moveTo(x + r, y); context.lineTo(x + width - r, y); context.quadraticCurveTo(x + width, y, x + width, y + r); context.lineTo(x + width, y + height - r); context.quadraticCurveTo(x + width, y + height, x + width - r, y + height); context.lineTo(x + r, y + height); context.quadraticCurveTo(x, y + height, x, y + height - r); context.lineTo(x, y + r); context.quadraticCurveTo(x, y, x + r, y); }
  context.closePath(); context.clip();
}

function getActiveVideoOutline(clip) {
  return (Array.isArray(clip.videoEffects) ? clip.videoEffects : []).find(effect => effect && effect.type === 'outline' && effect.enabled !== false) || null;
}

// 入力画像のアルファ境界を拡張して輪郭だけを作る。クロマキー適用後の画像を渡すため、
// キー色で透過した部分は縁取り対象から外れ、透過PNGの不透明画素だけが対象になる。
const alphaOutlineScratchCanvas = document.createElement('canvas');
function createAlphaOutlineCanvas(source, width, height, color, thickness) {
  const w = Math.max(1, Math.ceil(width)); const h = Math.max(1, Math.ceil(height));
  const canvas = alphaOutlineScratchCanvas; if (canvas.width !== w) canvas.width = w; if (canvas.height !== h) canvas.height = h;
  const c = canvas.getContext('2d');
  const radius = Math.max(1, Math.min(20, Math.round(thickness || 4)));
  const offsets = [[-1,0],[1,0],[0,-1],[0,1],[-0.7,-0.7],[0.7,-0.7],[-0.7,0.7],[0.7,0.7]];
  c.clearRect(0, 0, w, h);
  for (let step = 1; step <= radius; step++) {
    for (const [ox, oy] of offsets) c.drawImage(source, ox * step, oy * step, w, h);
  }
  c.globalCompositeOperation = 'source-in'; c.fillStyle = color || '#ffffff'; c.fillRect(0, 0, w, h);
  c.globalCompositeOperation = 'destination-out'; c.drawImage(source, 0, 0, w, h);
  c.globalCompositeOperation = 'source-over';
  return canvas;
}

function getVideoEffectFilter(clip) {
  const parts = [];
  (Array.isArray(clip.videoEffects) ? clip.videoEffects : []).forEach(effect => {
    if (!effect || effect.enabled === false || ['outline', 'blur', 'mosaic', 'clip'].includes(effect.type)) return;
    const value = getEffectAnimVal(effect, 'value', clip, 100); if (!Number.isFinite(value)) return;
    if (effect.type === 'brightness') parts.push(`brightness(${Math.max(0, Math.min(200, value))}%)`);
    else if (effect.type === 'contrast') parts.push(`contrast(${Math.max(0, Math.min(200, value))}%)`);
    else if (effect.type === 'saturate') parts.push(`saturate(${Math.max(0, Math.min(200, value))}%)`);
  });
  return parts.join(' ');
}


// CanvasRenderingContext2D.filter が使えない環境向けの文字色エフェクト。
// 文字レイヤーだけを画素単位で処理するため、背面の映像・画像には影響しない。
// 補間や縮小は行わず、アルファ値も維持する。
function applyVideoColorEffectsToTextLayer(layerCanvas, clip) {
  const effects = (Array.isArray(clip.videoEffects) ? clip.videoEffects : [])
    .filter(effect => effect && effect.enabled !== false && ['brightness', 'contrast', 'saturate'].includes(effect.type));
  if (!effects.length) return;
  const layerCtx = layerCanvas.getContext('2d', { willReadFrequently: true });
  const imageData = layerCtx.getImageData(0, 0, layerCanvas.width, layerCanvas.height);
  const data = imageData.data;
  const operations = effects.map(effect => ({
    type: effect.type,
    value: Math.max(0, Math.min(200, getEffectAnimVal(effect, 'value', clip, 100))) / 100
  }));
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    let r = data[i], g = data[i + 1], b = data[i + 2];
    for (const operation of operations) {
      if (operation.type === 'brightness') {
        r *= operation.value; g *= operation.value; b *= operation.value;
      } else if (operation.type === 'contrast') {
        r = (r - 128) * operation.value + 128;
        g = (g - 128) * operation.value + 128;
        b = (b - 128) * operation.value + 128;
      } else if (operation.type === 'saturate') {
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = luminance + (r - luminance) * operation.value;
        g = luminance + (g - luminance) * operation.value;
        b = luminance + (b - luminance) * operation.value;
      }
    }
    data[i] = Math.max(0, Math.min(255, Math.round(r)));
    data[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
    data[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
  }
  layerCtx.putImageData(imageData, 0, 0);
}
const textEffectFallbackCanvas = document.createElement('canvas');
const shapeEffectLayerCanvas = document.createElement('canvas');
const rasterEffectScratchA = document.createElement('canvas');
const rasterEffectScratchB = document.createElement('canvas');
const rasterEffectScratchLow = document.createElement('canvas');
const rasterEffectEdgeCanvas = document.createElement('canvas');
const exportEffectSourceCanvas = document.createElement('canvas');
const exportEffectTempCanvas = document.createElement('canvas');
const exportEffectProcCanvas = document.createElement('canvas');
const exportEffectLowCanvas = document.createElement('canvas');

function releaseExportScratchMemory() {
  [
    textEffectFallbackCanvas, shapeEffectLayerCanvas, rasterEffectScratchA, rasterEffectScratchB, rasterEffectScratchLow, rasterEffectEdgeCanvas,
    exportEffectSourceCanvas, exportEffectTempCanvas, exportEffectProcCanvas, exportEffectLowCanvas,
    alphaOutlineScratchCanvas, chromaCanvas
  ].forEach(scratch => {
    if (!scratch) return;
    try { scratch.width = 1; scratch.height = 1; } catch (_) {}
  });
}

function resizeScratchCanvas(target, width, height) {
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  if (target.width !== w) target.width = w;
  if (target.height !== h) target.height = h;
  return target;
}

function getEnabledVideoEffects(clip, type) {
  return (Array.isArray(clip?.videoEffects) ? clip.videoEffects : [])
    .filter(effect => effect && effect.enabled !== false && effect.type === type);
}

function getClipEffectRect(clip, bounds) {
  const effect = getEnabledVideoEffects(clip, 'clip').slice(-1)[0];
  if (!effect || !bounds) return null;
  const widthPercent = Math.max(1, Math.min(100, getEffectAnimVal(effect, 'width', clip, 100)));
  const heightPercent = Math.max(1, Math.min(100, getEffectAnimVal(effect, 'height', clip, 100)));
  const width = effect.widthPx !== undefined && !(effect.anim?.width && effect.anim.width.mode !== 'none') ? Math.max(1, Math.min(bounds.width, Number(effect.widthPx) || bounds.width)) : widthPercent / 100 * bounds.width;
  const height = effect.heightPx !== undefined && !(effect.anim?.height && effect.anim.height.mode !== 'none') ? Math.max(1, Math.min(bounds.height, Number(effect.heightPx) || bounds.height)) : heightPercent / 100 * bounds.height;
  if (width >= bounds.width - 0.001 && height >= bounds.height - 0.001) return null;
  const alignX = effect.alignX || 'center';
  const alignY = effect.alignY || 'middle';
  const x = alignX === 'left' ? -bounds.width / 2 : alignX === 'right' ? bounds.width / 2 - width : -width / 2;
  const y = alignY === 'top' ? -bounds.height / 2 : alignY === 'bottom' ? bounds.height / 2 - height : -height / 2;
  return { x, y, width, height };
}

function applyMediaMosaic(source, strength, outputWidth, outputHeight) {
  const w = Math.max(1, Math.min(canvas.width * 4, Math.ceil(Number(outputWidth) || source.videoWidth || source.naturalWidth || source.width || 1)));
  const h = Math.max(1, Math.min(canvas.height * 4, Math.ceil(Number(outputHeight) || source.videoHeight || source.naturalHeight || source.height || 1)));
  const block = Math.max(2, Math.min(100, Number(strength) || 16));
  const lowW = Math.max(1, Math.ceil(w / block));
  const lowH = Math.max(1, Math.ceil(h / block));
  const low = resizeScratchCanvas(rasterEffectScratchLow, lowW, lowH);
  const lowCtx = low.getContext('2d');
  lowCtx.clearRect(0, 0, lowW, lowH);
  lowCtx.drawImage(source, 0, 0, lowW, lowH);
  const high = resizeScratchCanvas(rasterEffectScratchA, w, h);
  const highCtx = high.getContext('2d');
  highCtx.clearRect(0, 0, w, h);
  highCtx.imageSmoothingEnabled = false;
  highCtx.drawImage(low, 0, 0, lowW, lowH, 0, 0, w, h);
  highCtx.imageSmoothingEnabled = true;
  return high;
}


// クリップの四辺だけを滑らかに透過させる境界ぼかし。元画像は変更せず、
// 再利用する作業Canvas上でマスクを作るため、毎フレームCanvasを新規生成しない。
function applyBoundaryFeather(source, amount, outputWidth = null, outputHeight = null) {
  const feather = Math.max(0, Number(amount) || 0);
  if (!source || feather <= 0) return source;
  const sourceW = source.videoWidth || source.naturalWidth || source.width || 1;
  const sourceH = source.videoHeight || source.naturalHeight || source.height || 1;
  // N100/4GB環境向けに作業Canvasを上限付きで再利用する。通常の1080p素材は
  // そのまま処理し、4K級だけを最大4K/2160p相当に制限して一時メモリを抑える。
  const requestedW = Math.max(1, Number(outputWidth) || sourceW);
  const requestedH = Math.max(1, Number(outputHeight) || sourceH);
  const scale = Math.min(1, 4096 / requestedW, 2160 / requestedH);
  const w = Math.max(1, Math.round(requestedW * scale));
  const h = Math.max(1, Math.round(requestedH * scale));
  if (w < 2 || h < 2) return source;
  const target = resizeScratchCanvas(rasterEffectEdgeCanvas, w, h);
  const edgeCtx = target.getContext('2d');
  edgeCtx.setTransform(1, 0, 0, 1, 0, 0);
  edgeCtx.globalCompositeOperation = 'source-over';
  edgeCtx.clearRect(0, 0, w, h);
  edgeCtx.drawImage(source, 0, 0, w, h);
  const fx = Math.min(w / 2, Math.max(1, feather * w / Math.max(1, Number(outputWidth) || w)));
  const fy = Math.min(h / 2, Math.max(1, feather * h / Math.max(1, Number(outputHeight) || h)));
  edgeCtx.globalCompositeOperation = 'destination-in';
  const applyMask = (gradient) => { edgeCtx.fillStyle = gradient; edgeCtx.fillRect(0, 0, w, h); };
  let g = edgeCtx.createLinearGradient(0, 0, fx, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,1)'); applyMask(g);
  g = edgeCtx.createLinearGradient(w, 0, w - fx, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,1)'); applyMask(g);
  g = edgeCtx.createLinearGradient(0, 0, 0, fy); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,1)'); applyMask(g);
  g = edgeCtx.createLinearGradient(0, h, 0, h - fy); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,1)'); applyMask(g);
  edgeCtx.globalCompositeOperation = 'source-over';
  return target;
}

function applyRasterEffectsToTextLayer(layerCanvas, clip, allowPixelColorFallback) {
  let source = layerCanvas;
  if (allowPixelColorFallback) {
    applyVideoColorEffectsToTextLayer(source, clip);
  }
  const blur = getEnabledVideoEffects(clip, 'blur').slice(-1)[0];
  const mosaic = getEnabledVideoEffects(clip, 'mosaic').slice(-1)[0];
  if (blur) {
    const w = source.width, h = source.height;
    const output = resizeScratchCanvas(rasterEffectScratchB, w, h);
    const outCtx = output.getContext('2d');
    outCtx.clearRect(0, 0, w, h);
    outCtx.filter = `blur(${Math.max(0, Math.min(100, getEffectAnimVal(blur, 'value', clip, 8)))}px)`;
    outCtx.drawImage(source, 0, 0);
    outCtx.filter = 'none';
    source = output;
  }
  if (mosaic) {
    const w = source.width, h = source.height;
    const block = Math.max(2, Math.min(100, getEffectAnimVal(mosaic, 'value', clip, 16)));
    const lowW = Math.max(1, Math.ceil(w / block)), lowH = Math.max(1, Math.ceil(h / block));
    const low = resizeScratchCanvas(rasterEffectScratchLow, lowW, lowH);
    const lowCtx = low.getContext('2d'); lowCtx.clearRect(0, 0, lowW, lowH); lowCtx.drawImage(source, 0, 0, lowW, lowH);
    const output = resizeScratchCanvas(rasterEffectScratchA, w, h);
    const outCtx = output.getContext('2d'); outCtx.clearRect(0, 0, w, h);
    outCtx.imageSmoothingEnabled = false; outCtx.drawImage(low, 0, 0, lowW, lowH, 0, 0, w, h); outCtx.imageSmoothingEnabled = true;
    source = output;
  }
  return source;
}

const patternTileCache = new Map();
function getCodePattern(ctx, patternName, foreground, background, sizePx) {
  if (!patternName || patternName === 'solid') return foreground;
  const size = Math.max(8, Math.min(512, Math.round(Number(sizePx) || 64)));
  const key = `${patternName}|${foreground}|${background}|${size}`;
  let tile = patternTileCache.get(key);
  if (!tile) {
    tile = document.createElement('canvas'); tile.width = size; tile.height = size;
    const p = tile.getContext('2d');
    p.fillStyle = background || '#172554'; p.fillRect(0, 0, size, size);
    p.strokeStyle = foreground || '#ffffff'; p.fillStyle = foreground || '#ffffff';
    p.lineWidth = Math.max(1, size / 32); p.lineJoin = 'round'; p.lineCap = 'round';
    if (patternName === 'ichimatsu') {
      const half = size / 2; p.fillStyle = foreground || '#ffffff';
      p.fillRect(0, 0, half, half); p.fillRect(half, half, half, half);
    } else if (patternName === 'seigaiha') {
      const r = size / 4; p.lineWidth = Math.max(1, size / 36);
      for (let row = -1; row <= 2; row++) for (let col = -1; col <= 3; col++) {
        const cx = col * r * 2 + ((row & 1) ? r : 0), cy = row * r;
        for (let ring = 1; ring <= 3; ring++) { p.beginPath(); p.arc(cx, cy, r * ring, Math.PI, Math.PI * 2); p.stroke(); }
      }
    } else if (patternName === 'shippo') {
      const r = size / 4; p.lineWidth = Math.max(1, size / 36);
      for (let row = -1; row <= 2; row++) for (let col = -1; col <= 2; col++) {
        const cx = col * r * 2 + ((row & 1) ? r : 0), cy = row * r * 2;
        p.beginPath(); p.arc(cx, cy, r, 0, Math.PI * 2); p.stroke();
      }
    } else if (patternName === 'kikkou') {
      const r = size / 3; p.lineWidth = Math.max(1, size / 36);
      for (let row = -2; row <= 2; row++) for (let col = -2; col <= 2; col++) {
        const cx = col * r * 1.5 + ((row & 1) ? r * 0.75 : 0), cy = row * r * 1.72;
        p.beginPath(); for (let n = 0; n < 6; n++) { const a = n * Math.PI / 3, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r; if (!n) p.moveTo(x,y); else p.lineTo(x,y); } p.closePath(); p.stroke();
      }
    } else if (patternName === 'uroko') {
      p.lineWidth = Math.max(1, size / 36); const step = size / 3;
      for (let row = -2; row <= 3; row++) for (let col = -2; col <= 3; col++) {
        const x = col * step + ((row & 1) ? step / 2 : 0), y = row * step;
        p.beginPath(); p.moveTo(x - step / 2, y - step / 2); p.lineTo(x + step / 2, y - step / 2); p.lineTo(x, y + step / 2); p.closePath(); p.stroke();
      }
    } else if (patternName === 'sayagata') {
      p.lineWidth = Math.max(1, size / 28); const u = size / 4;
      for (let y = -size; y <= size * 2; y += u * 2) for (let x = -size; x <= size * 2; x += u * 2) {
        p.beginPath(); p.moveTo(x, y); p.lineTo(x + u, y); p.lineTo(x + u, y + u); p.lineTo(x + u * 2, y + u); p.lineTo(x + u * 2, y + u * 2); p.lineTo(x + u, y + u * 2); p.lineTo(x + u, y + u * 3); p.lineTo(x, y + u * 3); p.stroke();
      }
    } else if (patternName === 'diagonal') {
      for (let x = -size; x <= size * 2; x += size / 3) { p.beginPath(); p.moveTo(x, 0); p.lineTo(x - size, size); p.stroke(); }
    } else if (patternName === 'yagasuri') {
      for (let x = -size; x <= size * 2; x += size / 2) {
        p.beginPath(); p.moveTo(x, 0); p.lineTo(x + size / 4, size / 2); p.lineTo(x, size); p.lineTo(x + size / 4, size); p.lineTo(x + size / 2, size / 2); p.lineTo(x + size / 4, 0); p.closePath(); p.stroke();
      }
    } else if (patternName === 'asanoha') {
      const cx = size / 2, cy = size / 2, r = size * 0.46;
      for (let row = -1; row <= 1; row++) for (let col = -1; col <= 1; col++) {
        const x = cx + col * size, y = cy + row * size;
        p.beginPath();
        for (let n = 0; n < 6; n++) {
          const a = -Math.PI / 2 + n * Math.PI / 3;
          const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
          if (n === 0) p.moveTo(px, py); else p.lineTo(px, py);
        }
        p.closePath(); p.stroke();
        for (let n = 0; n < 6; n++) {
          const a = -Math.PI / 2 + n * Math.PI / 3;
          p.beginPath(); p.moveTo(x, y); p.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); p.stroke();
        }
      }
    }
    patternTileCache.set(key, tile);
    if (patternTileCache.size > 40) patternTileCache.delete(patternTileCache.keys().next().value);
  }
  return ctx.createPattern(tile, 'repeat') || foreground;
}

function getPatternForClip(ctx, clip, isText = false) {
  const name = isText ? clip.textPattern : clip.fillPattern;
  const bg = isText ? clip.textPatternBg : clip.fillPatternBg;
  const size = isText
    ? (clip.textPatternSize !== undefined ? clip.textPatternSize : 64 * (Number(clip.textPatternScale) || 1))
    : (clip.fillPatternSize !== undefined ? clip.fillPatternSize : 64 * (Number(clip.fillPatternScale) || 1));
  const fg = isText ? (clip.color || '#ffffff') : (clip.fillColor || '#38bdf8');
  return getCodePattern(ctx, name, fg, bg, size);
}

// Canvas 2D上で3D平面回転を正射影として適用する。WebGLを使わず、プレビューと書き出しで同じ結果にする。
function apply3DRotationTransform(targetCtx, clip, time = currentTime) {
  const effects = (Array.isArray(clip?.videoEffects) ? clip.videoEffects : []).filter(effect => effect && effect.type === 'rotate3d' && effect.enabled !== false);
  for (const effect of effects) {
    // 表示計算だけ角度を1周内へ正規化する。保存値・入力値は360度超のまま維持し、
    // 大きな回転値でも三角関数の精度が落ちにくいようにする。
    const normalizeDegrees = value => ((Number(value) % 360) + 360) % 360;
    const x = normalizeDegrees(getEffectAnimVal(effect, 'rotateX', clip, 0, time)) * Math.PI / 180;
    const y = normalizeDegrees(getEffectAnimVal(effect, 'rotateY', clip, 0, time)) * Math.PI / 180;
    const z = normalizeDegrees(getEffectAnimVal(effect, 'rotateZ', clip, 0, time)) * Math.PI / 180;
    const sx = Math.sin(x), cx = Math.cos(x), sy = Math.sin(y), cy = Math.cos(y), sz = Math.sin(z), cz = Math.cos(z);
    // Rz * Ry * Rx のXY平面への正射影
    const a = cz * cy;
    const b = sz * cy;
    const c = cz * sy * sx - sz * cx;
    const d = sz * sy * sx + cz * cx;
    targetCtx.transform(a, b, c, d, 0, 0);
  }
}

function renderCanvas(isExporting = false) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const activeClips = project.clips.filter(c => currentTime >= c.start && currentTime < (c.start + c.duration));
  
  const trackOrderMap = {};
  project.tracks.slice().reverse().forEach((t, idx) => trackOrderMap[t.id] = idx);

  activeClips.sort((a, b) => (trackOrderMap[a.trackId] || 0) - (trackOrderMap[b.trackId] || 0));

  activeClips.forEach(clip => {
    const fadeFactor = getFadeFactor(clip, currentTime);
    const opacity = (Math.max(0, Math.min(100, getAnimVal(clip, 'opacity', 100))) / 100) * fadeFactor;
    
    if (clip.type === 'video' || clip.type === 'image') {
      const asset = assets[clip.assetId];
      if (asset && asset.element) {
        const bounds = getClipBounds(clip);
        if (!bounds) return;
        if (asset.isAnimatedImage && asset.gifDecoder) {
          const desiredGifIndex = getGifFrameIndex(asset, clip, currentTime);
          if (desiredGifIndex >= 0 && desiredGifIndex !== asset.gifFrameIndex) {
            requestGifFrame(asset, desiredGifIndex).then(() => {
              if (!isExporting && !isPlaying) renderCanvas(false);
            });
          }
        }
        const v = (isExporting && asset.exportFrame) ? asset.exportFrame : ((asset.isAnimatedImage && asset.gifFrame) ? asset.gifFrame : asset.element);
        let drawSource = v;
        if (clip.chromaEnable) {
          drawSource = applyChromaKey(v, clip.chromaColor || '#00ff00', clip.chromaThreshold !== undefined ? clip.chromaThreshold : 40);
        }
        const mosaicEffect = getEnabledVideoEffects(clip, 'mosaic').slice(-1)[0];
        if (mosaicEffect) drawSource = applyMediaMosaic(drawSource, getEffectAnimVal(mosaicEffect, 'value', clip, 16), bounds.width, bounds.height);
        const edgeBlurEffect = getEnabledVideoEffects(clip, 'edge-blur').slice(-1)[0];
        if (edgeBlurEffect) drawSource = applyBoundaryFeather(drawSource, getEffectAnimVal(edgeBlurEffect, 'value', clip, 0), bounds.width, bounds.height);
        const blurEffect = getEnabledVideoEffects(clip, 'blur').slice(-1)[0];

        ctx.save();
        let filterString = getVideoEffectFilter(clip);
        if (blurEffect) filterString = `${filterString} blur(${Math.max(0, Math.min(100, getEffectAnimVal(blurEffect, 'value', clip, 8)))}px)`.trim();
        if (filterString && 'filter' in ctx) ctx.filter = filterString;
        ctx.globalAlpha = opacity;
        ctx.translate(bounds.cx, bounds.cy);
        const rot = getAnimVal(clip, 'rotation', 0);
        if (rot) ctx.rotate((rot * Math.PI) / 180);
        apply3DRotationTransform(ctx, clip);
        const clipRect = getClipEffectRect(clip, bounds);
        if (clipRect) { ctx.beginPath(); ctx.rect(clipRect.x, clipRect.y, clipRect.width, clipRect.height); ctx.clip(); }
        const rounded = getActiveRoundedCorners(clip);
        if (rounded) clipToRoundedRect(ctx, -bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height, getEffectAnimVal(rounded, 'value', clip, 24));
        const outline = getActiveVideoOutline(clip);
        if (outline) {
          const outlineCanvas = createAlphaOutlineCanvas(drawSource, bounds.width, bounds.height, outline.color || '#ffffff', getEffectAnimVal(outline, 'value', clip, 4));
          ctx.drawImage(outlineCanvas, -bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height);
        }
        ctx.drawImage(drawSource, -bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height);
        ctx.restore();
      }
    } else if (clip.type === 'text') {
      const textFilter = getVideoEffectFilter(clip);
      const enabledTextEffects = Array.isArray(clip.videoEffects) ? clip.videoEffects.filter(effect => effect && effect.enabled !== false) : [];
      const needsPixelFilterFallback = !('filter' in ctx) &&
        enabledTextEffects.some(effect => ['brightness', 'contrast', 'saturate'].includes(effect.type) && Math.abs(getEffectAnimVal(effect, 'value', clip, 100) - 100) > 0.001);
      const needsTextLayer = needsPixelFilterFallback || enabledTextEffects.some(effect => ['blur', 'mosaic'].includes(effect.type));
      let textDrawCtx = ctx;
      if (needsTextLayer) {
        if (textEffectFallbackCanvas.width !== canvas.width) textEffectFallbackCanvas.width = canvas.width;
        if (textEffectFallbackCanvas.height !== canvas.height) textEffectFallbackCanvas.height = canvas.height;
        textDrawCtx = textEffectFallbackCanvas.getContext('2d', { willReadFrequently: true });
        textDrawCtx.clearRect(0, 0, canvas.width, canvas.height);
      }
      textDrawCtx.save();
      if (textFilter && 'filter' in textDrawCtx) textDrawCtx.filter = textFilter;
      textDrawCtx.globalAlpha = opacity;

      const fontSize = getAnimVal(clip, 'fontSize', 60);
      const fontFamily = clip.fontFamily || 'sans-serif';
      const fontWeight = String(clip.fontWeight || '700');
      const fontThickness = getEffectiveFontThickness(clip);
      const fontStyle = clip.fontStyle || 'normal';
      const legacyAlign = clip.textAlign || 'center';
      const hAlign = clip.horizontalAlign || (clip.isVertical ? 'center' : legacyAlign);
      const vAlign = clip.verticalAlign || (clip.isVertical ? (legacyAlign === 'left' ? 'top' : legacyAlign === 'right' ? 'bottom' : 'middle') : 'middle');
      
      const posX = getAnimVal(clip, 'positionX', 50) / 100;
      const posY = getAnimVal(clip, 'positionY', 85) / 100;

      const x = canvas.width * posX;
      const y = canvas.height * posY;

      textDrawCtx.translate(x, y);
      const rot = getAnimVal(clip, 'rotation', 0);
      if (rot) {
        textDrawCtx.rotate((rot * Math.PI) / 180);
      }
      apply3DRotationTransform(textDrawCtx, clip);
      const textBounds = getClipBounds(clip);
      const textClipRect = getClipEffectRect(clip, textBounds);
      if (textClipRect) {
        // getClipBoundsはテキスト全体の中心を返すが、描画原点は位置アンカーなので差分を戻す。
        textClipRect.x += textBounds.cx - x;
        textClipRect.y += textBounds.cy - y;
        textDrawCtx.beginPath();
        textDrawCtx.rect(textClipRect.x, textClipRect.y, textClipRect.width, textClipRect.height);
        textDrawCtx.clip();
      }
      const roundedText = getActiveRoundedCorners(clip);
      if (roundedText && textBounds) {
        const radius = getEffectAnimVal(roundedText, 'value', clip, 24);
        clipToRoundedRect(textDrawCtx, textBounds.cx - x - textBounds.width / 2, textBounds.cy - y - textBounds.height / 2, textBounds.width, textBounds.height, radius);
      }

      textDrawCtx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
      const textStr = clip.text || '';
      const lines = textStr.split('\n');
      const lineSpacing = 1.2;

      if (!clip.isVertical) {
        textDrawCtx.textAlign = hAlign;
        textDrawCtx.textBaseline = 'middle';

        const totalTextHeight = lines.length * fontSize * lineSpacing;
        const verticalOffset = vAlign === 'top' ? totalTextHeight / 2 : vAlign === 'bottom' ? -totalTextHeight / 2 : 0;

        if (clip.bgEnable) {
          let maxWidth = 0;
          lines.forEach(l => {
            const m = textDrawCtx.measureText(l);
            if (m.width > maxWidth) maxWidth = m.width;
          });
          const padX = 20, padY = 10;
          let bgX = -(maxWidth / 2) - padX;
          if (hAlign === 'left') bgX = -padX;
          else if (hAlign === 'right') bgX = -maxWidth - padX;

          textDrawCtx.fillStyle = clip.bgColor || '#000000';
          textDrawCtx.fillRect(
            bgX,
            -(totalTextHeight / 2) - padY + verticalOffset,
            maxWidth + (padX * 2),
            totalTextHeight + (padY * 2)
          );
        }

        const strokeSize = clip.strokeSize !== undefined ? clip.strokeSize : Math.max(4, fontSize / 8);
        const startY = -totalTextHeight / 2 + (fontSize * lineSpacing) / 2 + verticalOffset;

        lines.forEach((line, idx) => {
          const lineY = startY + idx * fontSize * lineSpacing;
          const textColor = clip.color || '#ffffff';
          const videoOutline = getActiveVideoOutline(clip);
          if (videoOutline) { textDrawCtx.strokeStyle = videoOutline.color || '#ffffff'; textDrawCtx.lineWidth = Math.max(1, getEffectAnimVal(videoOutline, 'value', clip, 4)) * 2; textDrawCtx.lineJoin = 'round'; textDrawCtx.strokeText(line, 0, lineY); }
          if (strokeSize > 0) {
            textDrawCtx.strokeStyle = clip.strokeColor || '#000000';
            textDrawCtx.lineWidth = strokeSize + (fontThickness * 2);
            textDrawCtx.lineJoin = 'round';
            textDrawCtx.strokeText(line, 0, lineY);
          }
          drawSyntheticFontWeight(textDrawCtx, line, 0, lineY, fontThickness, fontSize, textColor);
          textDrawCtx.fillStyle = getPatternForClip(textDrawCtx, clip, true);
          textDrawCtx.fillText(line, 0, lineY);
        });
      } else {
        const colWidth = fontSize * 1.2;
        const totalWidth = lines.length * colWidth;
        const startColX = totalWidth / 2 - colWidth / 2;
        const horizontalOffset = hAlign === 'left' ? totalWidth / 2 : hAlign === 'right' ? -totalWidth / 2 : 0;
        const strokeSize = clip.strokeSize !== undefined ? clip.strokeSize : Math.max(4, fontSize / 8);
        const rotateChars = ['ー', '―', '-', '～', '…', '（', '）', '(', ')', '［', '］', '[', ']', '｛', '｝', '{', '}', '〈', '〉', '《', '》', '「', '」', '『', '』', '【', '】'];

        let maxChars = 0;
        lines.forEach(l => { if (l.length > maxChars) maxChars = l.length; });
        const totalHeight = maxChars * fontSize * 1.1;

        if (clip.bgEnable) {
          const padX = 10, padY = 20;
          textDrawCtx.fillStyle = clip.bgColor || '#000000';
          const bgX = -totalWidth / 2 - padX + horizontalOffset;
          const bgY = -totalHeight / 2 - padY + (vAlign === 'top' ? totalHeight / 2 : vAlign === 'bottom' ? -totalHeight / 2 : 0);
          textDrawCtx.fillRect(
            bgX,
            bgY,
            totalWidth + (padX * 2),
            totalHeight + (padY * 2)
          );
        }

        lines.forEach((line, colIdx) => {
          const chars = Array.from(line);
          const charHeight = fontSize * 1.1;
          const colHeight = chars.length * charHeight;
          let startY = -colHeight / 2;
          if (vAlign === 'top') startY = 0;
          else if (vAlign === 'bottom') startY = -colHeight;

          let colX = startColX - colIdx * colWidth + horizontalOffset;

          chars.forEach((char, idx) => {
            const cy = startY + (idx * charHeight) + (charHeight / 2);
            textDrawCtx.save();
            textDrawCtx.translate(colX, cy);

            if (rotateChars.includes(char)) {
              textDrawCtx.rotate(Math.PI / 2);
            }

            textDrawCtx.textAlign = 'center';
            textDrawCtx.textBaseline = 'middle';

            const textColor = clip.color || '#ffffff';
            const videoOutline = getActiveVideoOutline(clip);
            if (videoOutline) { textDrawCtx.strokeStyle = videoOutline.color || '#ffffff'; textDrawCtx.lineWidth = Math.max(1, getEffectAnimVal(videoOutline, 'value', clip, 4)) * 2; textDrawCtx.lineJoin = 'round'; textDrawCtx.strokeText(char, 0, 0); }
            if (strokeSize > 0) {
              textDrawCtx.strokeStyle = clip.strokeColor || '#000000';
              textDrawCtx.lineWidth = strokeSize + (fontThickness * 2);
              textDrawCtx.lineJoin = 'round';
              textDrawCtx.strokeText(char, 0, 0);
            }
            drawSyntheticFontWeight(textDrawCtx, char, 0, 0, fontThickness, fontSize, textColor);
            textDrawCtx.fillStyle = getPatternForClip(textDrawCtx, clip, true);
            textDrawCtx.fillText(char, 0, 0);
            textDrawCtx.restore();
          });
        });
      }

      textDrawCtx.restore();
      if (needsTextLayer) {
        const processedTextLayer = applyRasterEffectsToTextLayer(textEffectFallbackCanvas, clip, needsPixelFilterFallback);
        ctx.drawImage(processedTextLayer, 0, 0);
      }
    } else if (clip.type === 'effect') {
      const bounds = getClipBounds(clip);
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        const effectType = clip.effectType || 'mosaic';
        const effectShape = clip.effectShape || 'rect';
        const strength = Math.max(1, getAnimVal(clip, 'effectStrength', 20));
        const rot = getAnimVal(clip, 'rotation', 0);

        // Sample the pixels beneath the effect in the effect's own rotated coordinate space.
        // Cropping the unrotated rectangle and rotating only the result shifts the blurred area.
        const sw = Math.max(1, Math.ceil(bounds.width));
        const sh = Math.max(1, Math.ceil(bounds.height));

        if (sw > 0 && sh > 0) {
          const sourceCanvas = resizeScratchCanvas(exportEffectSourceCanvas, canvas.width, canvas.height);
          const sourceCtx = sourceCanvas.getContext('2d');
          sourceCtx.clearRect(0, 0, canvas.width, canvas.height);
          sourceCtx.drawImage(canvas, 0, 0);
          const tempCanvas = resizeScratchCanvas(exportEffectTempCanvas, sw, sh);
          const tempCtx = tempCanvas.getContext('2d');
          tempCtx.clearRect(0, 0, sw, sh);
          tempCtx.translate(sw / 2, sh / 2);
          if (rot) tempCtx.rotate((-rot * Math.PI) / 180);
          tempCtx.drawImage(sourceCanvas, -bounds.cx, -bounds.cy);

          const procCanvas = resizeScratchCanvas(exportEffectProcCanvas, sw, sh);
          const procCtx = procCanvas.getContext('2d');
          procCtx.clearRect(0, 0, sw, sh);

          if (effectType === 'mosaic') {
            const scaleFactor = Math.max(0.01, 1 / (strength / 5));
            const lowW = Math.max(1, Math.floor(sw * scaleFactor));
            const lowH = Math.max(1, Math.floor(sh * scaleFactor));

            const lowCanvas = resizeScratchCanvas(exportEffectLowCanvas, lowW, lowH);
            const lowCtx = lowCanvas.getContext('2d');
            lowCtx.clearRect(0, 0, lowW, lowH);
            lowCtx.drawImage(tempCanvas, 0, 0, lowW, lowH);

            procCtx.imageSmoothingEnabled = false;
            procCtx.drawImage(lowCanvas, 0, 0, lowW, lowH, 0, 0, sw, sh);
          } else if (effectType === 'blur') {
            procCtx.filter = `blur(${Math.max(1, strength / 2)}px)`;
            procCtx.drawImage(tempCanvas, 0, 0);
            procCtx.filter = 'none';
          } else if (effectType === 'zoom') {
            const zoomRatio = 1 + (strength / 100);
            const zw = sw / zoomRatio;
            const zh = sh / zoomRatio;
            const zx = (sw - zw) / 2;
            const zy = (sh - zh) / 2;
            procCtx.drawImage(tempCanvas, zx, zy, zw, zh, 0, 0, sw, sh);
          }

          ctx.save();
          ctx.globalAlpha = opacity;
          ctx.translate(bounds.cx, bounds.cy);
          if (rot) ctx.rotate((rot * Math.PI) / 180);
          apply3DRotationTransform(ctx, clip);

          if (effectShape === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(0, 0, Math.max(0, bounds.width / 2), Math.max(0, bounds.height / 2), 0, 0, Math.PI * 2);
            ctx.clip();
          }

          ctx.drawImage(procCanvas, -bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height);
          ctx.restore();
        }
      }
    } else if (clip.type === 'shape') {
      const bounds = getClipBounds(clip);
      if (bounds) {
        const shapeType = clip.shapeType || 'rect';
        const fillEnable = clip.fillEnable !== undefined ? clip.fillEnable : true;
        const fillColor = clip.fillColor || '#38bdf8';
        const strokeColor = clip.strokeColor || '#ffffff';
        const strokeSize = clip.strokeSize !== undefined ? clip.strokeSize : 4;
        const strokeTransparent = clip.strokeTransparent === true;
        const rot = getAnimVal(clip, 'rotation', 0);
        const effects = Array.isArray(clip.videoEffects) ? clip.videoEffects.filter(effect => effect && effect.enabled !== false) : [];
        const hasEffects = effects.length > 0;
        const shapeCtx = hasEffects
          ? (resizeScratchCanvas(shapeEffectLayerCanvas, canvas.width, canvas.height), shapeEffectLayerCanvas.getContext('2d'))
          : ctx;
        if (hasEffects) shapeCtx.clearRect(0, 0, canvas.width, canvas.height);
        const w = bounds.width, h = bounds.height;
        shapeCtx.save();
        shapeCtx.globalAlpha = opacity;
        shapeCtx.translate(bounds.cx, bounds.cy);
        if (rot) shapeCtx.rotate((rot * Math.PI) / 180);
        apply3DRotationTransform(shapeCtx, clip);
        const clipRect = getClipEffectRect(clip, bounds);
        if (clipRect) { shapeCtx.beginPath(); shapeCtx.rect(clipRect.x, clipRect.y, clipRect.width, clipRect.height); shapeCtx.clip(); }
        const roundedShape = getActiveRoundedCorners(clip);
        if (roundedShape) clipToRoundedRect(shapeCtx, -w / 2, -h / 2, w, h, getEffectAnimVal(roundedShape, 'value', clip, 24));
        shapeCtx.beginPath();
        if (shapeType === 'rect') shapeCtx.rect(-w / 2, -h / 2, w, h);
        else if (shapeType === 'ellipse') shapeCtx.ellipse(0, 0, Math.max(0, w / 2), Math.max(0, h / 2), 0, 0, Math.PI * 2);
        else if (shapeType === 'triangle') {
          const apex = Math.max(10, Math.min(150, Number(clip.triangleAngle) || 60)) * Math.PI / 180;
          const baseWidth = Math.min(w, 2 * h * Math.tan(apex / 2));
          shapeCtx.moveTo(0, -h / 2); shapeCtx.lineTo(baseWidth / 2, h / 2); shapeCtx.lineTo(-baseWidth / 2, h / 2); shapeCtx.closePath();
        } else if (shapeType === 'polygon') {
          const sides = Math.max(3, Math.min(16, Math.round(Number(clip.polygonSides) || 6)));
          const radius = Math.min(w, h) / 2;
          for (let n = 0; n < sides; n++) { const angle = -Math.PI / 2 + (Math.PI * 2 * n / sides); const x = Math.cos(angle) * radius, y = Math.sin(angle) * radius; if (n === 0) shapeCtx.moveTo(x, y); else shapeCtx.lineTo(x, y); }
          shapeCtx.closePath();
        } else if (shapeType === 'star') {
          const numPoints = 5, outerRadius = Math.min(w, h) / 2, innerRadius = outerRadius * 0.4;
          for (let i = 0; i < numPoints * 2; i++) { const r = (i % 2 === 0) ? outerRadius : innerRadius; const angle = (i * Math.PI) / numPoints - Math.PI / 2; const x = r * Math.cos(angle), y = r * Math.sin(angle); if (i === 0) shapeCtx.moveTo(x, y); else shapeCtx.lineTo(x, y); }
          shapeCtx.closePath();
        } else if (shapeType === 'line') { shapeCtx.moveTo(-w / 2, -h / 2); shapeCtx.lineTo(w / 2, h / 2); }
        if (shapeType !== 'line' && fillEnable) { shapeCtx.fillStyle = getPatternForClip(shapeCtx, clip, false); shapeCtx.fill(); }
        if (!strokeTransparent && strokeSize > 0) { shapeCtx.strokeStyle = strokeColor; shapeCtx.lineWidth = strokeSize; shapeCtx.stroke(); }
        shapeCtx.restore();
        if (hasEffects) {
          const processed = applyRasterEffectsToTextLayer(shapeEffectLayerCanvas, clip, true);
          const outline = getActiveVideoOutline(clip);
          if (outline) {
            const outlineCanvas = createAlphaOutlineCanvas(processed, canvas.width, canvas.height, outline.color || '#ffffff', getEffectAnimVal(outline, 'value', clip, 4));
            ctx.drawImage(outlineCanvas, 0, 0);
          }
          ctx.drawImage(processed, 0, 0);
        }
      }
    }
  });

  if (!isExporting) {
    selectedClipIds.forEach(id => {
      const selectedClip = activeClips.find(c => c.id === id);
      if (selectedClip) {
        const bounds = getClipBounds(selectedClip);
        if (bounds) {
          ctx.save();
          ctx.translate(bounds.cx, bounds.cy);
          const rot = getAnimVal(selectedClip, 'rotation', 0);
          if (rot) {
            ctx.rotate((rot * Math.PI) / 180);
          }

          const w = bounds.width;
          const h = bounds.height;

          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.strokeRect(-w / 2, -h / 2, w, h);

          const handles = [
            { x: -w / 2, y: -h / 2 },
            { x: 0,      y: -h / 2 },
            { x: w / 2,  y: -h / 2 },
            { x: -w / 2, y: 0 },
            { x: w / 2,  y: 0 },
            { x: -w / 2, y: h / 2 },
            { x: 0,      y: h / 2 },
            { x: w / 2,  y: h / 2 }
          ];

          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          const handleSize = 12;

          handles.forEach(hd => {
            ctx.fillRect(hd.x - handleSize / 2, hd.y - handleSize / 2, handleSize, handleSize);
            ctx.strokeRect(hd.x - handleSize / 2, hd.y - handleSize / 2, handleSize, handleSize);
          });

          ctx.restore();
        }
      }
    });
  }
  if (document.body.classList.contains('mobile-mode')) requestAnimationFrame(fitMobilePreviewCanvas);
}

function clearPreviewAlignGuides() {
  previewAlignGuideElements.forEach(el => el.remove());
  previewAlignGuideElements = [];
}

function showPreviewAlignGuides(guideX, guideY) {
  clearPreviewAlignGuides();
  if (guideX === null && guideY === null) return;
  const rect = canvas.getBoundingClientRect();
  const addGuide = (kind, left, top, width, height) => {
    const el = document.createElement('div');
    el.className = `preview-align-guide ${kind}`;
    Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    document.body.appendChild(el);
    previewAlignGuideElements.push(el);
  };
  if (guideX !== null) {
    const x = rect.left + (guideX / canvas.width) * rect.width;
    addGuide('vertical', x, rect.top, 1, rect.height);
  }
  if (guideY !== null) {
    const y = rect.top + (guideY / canvas.height) * rect.height;
    addGuide('horizontal', rect.left, y, rect.width, 1);
  }
}

function setupCanvasInteraction() {
  let isInteracting = false;
  let actionType = null;
  let startMouse = { x: 0, y: 0 };
  let initialProps = {};
  let initialClipBounds = null;

  function getCanvasMousePos(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') e.preventDefault();
    const mouse = getCanvasMousePos(e);
    const activeClips = project.clips.filter(c => currentTime >= c.start && currentTime < c.start + c.duration);
    
    const trackOrderMap = {};
    project.tracks.slice().reverse().forEach((t, idx) => trackOrderMap[t.id] = idx);
    activeClips.sort((a, b) => (trackOrderMap[b.trackId] || 0) - (trackOrderMap[a.trackId] || 0));

    let targetClip = null;
    if (selectedClipIds.size === 1) {
      const singleId = Array.from(selectedClipIds)[0];
      targetClip = activeClips.find(c => c.id === singleId);
    }

    let detectedAction = null;

    if (targetClip) {
      const bounds = getClipBounds(targetClip);
      if (bounds) {
        const rot = getAnimVal(targetClip, 'rotation', 0);
        const rad = -(rot * Math.PI) / 180;
        const dx = mouse.x - bounds.cx;
        const dy = mouse.y - bounds.cy;
        const localX = dx * Math.cos(rad) - dy * Math.sin(rad);
        const localY = dx * Math.sin(rad) + dy * Math.cos(rad);

        const w = bounds.width;
        const h = bounds.height;
        const rect = canvas.getBoundingClientRect();
        const handleTol = document.body.classList.contains('mobile-mode')
          ? 36 * (canvas.width / Math.max(1, rect.width))
          : 18;

        if (Math.abs(Math.abs(localX) - w / 2) < handleTol && Math.abs(Math.abs(localY) - h / 2) < handleTol) {
          detectedAction = 'resize';
        } else if (Math.abs(localX) <= w / 2 && Math.abs(localY) <= h / 2) {
          detectedAction = 'move';
        }
      }
    }

    if (!detectedAction) {
      for (let clip of activeClips) {
        const bounds = getClipBounds(clip);
        if (!bounds) continue;

        const rot = getAnimVal(clip, 'rotation', 0);
        const rad = -(rot * Math.PI) / 180;
        const dx = mouse.x - bounds.cx;
        const dy = mouse.y - bounds.cy;
        const localX = dx * Math.cos(rad) - dy * Math.sin(rad);
        const localY = dx * Math.sin(rad) + dy * Math.cos(rad);

        if (Math.abs(localX) <= bounds.width / 2 && Math.abs(localY) <= bounds.height / 2) {
          targetClip = clip;
          selectClip(clip.id, e.ctrlKey || e.shiftKey, e.ctrlKey);
          detectedAction = 'move';
          break;
        }
      }
    }

    if (targetClip && detectedAction) {
      saveUndoState();
      isInteracting = true;
      actionType = detectedAction;
      startMouse = mouse;
      initialClipBounds = getClipBounds(targetClip);

      const isText = targetClip.type === 'text';
      const isEffectOrShape = targetClip.type === 'effect' || targetClip.type === 'shape';

      initialProps = {
        posX: isText ? getAnimVal(targetClip, 'positionX', 50) : getAnimVal(targetClip, 'posX', 50),
        posY: isText ? getAnimVal(targetClip, 'positionY', 85) : getAnimVal(targetClip, 'posY', 50),
        scale: getAnimVal(targetClip, 'scale', 100),
        scaleX: getAnimVal(targetClip, 'scaleX', 20),
        scaleY: getAnimVal(targetClip, 'scaleY', 20),
        fontSize: getAnimVal(targetClip, 'fontSize', 60)
      };

      const onMouseMove = (me) => {
        if (!isInteracting) return;
        const currentMouse = getCanvasMousePos(me);
        const deltaX = currentMouse.x - startMouse.x;
        const deltaY = currentMouse.y - startMouse.y;

        const clip = project.clips.find(c => c.id === targetClip.id);
        if (!clip) return;

        if (actionType === 'move') {
          const pctX = (deltaX / canvas.width) * 100;
          const pctY = (deltaY / canvas.height) * 100;
          let newX = Math.round((initialProps.posX + pctX) * 10) / 10;
          let newY = Math.round((initialProps.posY + pctY) * 10) / 10;
          let guideX = null, guideY = null;
          if (previewAlignSnapEnabled && initialClipBounds) {
            const rect = canvas.getBoundingClientRect();
            const thresholdX = 12 / Math.max(0.01, rect.width / canvas.width);
            const thresholdY = 12 / Math.max(0.01, rect.height / canvas.height);
            const candidateCx = initialClipBounds.cx + deltaX;
            const candidateCy = initialClipBounds.cy + deltaY;
            const snapPointsX = [canvas.width * 0.25, canvas.width * 0.5, canvas.width * 0.75];
            const snapPointsY = [canvas.height * 0.25, canvas.height * 0.5, canvas.height * 0.75];
            const nearestX = snapPointsX
              .map(point => ({ point, distance: Math.abs(candidateCx - point) }))
              .sort((a, b) => a.distance - b.distance)[0];
            const nearestY = snapPointsY
              .map(point => ({ point, distance: Math.abs(candidateCy - point) }))
              .sort((a, b) => a.distance - b.distance)[0];

            // 各軸で最も近い吸着点を一つだけ採用。画面端には吸着させない。
            if (nearestX && nearestX.distance <= thresholdX) {
              newX += ((nearestX.point - candidateCx) / canvas.width) * 100;
              guideX = nearestX.point;
            }
            if (nearestY && nearestY.distance <= thresholdY) {
              newY += ((nearestY.point - candidateCy) / canvas.height) * 100;
              guideY = nearestY.point;
            }
          }
          // 吸着補正後も座標は小数第1位に統一し、浮動小数点の桁あふれを防ぐ。
          newX = Math.round(newX * 10) / 10;
          newY = Math.round(newY * 10) / 10;
          showPreviewAlignGuides(guideX, guideY);

          const pKey = clip.type === 'text' ? 'positionX' : 'posX';
          const pKeyY = clip.type === 'text' ? 'positionY' : 'posY';

          clip[pKey] = newX;
          clip[pKeyY] = newY;
          if (clip.anim && clip.anim[pKey]) clip.anim[pKey].start = newX;
          if (clip.anim && clip.anim[pKeyY]) clip.anim[pKeyY].start = newY;

        } else if (actionType === 'resize') {
          const distInitial = Math.hypot(startMouse.x - (canvas.width * initialProps.posX / 100), startMouse.y - (canvas.height * initialProps.posY / 100));
          const distCurrent = Math.hypot(currentMouse.x - (canvas.width * initialProps.posX / 100), currentMouse.y - (canvas.height * initialProps.posY / 100));
          const ratio = distInitial > 0 ? (distCurrent / distInitial) : 1;

          if (clip.type === 'text') {
            const newSize = Math.max(10, Math.round(initialProps.fontSize * ratio));
            clip.fontSize = newSize;
            if (clip.anim && clip.anim.fontSize) clip.anim.fontSize.start = newSize;
          } else if (isEffectOrShape) {
            const newSX = Math.max(1, Math.round(initialProps.scaleX * ratio));
            const newSY = Math.max(1, Math.round(initialProps.scaleY * ratio));
            clip.scaleX = newSX;
            clip.scaleY = newSY;
            if (clip.anim && clip.anim.scaleX) clip.anim.scaleX.start = newSX;
            if (clip.anim && clip.anim.scaleY) clip.anim.scaleY.start = newSY;
          } else {
            const newScale = Math.max(10, Math.round(initialProps.scale * ratio));
            clip.scale = newScale;
            if (clip.anim && clip.anim.scale) clip.anim.scale.start = newScale;
          }
        }

        schedulePreviewRender();
      };

      const onMouseUp = () => {
        isInteracting = false;
        clearPreviewAlignGuides();
        updateClipPropsUI();
        renderCanvas();
        window.removeEventListener('pointermove', onMouseMove);
        window.removeEventListener('pointerup', onMouseUp);
        window.removeEventListener('pointercancel', onMouseUp);
      };

      window.addEventListener('pointermove', onMouseMove);
      window.addEventListener('pointerup', onMouseUp);
      window.addEventListener('pointercancel', onMouseUp);
    }
  });
}

function syncElements() {
  const activeClipByAsset = {};
  project.clips.forEach(clip => {
    if (currentTime >= clip.start && currentTime < clip.start + clip.duration) {
      if (!activeClipByAsset[clip.assetId]) activeClipByAsset[clip.assetId] = clip;
    }
  });

  // 現在再生位置にある素材と、直前のフレームで使用していた素材だけを処理する。
  // クリップのない素材ライブラリ全体を毎フレーム走査しない。
  const assetsToSync = new Set([...Object.keys(activeClipByAsset), ...previewActiveAssetIds]);
  const nextActiveAssetIds = new Set(Object.keys(activeClipByAsset));

  assetsToSync.forEach(assetId => {
    const asset = assets[assetId];
    if (!asset || !asset.element) return;
    const el = asset.element;
    const activeClip = activeClipByAsset[assetId];

    if (asset.type === 'video' || asset.type === 'audio') getAudioSourceNode(asset);

    if (activeClip) {
      const clipRate = getClipPlaybackRate(activeClip, currentTime);
      const reverse = clipRate < 0;
      const pitchEffect = (Array.isArray(activeClip.audioEffects) ? activeClip.audioEffects : []).find(effect => effect?.type === 'pitch' && effect.enabled !== false);
      const effectiveRate = Math.max(0.01, Math.abs(clipRate) * Math.max(0.01, previewPlaybackRate));
      const targetTime = getClipSourceTime(activeClip, currentTime, asset.duration);
      const clipChanged = asset.previewClipId !== activeClip.id;
      const syncThreshold = isPlaying
        ? Math.max(0.12, Math.min(1.0, 0.12 * effectiveRate))
        : 0.03;
      asset.previewClipId = activeClip.id;
      if ((pitchEffect || Math.abs(effectiveRate - 1) > 0.001) && asset.gainNode && globalAudioCtx) {
        if (asset.pitchOriginalMuted === undefined) asset.pitchOriginalMuted = !!el.muted;
        el.muted = true;
        if (reverse) {
          if (el.pause) el.pause();
          if (Math.abs(el.currentTime - targetTime) > 0.025) { try { el.currentTime = Math.max(0, Math.min(Math.max(0, (asset.duration || el.duration || 0) - 0.02), targetTime)); } catch (_) {} }
        } else {
          if (el.playbackRate !== undefined && el.playbackRate !== effectiveRate) el.playbackRate = effectiveRate;
          if (clipChanged || Math.abs(el.currentTime - targetTime) > syncThreshold) { try { el.currentTime = Math.max(0, Math.min(Math.max(0, (asset.duration || el.duration || 0) - 0.02), targetTime)); } catch (_) {} }
          if (asset.type === 'audio') { if (el.pause) el.pause(); }
          else if ((isPlaying || isExporting) && el.paused) el.play().catch(() => {});
        }
        stopReversePreviewAudio(asset);
        syncPitchPreviewAudio(asset, activeClip, clipRate, pitchEffect);
      } else if (reverse) {
        stopPitchPreviewAudio(asset, true);
        if (asset.pitchOriginalMuted !== undefined) { el.muted = asset.pitchOriginalMuted; delete asset.pitchOriginalMuted; }
        if (asset.reverseOriginalMuted === undefined) asset.reverseOriginalMuted = !!el.muted;
        el.muted = true;
        if (el.pause) el.pause();
        if (Math.abs(el.currentTime - targetTime) > 0.025) {
          try {
            el.currentTime = Math.max(0, Math.min(Math.max(0, (asset.duration || el.duration || 0) - 0.02), targetTime));
            if (!asset.reverseSeekRenderBound) {
              asset.reverseSeekRenderBound = true;
              el.addEventListener('seeked', () => { if (isPlaying) renderCanvas(false); });
            }
          } catch (_) {}
        }
        syncReversePreviewAudio(asset, activeClip, clipRate);
      } else {
        stopPitchPreviewAudio(asset, true);
        if (asset.pitchOriginalMuted !== undefined) { el.muted = asset.pitchOriginalMuted; delete asset.pitchOriginalMuted; }
        stopReversePreviewAudio(asset);
        if (asset.reverseOriginalMuted !== undefined) {
          el.muted = asset.reverseOriginalMuted;
          delete asset.reverseOriginalMuted;
        }
        asset.reverseAudioBuffer = null;
        asset.reverseAudioBufferKey = null;
        if (el.playbackRate !== undefined && el.playbackRate !== effectiveRate) el.playbackRate = effectiveRate;
        // 高速再生中に小さなズレまで毎回seekすると、動画デコーダーが頻繁に
        // 再シークして映像・音声ともに途切れやすくなる。クリップ切替時は必ず
        // 合わせ、それ以外は速度に応じた許容幅で自然再生を優先する。
        if (clipChanged || Math.abs(el.currentTime - targetTime) > syncThreshold) {
          try { el.currentTime = Math.max(0, Math.min(Math.max(0, (asset.duration || el.duration || 0) - 0.02), targetTime)); } catch (_) {}
        }
        if ((isPlaying || isExporting) && el.paused) el.play().catch(() => {});
      }

      const volPct = getAnimVal(activeClip, 'volume', 100);
      const fadeFactor = getFadeFactor(activeClip, currentTime);
      if (asset.gainNode) {
        configurePreviewAudioEffects(asset, activeClip);
        const previewGain = Math.max(0, (volPct / 100) * fadeFactor);
        asset.gainNode.gain.setTargetAtTime(previewGain, globalAudioCtx.currentTime, 0.008);
        if (!reverse) el.volume = 1.0;
      } else if (el.volume !== undefined && !reverse) {
        el.volume = Math.min(1.0, Math.max(0, (volPct / 100) * fadeFactor));
      }
    } else {
      stopPitchPreviewAudio(asset, true);
      if (asset.pitchOriginalMuted !== undefined) { el.muted = asset.pitchOriginalMuted; delete asset.pitchOriginalMuted; }
      stopReversePreviewAudio(asset);
      if (asset.reverseOriginalMuted !== undefined) {
        el.muted = asset.reverseOriginalMuted;
        delete asset.reverseOriginalMuted;
      }
      asset.reverseAudioBuffer = null;
      asset.reverseAudioBufferKey = null;
      asset.previewClipId = null;
      if (el.pause && !el.paused) el.pause();
    }
  });

  previewActiveAssetIds.clear();
  nextActiveAssetIds.forEach(assetId => previewActiveAssetIds.add(assetId));
}
function playbackLoop(timestamp) {
  if (!isPlaying) return;
  
  const elapsed = (performance.now() - playStartTime) / 1000;
  currentTime = playStartCurrentTime + elapsed * previewPlaybackRate;

  if (currentTime >= project.duration) {
    pause();
    currentTime = project.duration;
  }

  // 再生位置の内部値は毎フレーム更新するが、DOM更新・素材同期・Canvas描画は
  // 同じプレビュー間隔にまとめる。従来はsyncElementsがRAFごとに全クリップを
  // 走査していたため、60Hz端末では描画を30fpsにしても同期側の負荷が残っていた。
  const previewFps = Math.max(15, Math.min(30, Number(project.fps) || 30));
  const previewInterval = 1000 / previewFps;
  const syncInterval = 1000 / 30;
  if (!lastPreviewSyncTimestamp || timestamp - lastPreviewSyncTimestamp >= syncInterval) {
    updatePlayheadPosition();
    syncElements();
    lastPreviewSyncTimestamp = timestamp;
  }
  if (!lastPreviewRenderTimestamp || timestamp - lastPreviewRenderTimestamp >= previewInterval) {
    renderCanvas();
    lastPreviewRenderTimestamp = timestamp;
  }

  animationFrameId = requestAnimationFrame(playbackLoop);
}

function play() {
  if (isPlaying) return;
  if (globalAudioCtx && globalAudioCtx.state === 'suspended') {
    globalAudioCtx.resume();
  }
  isPlaying = true;
  playStartTime = performance.now();
  playStartCurrentTime = currentTime;
  lastPreviewRenderTimestamp = 0;
  lastPreviewSyncTimestamp = 0;
  playBtn.textContent = '⏸ 一時停止';

  syncElements();

  animationFrameId = requestAnimationFrame(playbackLoop);
}

function pause() {
  isPlaying = false;
  playBtn.textContent = '▶ 再生';
  if (animationFrameId) cancelAnimationFrame(animationFrameId);

  Object.values(assets).forEach(a => {
    if (a.element && a.element.pause) a.element.pause();
    stopReversePreviewAudio(a);
    stopPitchPreviewAudio(a, true);
    if (a.pitchOriginalMuted !== undefined && a.element) { a.element.muted = a.pitchOriginalMuted; delete a.pitchOriginalMuted; }
    a.reverseAudioBuffer = null;
    a.reverseAudioBufferKey = null;
    a.audioBuffer = null;
  });
}

playBtn.addEventListener('click', () => isPlaying ? pause() : play());
stopBtn.addEventListener('click', () => {
  pause();
  currentTime = 0;
  updatePlayheadPosition();
  syncElements();
  renderCanvas();
});

dropArea.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (e) => registerAssetsToLibrary(e.target.files));

// GIFはImageDecoderでフレーム単位に扱う。フレーム全体を保持せず、現在フレームだけをキャッシュしてメモリ使用量を抑える。
async function initializeGifDecoder(asset) {
  if (!asset || !asset.blob || typeof ImageDecoder === 'undefined') return false;
  if (asset.gifDecoder) return true;
  try {
    const bytes = await asset.blob.arrayBuffer();
    const decoder = new ImageDecoder({ data: bytes, type: 'image/gif' });
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    const frameCount = track && track.frameCount ? track.frameCount : 0;
    if (!frameCount) { decoder.close(); return false; }

    const durations = [];
    let totalDurationUs = 0;
    // durationだけを取得してVideoFrameは直ちに破棄する。全フレーム画像はメモリに保持しない。
    for (let i = 0; i < frameCount; i++) {
      const result = await decoder.decode({ frameIndex: i, completeFramesOnly: true });
      const frame = result.image;
      let duration = Number(frame.duration);
      if (!Number.isFinite(duration) || duration <= 0) duration = 100000;
      duration = Math.max(20000, duration);
      durations.push(duration);
      totalDurationUs += duration;
      frame.close();
    }
    asset.gifDecoder = decoder;
    asset.gifFrameDurations = durations;
    asset.gifTotalDurationUs = totalDurationUs;
    asset.gifFrameIndex = -1;
    asset.gifFrame = null;
    return true;
  } catch (error) {
    console.warn('GIFフレームデコーダーを初期化できませんでした。ブラウザーの画像表示にフォールバックします:', error);
    if (asset.gifDecoder) { try { asset.gifDecoder.close(); } catch (e) {} }
    asset.gifDecoder = null;
    return false;
  }
}

function getGifFrameIndex(asset, clip, time) {
  if (!asset || !asset.gifFrameDurations || !asset.gifTotalDurationUs) return -1;
  const sourcePosition = getClipSourceTime(clip, time, asset.gifTotalDurationUs / 1000000);
  let elapsedUs = (sourcePosition * 1000000) % asset.gifTotalDurationUs;
  for (let i = 0; i < asset.gifFrameDurations.length; i++) {
    if (elapsedUs < asset.gifFrameDurations[i]) return i;
    elapsedUs -= asset.gifFrameDurations[i];
  }
  return asset.gifFrameDurations.length - 1;
}

async function requestGifFrame(asset, frameIndex) {
  if (!asset || !asset.gifDecoder || frameIndex < 0) return;
  if (asset.gifFrameIndex === frameIndex && asset.gifFrame) return;
  // 同じデコーダーへの並行decodeを避け、要求を順番に処理する。
  if (asset.gifDecodePromise) {
    await asset.gifDecodePromise;
    if (asset.gifFrameIndex === frameIndex && asset.gifFrame) return;
    return requestGifFrame(asset, frameIndex);
  }
  asset.gifRequestedIndex = frameIndex;
  const decodePromise = (async () => {
    try {
      const result = await asset.gifDecoder.decode({ frameIndex, completeFramesOnly: true });
      const nextFrame = result.image;
      if (asset.gifRequestedIndex !== frameIndex) { nextFrame.close(); return; }
      if (asset.gifFrame) { try { asset.gifFrame.close(); } catch (e) {} }
      asset.gifFrame = nextFrame;
      asset.gifFrameIndex = frameIndex;
    } catch (error) {
      console.warn('GIFフレームのデコードに失敗しました:', error);
    }
  })();
  asset.gifDecodePromise = decodePromise;
  try { await decodePromise; } finally {
    if (asset.gifDecodePromise === decodePromise) asset.gifDecodePromise = null;
  }
}

async function prepareGifFramesForTime(time, sequential = false) {
  const tasks = [];
  for (const clip of project.clips) {
    if (clip.type !== 'image' || time < clip.start || time >= clip.start + clip.duration) continue;
    const asset = assets[clip.assetId];
    if (asset && asset.isAnimatedImage && asset.gifDecoder) {
      tasks.push({ asset, index: getGifFrameIndex(asset, clip, time) });
    }
  }
  if (sequential) { for (const task of tasks) await requestGifFrame(task.asset, task.index); }
  else await Promise.all(tasks.map(task => requestGifFrame(task.asset, task.index)));
}

// 【自動再リンク処理】素材追加時にファイル名が欠損リストに一致すれば、古いIDを復活させてクリップを自動復元する共通関数
async function processAndRegisterFile(file, durationHint = 5, options = {}) {
  const matchedMissing = missingAssetsMeta.find(m => m.name === file.name);
  const assetId = matchedMissing ? matchedMissing.id : ('asset_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4));
  
  let type = 'video';
  if (file.type.startsWith('audio/')) type = 'audio';
  if (file.type.startsWith('image/') || file.name.toLowerCase().endsWith('.gif')) type = 'image';

  const objectUrl = URL.createObjectURL(file);
  const assetObj = {
    id: assetId,
    name: file.name,
    type: type,
    blob: file,
    url: objectUrl,
    duration: matchedMissing ? matchedMissing.duration : durationHint
  };

  if (type === 'video' || type === 'audio') {
    const el = document.createElement(type);
    el.src = objectUrl;
    el.preload = 'metadata'; // 素材動画の全体先読みを避け、シーク時に必要な範囲を読み込む
    await new Promise((resolve) => {
      el.onloadedmetadata = () => {
        assetObj.duration = el.duration || assetObj.duration;
        assetObj.element = el;
        resolve();
      };
      el.onerror = () => resolve();
    });
  } else if (type === 'image') {
    const img = new Image();
    img.decoding = 'async';
    img.src = objectUrl;
    await new Promise((resolve) => {
      img.onload = async () => {
        assetObj.element = img;
        assetObj.isAnimatedImage = /\.gif$/i.test(file.name) || file.type === 'image/gif';
        if (assetObj.isAnimatedImage) await initializeGifDecoder(assetObj);
        resolve();
      };
      img.onerror = () => resolve();
    });
  }

  assets[assetId] = assetObj;
  if (!options.deferSave) await saveAssetToDB(assetObj);

  if (matchedMissing) {
    missingAssetsMeta = missingAssetsMeta.filter(m => m.id !== matchedMissing.id);
    if (!isBulkAssetImport && type === 'audio' && assetObj.element) {
      assetObj.waveform = await generateWaveform(assetObj.element, 300, 50);
    }
    assetObj.wasMissingRelink = true;
    if (!isBulkAssetImport) alert(`素材「${file.name}」が再追加されたため、プロジェクト内のクリップを自動復元しました！`);
    if (document.getElementById('missingAssetsModal')?.style.display === 'flex') renderMissingAssetsList();
  }

  if (!isBulkAssetImport) {
    renderAssetList();
    refreshUI();
  }
  return assetObj;
}

async function registerAssetsToLibrary(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  isBulkAssetImport = true;
  const batch = [];
  const failedNames = [];
  try {
    for (let index = 0; index < list.length; index++) {
      try {
        const asset = await processAndRegisterFile(list[index], 5, { deferSave: true });
        if (asset) batch.push(asset);
      } catch (error) { failedNames.push(list[index].name); console.warn('素材の読み込みに失敗しました:', list[index].name, error); }
      // ファイルごとに描画機会を返す。IndexedDB書き込みは最後に小分けでまとめる。
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    await saveAssetsBatchToDB(batch);
    const relinked = batch.filter(asset => asset.wasMissingRelink).length;
    if (relinked) alert(`${relinked}件の不足素材を再リンクしました。`);
    if (failedNames.length) alert(`${failedNames.length}件の素材を読み込めませんでした。\n${failedNames.slice(0, 8).join('\n')}`);
  } finally {
    isBulkAssetImport = false;
    renderAssetList();
    refreshUI();
  }
  const input = document.getElementById('fileInput');
  if (input) input.value = '';
}

function setupTimelineDrop() {
  tracksScrollArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  tracksScrollArea.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

    const rect = tracksScrollArea.getBoundingClientRect();
    const dropX = e.clientX - rect.left + tracksScrollArea.scrollLeft;
    const dropTime = Math.max(0, dropX / pxPerSec);

    const trackRows = Array.from(document.querySelectorAll('.track-row'));
    let targetTrackId = project.tracks[0]?.id;

    for (let row of trackRows) {
      const rRect = row.getBoundingClientRect();
      if (e.clientY >= rRect.top && e.clientY <= rRect.bottom) {
        targetTrackId = row.dataset.trackId;
        break;
      }
    }

    handleFilesDropToTimeline(files, dropTime, targetTrackId);
  });
}

async function handleFilesDropToTimeline(files, targetTime, trackId) {
  const list = Array.from(files || []);
  if (!list.length) return;
  const addedIds = [];
  const assetsToSave = [];
  const failedNames = [];
  const nextStartByTrack = new Map();
  const nextIntervalIndexByTrack = new Map();
  const occupiedByTrack = new Map(project.tracks.map(track => [track.id, []]));
  project.clips.forEach(clip => {
    if (!occupiedByTrack.has(clip.trackId)) occupiedByTrack.set(clip.trackId, []);
    occupiedByTrack.get(clip.trackId).push({ start: clip.start, end: clip.start + clip.duration });
  });
  occupiedByTrack.forEach(list => list.sort((a, b) => a.start - b.start));
  const nextGap = (trackId, duration) => {
    const intervals = occupiedByTrack.get(trackId) || [];
    let index = nextIntervalIndexByTrack.get(trackId) || 0;
    let candidate = Math.max(0, Number(targetTime) || 0, nextStartByTrack.get(trackId) || 0);
    while (index < intervals.length) {
      const interval = intervals[index];
      if (interval.end <= candidate + 0.001) { index++; continue; }
      if (interval.start >= candidate + duration - 0.001) break;
      candidate = interval.end; index++;
    }
    nextIntervalIndexByTrack.set(trackId, index);
    return candidate;
  };
  saveUndoState();
  isBulkAssetImport = true;
  isBulkClipMutation = true;
  try {
    for (let index = 0; index < list.length; index++) {
      let assetObj = null;
      try { assetObj = await processAndRegisterFile(list[index], 5, { deferSave: true }); }
      catch (error) { failedNames.push(list[index].name); console.warn('ドロップ素材の読み込みに失敗しました:', list[index].name, error); }
      if (!assetObj) { if (index % 2 === 1) await new Promise(resolve => setTimeout(resolve, 0)); continue; }
      assetsToSave.push(assetObj);
      const actualTrackId = trackId || project.tracks[0]?.id || addNewTrack();
      const duration = Math.max(0.001, Number(assetObj.duration) || 5);
      const start = nextGap(actualTrackId, duration);
      const clip = addClip({ trackId: actualTrackId, type: assetObj.type, name: assetObj.name, assetId: assetObj.id, start, duration, skipOverlapCheck: true }, true);
      if (clip?.id) addedIds.push(clip.id);
      nextStartByTrack.set(actualTrackId, start + duration);
      if (index % 2 === 1) await new Promise(resolve => setTimeout(resolve, 0));
    }
    await saveAssetsBatchToDB(assetsToSave);
    const relinked = assetsToSave.filter(asset => asset.wasMissingRelink).length;
    if (relinked) alert(`${relinked}件の不足素材を再リンクしました。`);
    if (failedNames.length) alert(`${failedNames.length}件の素材を読み込めませんでした。\n${failedNames.slice(0, 8).join('\n')}`);
  } finally {
    isBulkAssetImport = false;
    isBulkClipMutation = false;
  }
  if (addedIds.length) selectedClipIds = new Set(addedIds);
  recalcProjectDuration();
  updateTimelineScale();
  renderTracksUI();
  updateClipPropsUI();
  renderTimelineClips();
  renderCanvas();
  renderAssetList();
}

function appendMainAssetListItems(container, records, startIndex, pageSize = 100) {
  const endIndex = Math.min(records.length, startIndex + pageSize);
  for (let index = startIndex; index < endIndex; index++) {
    const asset = records[index];
    if (!asset || !assets[asset.id]) continue;
    const item = document.createElement('div');
    item.className = 'asset-item';
    const icon = asset.type === 'video' ? '📹' : (asset.type === 'image' ? '🖼' : '🎵');
    const name = document.createElement('span');
    name.title = asset.name || '';
    name.textContent = `${icon} ${(asset.name || '').substring(0, 8)}...`;
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex; gap:2px;';
    const add = document.createElement('button');
    add.className = 'add-btn'; add.style.cssText = 'padding:2px 4px;font-size:0.7rem;'; add.textContent = '＋配置';
    add.addEventListener('click', () => {
      const duration = asset.duration || 5;
      const trackId = findFreeTrackAtTime(currentTime, duration);
      addClip({ trackId, type: asset.type, name: asset.name, assetId: asset.id, start: currentTime, duration });
    });
    const remove = document.createElement('button');
    remove.className = 'danger del-btn'; remove.style.cssText = 'padding:2px 4px;font-size:0.7rem;'; remove.textContent = '🗑';
    remove.addEventListener('click', () => {
      if (confirm(`素材「${asset.name}」をライブラリから削除しますか？`)) releaseAsset(asset.id);
    });
    actions.append(add, remove); item.append(name, actions); container.appendChild(item);
  }
  assetListRenderedCount = endIndex;
}

function renderAssetList() {
  if (!assetList) return;
  if (assetListScrollHandler) assetList.removeEventListener('scroll', assetListScrollHandler);
  assetListRenderRecords = Object.values(assets);
  assetListRenderedCount = 0;
  assetList.innerHTML = '';
  appendMainAssetListItems(assetList, assetListRenderRecords, 0, 100);
  assetListScrollHandler = () => {
    if (assetListRenderedCount >= assetListRenderRecords.length) return;
    if (assetList.scrollTop + assetList.clientHeight >= assetList.scrollHeight - 300) {
      appendMainAssetListItems(assetList, assetListRenderRecords, assetListRenderedCount, 100);
    }
  };
  assetList.addEventListener('scroll', assetListScrollHandler, { passive: true });
}

function addClip(clipData, skipSave = false) {
  const itemDefaults = loadItemDefaults();
  const defaultByType = clipData.type === 'text' ? { fontFamily: itemDefaults.textFont, fontSize: Number(itemDefaults.textSize) || 60, fontWeight: itemDefaults.textWeight, color: itemDefaults.textColor, strokeColor: itemDefaults.textStrokeColor, strokeSize: Number(itemDefaults.textStrokeSize), positionX: Number(itemDefaults.textPositionXPx) / Math.max(1, canvas.width) * 100, positionY: Number(itemDefaults.textPositionYPx) / Math.max(1, canvas.height) * 100, textPattern: itemDefaults.textPattern || 'solid', textPatternBg: itemDefaults.textPatternBg || '#172554', textPatternSize: Number(itemDefaults.textPatternSize) || 64 }
    : (clipData.type === 'audio' ? { volume: Number(itemDefaults.audioVolume), fadeIn: Number(itemDefaults.audioFadeIn), fadeOut: Number(itemDefaults.audioFadeOut) }
    : (clipData.type === 'shape' ? { fillColor: itemDefaults.shapeColor, shapeType: itemDefaults.shapeType, strokeColor: itemDefaults.shapeStrokeColor, strokeSize: Number(itemDefaults.shapeStrokeSize), fillPattern: itemDefaults.shapePattern || 'solid', fillPatternBg: itemDefaults.shapePatternBg || '#0f172a', fillPatternSize: Number(itemDefaults.shapePatternSize) || 64, scaleX: (Number(itemDefaults.shapeWidthPx) || 384) / Math.max(1, canvas.width) * 100, scaleY: (Number(itemDefaults.shapeHeightPx) || 216) / Math.max(1, canvas.height) * 100, posX: (Number.isFinite(Number(itemDefaults.shapePosXPx)) ? Number(itemDefaults.shapePosXPx) : canvas.width / 2) / Math.max(1, canvas.width) * 100, posY: (Number.isFinite(Number(itemDefaults.shapePosYPx)) ? Number(itemDefaults.shapePosYPx) : canvas.height / 2) / Math.max(1, canvas.height) * 100 }
    : (clipData.type === 'effect' ? { effectType: itemDefaults.effectType, effectShape: itemDefaults.effectShape, effectStrength: Number(itemDefaults.effectStrength) }
    : (clipData.type === 'video' || clipData.type === 'image' ? { scale: Number(itemDefaults.mediaScale), opacity: Number(itemDefaults.mediaOpacity), posX: Number(itemDefaults.mediaPosXPx) / Math.max(1, canvas.width) * 100, posY: Number(itemDefaults.mediaPosYPx) / Math.max(1, canvas.height) * 100 } : {}))));
  clipData = { ...defaultByType, ...clipData };
  // 新規追加時もトリム／プロパティ欄と同じ最小長（0.001秒）を使用する。
  const dur = Math.max(0.001, Number(clipData.duration) || 5);
  const requestedStart = Math.max(0, Number(clipData.start) || 0);
  // 自動追加（素材ライブラリ、ファイルドロップ、テキスト等）は重複させない。
  // 重複を許可するのは、既存アイテムを単体でタイムライン上から手動移動した場合のみ。
  const startPos = (clipData.allowOverlap === true || clipData.skipOverlapCheck === true)
    ? requestedStart
    : findNextNonOverlappingStart(clipData.trackId, requestedStart, dur);

  if (!skipSave) saveUndoState();
  const clip = {
    id: 'clip_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
    trackId: clipData.trackId,
    type: clipData.type || 'video',
    name: clipData.name || 'クリップ',
    assetId: clipData.assetId || null,
    start: startPos,
    duration: dur,
    fadeIn: clipData.fadeIn || 0,
    fadeOut: clipData.fadeOut || 0,
    sourceOffset: clipData.sourceOffset || 0,
    volume: clipData.volume !== undefined ? clipData.volume : 100,
    playbackRate: clipData.playbackRate !== undefined ? clipData.playbackRate : 100,
    posX: clipData.posX !== undefined ? clipData.posX : 50,
    posY: clipData.posY !== undefined ? clipData.posY : 50,
    scale: clipData.scale !== undefined ? clipData.scale : 100,
    mediaWidth: clipData.mediaWidth !== undefined ? clipData.mediaWidth : null,
    mediaHeight: clipData.mediaHeight !== undefined ? clipData.mediaHeight : null,
    aspectLock: clipData.aspectLock !== undefined ? clipData.aspectLock : true,
    rotation: clipData.rotation || 0,
    opacity: clipData.opacity !== undefined ? clipData.opacity : 100,
    chromaEnable: clipData.chromaEnable || false,
    chromaColor: clipData.chromaColor || '#00ff00',
    chromaThreshold: clipData.chromaThreshold !== undefined ? clipData.chromaThreshold : 40,
    videoEffects: Array.isArray(clipData.videoEffects) ? JSON.parse(JSON.stringify(clipData.videoEffects)) : [],
    audioEffects: Array.isArray(clipData.audioEffects) ? JSON.parse(JSON.stringify(clipData.audioEffects)) : [],
    text: clipData.text || 'テロップを入力',
    isVertical: clipData.isVertical || false,
    textAlign: clipData.textAlign || 'center',
    horizontalAlign: clipData.horizontalAlign || (clipData.isVertical ? 'center' : (clipData.textAlign || 'center')),
    verticalAlign: clipData.verticalAlign || (clipData.isVertical ? (clipData.textAlign === 'left' ? 'top' : clipData.textAlign === 'right' ? 'bottom' : 'middle') : 'middle'),
    fontFamily: clipData.fontFamily || 'sans-serif',
    fontWeight: clipData.fontWeight !== undefined ? String(clipData.fontWeight) : '700',
    fontThickness: clipData.fontThickness !== undefined ? clipData.fontThickness : 0,
    fontStyle: clipData.fontStyle || 'normal',
    fontSize: clipData.fontSize || 60,
    color: clipData.color || '#ffffff',
    strokeColor: clipData.strokeColor || '#000000',
    strokeSize: clipData.strokeSize !== undefined ? clipData.strokeSize : 8,
    textPattern: clipData.textPattern || 'solid',
    textPatternBg: clipData.textPatternBg || '#172554',
    textPatternScale: clipData.textPatternScale !== undefined ? clipData.textPatternScale : 1,
    textPatternSize: clipData.textPatternSize !== undefined ? clipData.textPatternSize : Math.round(64 * (Number(clipData.textPatternScale) || 1)),
    fillPattern: clipData.fillPattern || 'solid',
    fillPatternBg: clipData.fillPatternBg || '#0f172a',
    fillPatternScale: clipData.fillPatternScale !== undefined ? clipData.fillPatternScale : 1,
    fillPatternSize: clipData.fillPatternSize !== undefined ? clipData.fillPatternSize : Math.round(64 * (Number(clipData.fillPatternScale) || 1)),
    triangleAngle: clipData.triangleAngle !== undefined ? clipData.triangleAngle : Number(itemDefaults.shapeTriangleAngle) || 60,
    polygonSides: clipData.polygonSides !== undefined ? clipData.polygonSides : Number(itemDefaults.shapePolygonSides) || 6,
    strokeTransparent: clipData.strokeTransparent === true,
    positionX: clipData.positionX !== undefined ? clipData.positionX : 50,
    positionY: clipData.positionY !== undefined ? clipData.positionY : 85,
    bgEnable: false,
    bgColor: '#000000',
    effectType: clipData.effectType || 'mosaic',
    effectShape: clipData.effectShape || 'rect',
    effectStrength: clipData.effectStrength !== undefined ? clipData.effectStrength : 20,
    shapeType: clipData.shapeType || 'rect',
    fillEnable: clipData.fillEnable !== undefined ? clipData.fillEnable : true,
    fillColor: clipData.fillColor || '#38bdf8',
    scaleX: clipData.scaleX !== undefined ? clipData.scaleX : (clipData.type === 'effect' ? 30 : 20),
    scaleY: clipData.scaleY !== undefined ? clipData.scaleY : 20,
    anim: clipData.anim ? JSON.parse(JSON.stringify(clipData.anim)) : {}
  };

  project.clips.push(clip);
  if (!isBulkClipMutation) {
    recalcProjectDuration();
    updateTimelineScale();
    selectClip(clip.id);
    renderTimelineClips();
    renderCanvas();
  }
  return clip;
}

document.getElementById('addTextBtn').addEventListener('click', () => {
  const trackId = findFreeTrackAtTime(currentTime, 3);
  addClip({ trackId, type: 'text', name: '字幕', start: currentTime, duration: 3 });
});

document.getElementById('addEffectBtn').addEventListener('click', () => {
  const trackId = findFreeTrackAtTime(currentTime, 3);
  addClip({ trackId, type: 'effect', name: 'エフェクト', start: currentTime, duration: 3 });
});

document.getElementById('addShapeBtn').addEventListener('click', () => {
  const trackId = findFreeTrackAtTime(currentTime, 3);
  addClip({ trackId, type: 'shape', name: '図形', start: currentTime, duration: 3 });
});

function handleQuickSubAdd() {
  const text = quickSubInput.value.trim();
  if (!text) return;

  const trackId = findFreeTrackAtTime(currentTime, 3);

  addClip({
    trackId,
    type: 'text',
    name: text.length > 8 ? text.substring(0, 8) + '...' : text,
    text: text,
    start: currentTime,
    duration: 3
  });

  quickSubInput.value = '';
}

quickSubBtn.addEventListener('click', handleQuickSubAdd);
quickSubInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleQuickSubAdd();
});

function updateTimelineSelectionClasses() {
  document.querySelectorAll('.timeline-clip').forEach(element => {
    element.classList.toggle('selected', selectedClipIds.has(element.dataset.clipId));
  });
}

function selectClip(id, isMulti = false, isToggle = false) {
  if (!isMulti) {
    selectedClipIds.clear();
    selectedClipIds.add(id);
  } else {
    if (isToggle && selectedClipIds.has(id)) {
      selectedClipIds.delete(id);
    } else {
      selectedClipIds.add(id);
    }
  }
  updateClipPropsUI();
  updateTimelineSelectionClasses();
  renderCanvas();
}

function updateTimelineClipGeometry(clipEl, clip) {
  if (!clipEl || !clip) return;
  const widthPx = Math.max(24, Number(clip.duration) * pxPerSec);
  clipEl.style.left = `${clip.start * pxPerSec}px`;
  clipEl.style.width = `${widthPx}px`;

  const leftHandle = clipEl.querySelector('.clip-handle-left');
  const rightHandle = clipEl.querySelector('.clip-handle-right');
  if (!leftHandle || !rightHandle) return;

  leftHandle.style.width = '';
  rightHandle.style.width = '';
  clipEl.classList.toggle('micro-clip', Number(clip.duration) * pxPerSec < 24);
}

function getSnappedResizeDelta(group, rawDelta, edgeType) {
  if (!isSnapEnabled || !Array.isArray(group) || !group.length) return rawDelta;
  const threshold = (document.body.classList.contains('mobile-mode') ? 2 : 10) / Math.max(1, pxPerSec);
  const selectedIds = new Set(group.map(item => item.clip.id));
  const targets = [Math.max(0, currentTime)];
  project.clips.forEach(other => {
    if (selectedIds.has(other.id)) return;
    targets.push(other.start, other.start + other.duration);
  });
  let best = rawDelta;
  let bestDiff = threshold;
  for (const state of group) {
    const edge = edgeType === 'left' ? state.start : state.start + state.duration;
    for (const target of targets) {
      const candidate = target - edge;
      const diff = Math.abs(candidate - rawDelta);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = candidate;
      }
    }
  }
  return best;
}

function queueVisibleAudioWaveform(assetId) {
  const asset = assets[assetId];
  if (!asset || asset.type !== 'audio' || asset.waveform || !asset.element || waveformGenerationQueuedIds.has(assetId)) return;
  // 長尺／大容量音声は全体デコードによる一時メモリ増加を避け、波形を省略する。
  if ((Number(asset.duration) || 0) > 180 || (Number(asset.blob?.size) || 0) > 50 * 1024 * 1024) return;
  waveformGenerationQueuedIds.add(assetId);
  waveformGenerationQueue.push(assetId);
  if (!waveformGenerationRunning) processAudioWaveformQueue();
}

async function processAudioWaveformQueue() {
  if (waveformGenerationRunning) return;
  waveformGenerationRunning = true;
  try {
    while (waveformGenerationQueue.length) {
      const id = waveformGenerationQueue.shift();
      waveformGenerationQueuedIds.delete(id);
      const asset = assets[id];
      if (asset && asset.type === 'audio' && !asset.waveform && asset.element) {
        try {
          asset.waveform = await generateWaveform(asset.element, 300, 50);
          if (asset.waveform) {
            document.querySelectorAll('.timeline-clip.audio').forEach(element => {
              if (element.dataset.assetId !== id) return;
              element.style.backgroundImage = `url(${asset.waveform})`;
              element.style.backgroundSize = '100% 100%';
              element.style.backgroundRepeat = 'no-repeat';
              element.style.backgroundColor = 'transparent';
            });
          }
        } catch (error) { console.warn('音声波形の遅延生成に失敗しました:', asset.name, error); }
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  } finally { waveformGenerationRunning = false; }
}

function renderTimelineClips() {
  const trackRows = Array.from(document.querySelectorAll('.track-row'));
  trackRows.forEach(row => row.innerHTML = '');
  const rowByTrackId = new Map(trackRows.map(row => [row.dataset.trackId, row]));
  const viewportWidth = Math.max(320, tracksScrollArea?.clientWidth || 800);
  const scrollLeft = Math.max(0, tracksScrollArea?.scrollLeft || 0);
  const visibleStart = Math.max(0, (scrollLeft - viewportWidth * 1.5) / Math.max(1, pxPerSec));
  const visibleEnd = (scrollLeft + viewportWidth * 2.5) / Math.max(1, pxPerSec);

  project.clips.forEach(clip => {
    // 画面から大きく離れたクリップはDOM化せず、プロジェクトデータだけ保持する。
    if (clip.start + clip.duration < visibleStart || clip.start > visibleEnd) return;
    const trackRow = rowByTrackId.get(clip.trackId);
    if (!trackRow) return;

    const isSelected = selectedClipIds.has(clip.id);

    const clipEl = document.createElement('div');
    clipEl.className = `timeline-clip ${clip.type} ${isSelected ? 'selected' : ''}`;
    clipEl.dataset.clipId = clip.id;
    clipEl.dataset.assetId = clip.assetId || '';
    clipEl.style.left = `${clip.start * pxPerSec}px`;
    clipEl.style.width = `${Math.max(24, clip.duration * pxPerSec)}px`;
    clipEl.textContent = clip.type === 'text' ? (clip.text.split('\n')[0] || '') : clip.name;
    if (clip.type === 'audio') {
      const audioAsset = assets[clip.assetId];
      if (audioAsset?.waveform) {
        clipEl.style.backgroundImage = `url(${audioAsset.waveform})`;
        clipEl.style.backgroundSize = '100% 100%';
        clipEl.style.backgroundRepeat = 'no-repeat';
        clipEl.style.backgroundColor = 'transparent';
      } else queueVisibleAudioWaveform(clip.assetId);
    }

    const handleLeft = document.createElement('div');
    handleLeft.className = 'clip-handle-left';
    clipEl.appendChild(handleLeft);

    const handleRight = document.createElement('div');
    handleRight.className = 'clip-handle-right';
    clipEl.appendChild(handleRight);
    updateTimelineClipGeometry(clipEl, clip);

    let suppressNextClipClick = false;
    clipEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (suppressNextClipClick) {
        suppressNextClipClick = false;
        return;
      }
      selectClip(clip.id, e.ctrlKey || e.metaKey || e.shiftKey, e.ctrlKey || e.metaKey);
    });

    // macOSのCtrl+クリック（コンテキストメニュー扱い）と、通常のCtrl/Cmd+クリックの両方で
    // 選択状態を確実にトグルする。修飾キー付きクリックではドラッグを開始しない。
    clipEl.addEventListener('contextmenu', (e) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    });

    let isDragging = false, startX = 0;
    let initialClipStates = [];

    clipEl.addEventListener('pointerdown', (e) => {
      if (e.target.classList.contains('clip-handle-right') || e.target.classList.contains('clip-handle-left')) return;
      e.stopPropagation();

      if (e.button === 0 && (e.ctrlKey || e.metaKey)) {
        selectClip(clip.id, true, true);
        suppressNextClipClick = true;
        e.preventDefault();
        return;
      }

      if (!selectedClipIds.has(clip.id)) {
        selectClip(clip.id, e.ctrlKey || e.shiftKey, e.ctrlKey);
      }

      saveUndoState();
      isDragging = true; 
      startX = e.clientX;

      const trackIds = project.tracks.map(t => t.id);

      initialClipStates = Array.from(selectedClipIds).map(id => {
        const c = project.clips.find(item => item.id === id);
        return {
          clip: c,
          initialStart: c.start,
          initialTrackId: c.trackId,
          initialTrackIndex: trackIds.indexOf(c.trackId)
        };
      });

      if (clip.type === 'audio') {
        const asset = assets[clip.assetId];
        if (asset && asset.waveform) {
          clipEl.style.backgroundImage = `url(${asset.waveform})`;
          clipEl.style.backgroundSize = '100% 100%';
          clipEl.style.backgroundRepeat = 'no-repeat';
          clipEl.style.backgroundColor = 'transparent'; 
        } else {
          clipEl.style.backgroundColor = 'var(--clip-audio)';
        }
      } else {
        clipEl.style.backgroundColor = `var(--clip-${clip.type})`;
      }

      const mainInitialState = initialClipStates.find(s => s.clip.id === clip.id);
      const baseInitialStart = mainInitialState ? mainInitialState.initialStart : clip.start;
      const baseInitialTrackIndex = mainInitialState ? mainInitialState.initialTrackIndex : trackIds.indexOf(clip.trackId);

      const onMove = (me) => {
        if (!isDragging) return;
        const deltaX = (me.clientX - startX) / pxPerSec;

        let requestedDelta = deltaX;
        if (isSnapEnabled) {
          const snapDistanceSec = 10 / pxPerSec;
          let bestDelta = requestedDelta;
          let minDiff = snapDistanceSec;
          const targets = [0, currentTime];
          project.clips.forEach(other => {
            if (!selectedClipIds.has(other.id)) {
              targets.push(other.start);
              targets.push(other.start + other.duration);
            }
          });
          // グループ内の各アイテムの左右端を吸着候補にする。
          initialClipStates.forEach(state => {
            [state.initialStart, state.initialStart + state.clip.duration].forEach(edge => {
              targets.forEach(target => {
                const candidateDelta = target - edge;
                const diff = Math.abs(candidateDelta - requestedDelta);
                if (diff < minDiff) { minDiff = diff; bestDelta = candidateDelta; }
              });
            });
          });
          requestedDelta = bestDelta;
        }
        const minSelectedStart = Math.min(...initialClipStates.map(state => state.initialStart));
        const deltaSec = Math.max(-minSelectedStart, requestedDelta);
        const mainTargetStart = baseInitialStart + deltaSec;

        const trackRows = Array.from(document.querySelectorAll('.track-row'));
        let currentMouseTrackId = null;
        for (let row of trackRows) {
          const rect = row.getBoundingClientRect();
          if (me.clientY >= rect.top && me.clientY <= rect.bottom) {
            currentMouseTrackId = row.dataset.trackId;
            break;
          }
        }

        let deltaTrackIndex = 0;
        if (currentMouseTrackId) {
          const currentTrackIndex = trackIds.indexOf(currentMouseTrackId);
          if (currentTrackIndex !== -1 && baseInitialTrackIndex !== -1) {
            deltaTrackIndex = currentTrackIndex - baseInitialTrackIndex;
          }
        }

        const proposed = initialClipStates.map(state => {
          let newTrackIndex = state.initialTrackIndex + deltaTrackIndex;
          newTrackIndex = Math.max(0, Math.min(trackIds.length - 1, newTrackIndex));
          return {
            clip: state.clip,
            start: Math.max(0, state.initialStart + deltaSec),
            trackId: trackIds[newTrackIndex]
          };
        });

        // 複数選択の移動は重複不可。単体を手でドラッグしたときだけ重複を許可する。
        if (proposed.length > 1) {
          const collides = proposed.some(item => project.clips.some(other => {
            if (selectedClipIds.has(other.id) || other.trackId !== item.trackId) return false;
            return Math.max(item.start, other.start) < Math.min(item.start + item.clip.duration, other.start + other.duration) - 0.001;
          }));
          if (collides) return;
        }

        proposed.forEach(item => {
          item.clip.start = item.start;
          item.clip.trackId = item.trackId;
        });

        recalcProjectDuration();
        updateTimelineScale();
        renderTimelineClips();
        renderCanvas();
      };

      const onUp = () => {
        if (!isDragging) return;
        isDragging = false;
        
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);

        recalcProjectDuration();
        updateTimelineScale();
        renderTimelineClips();
        renderCanvas();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    handleLeft.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      saveUndoState();
      const group = selectedClipIds.size > 1 && selectedClipIds.has(clip.id)
        ? project.clips.filter(item => selectedClipIds.has(item.id)).map(item => ({ clip: item, start: item.start, duration: item.duration, sourceOffset: item.sourceOffset || 0 }))
        : [{ clip, start: clip.start, duration: clip.duration, sourceOffset: clip.sourceOffset || 0 }];
      const startX = e.clientX;
      const onMove = (me) => {
        let delta = (me.clientX - startX) / pxPerSec;
        delta = getSnappedResizeDelta(group, delta, 'left');
        const proposed = group.map(state => {
          let nextStart = Math.max(0, state.start + delta);
          let nextDuration = state.duration - (nextStart - state.start);
          if (nextDuration < 0.001) { nextDuration = 0.001; nextStart = state.start + state.duration - 0.001; }
          let nextOffset = state.sourceOffset;
          if (state.clip.type === 'video' || state.clip.type === 'audio') {
            const rate = getAveragePlaybackRate(state.clip);
            const isReverse = getClipPlaybackRate(state.clip, state.start) < 0;
            nextOffset = isReverse ? state.sourceOffset : Math.max(0, state.sourceOffset - (nextDuration - state.duration) * rate);
            const source = assets[state.clip.assetId];
            if (source && Number.isFinite(source.duration) && nextOffset + nextDuration * rate > source.duration) return null;
          }
          return { ...state, nextStart, nextDuration, nextOffset };
        });
        if (proposed.some(item => !item)) return;
        if (proposed.some(item => hasOverlap(item.clip.trackId, item.nextStart, item.nextDuration, proposed.map(p => p.clip.id)))) return;
        for (let i = 0; i < proposed.length; i++) {
          for (let k = i + 1; k < proposed.length; k++) {
            const a = proposed[i], b = proposed[k];
            if (a.clip.trackId === b.clip.trackId && Math.max(a.nextStart, b.nextStart) < Math.min(a.nextStart + a.nextDuration, b.nextStart + b.nextDuration) - 0.001) return;
          }
        }
        proposed.forEach(item => { item.clip.start = item.nextStart; item.clip.duration = item.nextDuration; item.clip.sourceOffset = item.nextOffset; });
        recalcProjectDuration(); updateTimelineScale(); renderTimelineClips(); renderCanvas();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        recalcProjectDuration(); updateTimelineScale(); renderTimelineClips(); renderCanvas();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    handleRight.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      saveUndoState();
      const group = selectedClipIds.size > 1 && selectedClipIds.has(clip.id)
        ? project.clips.filter(item => selectedClipIds.has(item.id)).map(item => ({ clip: item, start: item.start, duration: item.duration, sourceOffset: item.sourceOffset || 0 }))
        : [{ clip, start: clip.start, duration: clip.duration, sourceOffset: clip.sourceOffset || 0 }];
      const startX = e.clientX;
      const onMove = (me) => {
        let delta = (me.clientX - startX) / pxPerSec;
        delta = getSnappedResizeDelta(group, delta, 'right');
        const proposed = group.map(state => {
          let duration = Math.max(0.001, state.duration + delta);
          let nextOffset = state.sourceOffset;
          if (state.clip.type === 'video' || state.clip.type === 'audio') {
            const source = assets[state.clip.assetId];
            const rate = Math.max(0.01, getAveragePlaybackRate(state.clip));
            const isReverse = getClipPlaybackRate(state.clip, state.start) < 0;
            if (isReverse) {
              duration = Math.min(duration, Math.max(0.001, state.duration + state.sourceOffset / rate));
              nextOffset = Math.max(0, state.sourceOffset + (state.duration - duration) * rate);
            } else if (source && Number.isFinite(source.duration) && source.duration > 0) {
              duration = Math.min(duration, Math.max(0.001, (source.duration - state.sourceOffset) / rate));
            }
          }
          return { ...state, nextDuration: duration, nextOffset };
        });
        if (proposed.some(item => hasOverlap(item.clip.trackId, item.start, item.nextDuration, proposed.map(p => p.clip.id)))) return;
        for (let i = 0; i < proposed.length; i++) {
          for (let k = i + 1; k < proposed.length; k++) {
            const a = proposed[i], b = proposed[k];
            if (a.clip.trackId === b.clip.trackId && Math.max(a.start, b.start) < Math.min(a.start + a.nextDuration, b.start + b.nextDuration) - 0.001) return;
          }
        }
        proposed.forEach(item => { item.clip.duration = item.nextDuration; if (item.nextOffset !== undefined) item.clip.sourceOffset = item.nextOffset; });
        recalcProjectDuration(); updateTimelineScale(); renderTimelineClips(); renderCanvas();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        recalcProjectDuration(); updateTimelineScale(); renderTimelineClips(); renderCanvas();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    trackRow.appendChild(clipEl);
  });
}

function syncEffectPanelCards(clip) {
  if (!clip) return;
  if (!clip.effectPanelCollapsed || typeof clip.effectPanelCollapsed !== 'object') clip.effectPanelCollapsed = {};
  if (!clip.effectCardOrder || !Array.isArray(clip.effectCardOrder)) clip.effectCardOrder = {};
  document.querySelectorAll('#clipProps .effect-stack').forEach(stack => {
    const cards = Array.from(stack.querySelectorAll(':scope > [data-effect-card]'));
    const stackKey = stack.id === 'audioPropsGroup' ? 'audio' : 'video';
    const savedOrder = Array.isArray(clip.effectCardOrder[stackKey]) ? clip.effectCardOrder[stackKey] : [];
    const rank = new Map(savedOrder.map((key, index) => [key, index]));
    cards.sort((a, b) => (rank.get(a.dataset.effectCard) ?? 999) - (rank.get(b.dataset.effectCard) ?? 999));
    const anchor = stack.querySelector('.effect-global-settings');
    cards.forEach(card => stack.insertBefore(card, anchor || null));
  });
  document.querySelectorAll('#clipProps [data-effect-card]').forEach(card => {
    const key = card.dataset.effectCard;
    const collapsed = clip.effectPanelCollapsed[key] === true;
    const content = card.querySelector('[data-effect-content]');
    const button = card.querySelector('[data-effect-collapse]');
    if (content) content.hidden = collapsed;
    if (button) {
      button.textContent = collapsed ? '▸' : '▾';
      button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      button.title = collapsed ? '設定を展開' : '設定を折りたたむ';
    }
  });
}

function renderEffectAnimationControls(effect, prop, min, max, step, suffix = '', effectIndex = -1, stackKey = 'video') {
  const anim = effect.anim?.[prop] || { mode: 'none', start: effect[prop], end: effect[prop], easing: 3 };
  const mode = anim.mode || 'none';
  const start = Number(anim.start ?? effect[prop] ?? min);
  const end = Number(anim.end ?? start);
  const id = String(effect.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return `<div class="effect-animation-controls" data-effect-anim="${prop}" data-effect-id="${id}" data-effect-index="${effectIndex}" data-effect-type="${effect.type}" data-effect-stack="${stackKey}">
    <div class="effect-animation-row"><span>変化</span><select data-effect-anim-action="mode" data-effect-anim-prop="${prop}" data-effect-id="${id}" data-effect-index="${effectIndex}" data-effect-type="${effect.type}" data-effect-stack="${stackKey}">
      <option value="none" ${mode === 'none' ? 'selected' : ''}>固定</option><option value="linear" ${mode === 'linear' ? 'selected' : ''}>直線移動</option><option value="easeInOut" ${mode === 'easeInOut' ? 'selected' : ''}>加減速</option><option value="easeIn" ${mode === 'easeIn' ? 'selected' : ''}>イーズイン</option><option value="easeOut" ${mode === 'easeOut' ? 'selected' : ''}>イーズアウト</option></select></div>
    <div class="effect-animation-values"><label>開始 <input type="number" min="${min}" max="${max}" step="${step}" value="${start}" data-effect-anim-action="start" data-effect-anim-prop="${prop}" data-effect-id="${id}" data-effect-index="${effectIndex}" data-effect-type="${effect.type}" data-effect-stack="${stackKey}"> ${suffix}</label><label class="effect-animation-end" ${mode === 'none' ? 'hidden' : ''}>終了 <input type="number" min="${min}" max="${max}" step="${step}" value="${end}" data-effect-anim-action="end" data-effect-anim-prop="${prop}" data-effect-id="${id}" data-effect-index="${effectIndex}" data-effect-type="${effect.type}" data-effect-stack="${stackKey}"> ${suffix}</label></div>
    <label class="effect-animation-easing" ${['easeIn','easeOut','easeInOut'].includes(mode) ? '' : 'hidden'}>加減速の強さ <input type="range" min="1" max="8" step="0.25" value="${Number(anim.easing) || 3}" data-effect-anim-action="easing" data-effect-anim-prop="${prop}" data-effect-id="${id}" data-effect-index="${effectIndex}" data-effect-type="${effect.type}" data-effect-stack="${stackKey}"></label>
  </div>`;
}

function renderVideoEffectCards(clip) {
  const list = document.getElementById('videoEffectList');
  if (!list) return;
  const effects = Array.isArray(clip.videoEffects) ? clip.videoEffects : [];
  const labels = { brightness: '明るさ', contrast: 'コントラスト', saturate: '彩度', outline: '縁取り', blur: 'ぼかし（アイテム全体）', 'edge-blur': '境界ぼかし', mosaic: 'モザイク（アイテム全体）', clip: 'クリッピング', 'round-corners': '角丸', rotate3d: '3D回転' };
  const safeValue = value => Math.max(0, Math.min(200, Number.isFinite(Number(value)) ? Number(value) : 100));
  list.innerHTML = effects.map((effect, index) => {
    const type = labels[effect.type] ? effect.type : 'brightness';
    const id = String(effect.id || `ve_${index}`).replace(/[^a-zA-Z0-9_-]/g, '');
    const collapsed = effect.collapsed === true;
    let controls = '';
    if (type === 'outline') {
      const value = Math.max(1, Math.min(20, getEffectAnimVal(effect, 'value', clip, 4)));
      controls = `<label class="video-effect-value-label">太さ：<output>${value}px</output></label><input type="range" min="1" max="20" step="1" value="${value}" data-video-effect-action="value" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" style="width:100%;"><input type="number" min="1" max="20" step="1" value="${value}" data-video-effect-action="value" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-label="縁取りの太さ（px）">${renderEffectAnimationControls(effect, 'value', 1, 20, 1, 'px', index, 'video')}<label class="video-effect-value-label">色 <input type="color" value="${effect.color || '#ffffff'}" data-video-effect-action="color" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video"></label>`;
    } else if (type === 'blur' || type === 'mosaic' || type === 'edge-blur') {
      const minValue = type === 'edge-blur' ? 0 : 1;
      const maxValue = type === 'edge-blur' ? 200 : 100;
      const value = Math.max(minValue, Math.min(maxValue, getEffectAnimVal(effect, 'value', clip, type === 'mosaic' ? 16 : (type === 'edge-blur' ? 0 : 8))));
      const label = type === 'blur' ? 'ぼかし半径' : type === 'mosaic' ? 'ブロックサイズ' : '境界ぼかし幅';
      controls = `<label class="video-effect-value-label">${label}：<output>${value}px</output></label><input type="range" min="${minValue}" max="${maxValue}" step="1" value="${value}" data-video-effect-action="value" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" style="width:100%;"><input type="number" min="${minValue}" max="${maxValue}" step="1" value="${value}" data-video-effect-action="value" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-label="${label}（px）">${renderEffectAnimationControls(effect, 'value', minValue, maxValue, 1, 'px', index, 'video')}<div class="effect-panel-note">${type === 'edge-blur' ? 'アイテムの四辺を内側に向かって透過させ、背景になじませます。' : '効果は選択中アイテムの表示全体に適用されます。元の素材データや書き出し解像度は変更しません。'}</div>`;
    } else if (type === 'round-corners') {
      const value = Math.max(0, Math.min(500, getEffectAnimVal(effect, 'value', clip, 24)));
      controls = `<label class="video-effect-value-label">角丸半径：<output>${Math.round(value)}px</output></label><input type="range" min="0" max="500" step="1" value="${value}" data-video-effect-action="value" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" style="width:100%;"><input type="number" min="0" max="500" step="1" value="${value}" data-video-effect-action="value" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-label="角丸半径（px）">${renderEffectAnimationControls(effect, 'value', 0, 500, 1, 'px', index, 'video')}<div class="effect-panel-note">アイテムの四隅を丸くします。0pxで角丸なしになります。</div>`;
    } else if (type === 'rotate3d') {
      const axis = (key, label) => {
        const value = Math.max(-36000, Math.min(36000, getEffectAnimVal(effect, key, clip, 0)));
        const sliderValue = Math.max(-360, Math.min(360, value));
        return `<div class="audio-effect-control"><label>${label}：<output>${Math.round(value)}°</output></label><input type="range" min="-360" max="360" step="1" value="${sliderValue}" data-video-effect-action="${key}" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-label="${label}角度スライダー（±360度）"><input type="number" min="-36000" max="36000" step="1" value="${value}" data-video-effect-action="${key}" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-label="${label}角度（度）">${renderEffectAnimationControls(effect, key, -36000, 36000, 1, '°', index, 'video')}</div>`;
      };
      controls = `<div class="effect-panel-note">X・Y・Z軸を中心に平面を3D回転します。正射影方式のため、遠近感による台形変形は行いません。</div>${axis('rotateX','X軸')}${axis('rotateY','Y軸')}${axis('rotateZ','Z軸')}`;
    } else if (type === 'clip') {
      const width = Math.max(1, Math.min(100, getEffectAnimVal(effect, 'width', clip, 100)));
      const height = Math.max(1, Math.min(100, getEffectAnimVal(effect, 'height', clip, 100)));
      const clipBounds = getClipBounds(clip);
      const widthPx = Math.round(effect.widthPx !== undefined && !(effect.anim?.width && effect.anim.width.mode !== 'none') ? Number(effect.widthPx) : (clipBounds ? clipBounds.width * width / 100 : width));
      const heightPx = Math.round(effect.heightPx !== undefined && !(effect.anim?.height && effect.anim.height.mode !== 'none') ? Number(effect.heightPx) : (clipBounds ? clipBounds.height * height / 100 : height));
      controls = `<div class="clip-effect-grid">
        <div class="clip-effect-control"><label>表示幅 <output>${width}%</output></label><input type="range" min="1" max="100" step="1" value="${width}" data-video-effect-action="clip-width" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video"><input type="number" min="1" max="20000" step="1" value="${widthPx}" data-video-effect-action="clip-width-px" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-label="クリッピング幅（px）">${renderEffectAnimationControls(effect, 'width', 1, 100, 1, '%', index, 'video')}</div>
        <div class="clip-effect-control"><label>表示高さ <output>${height}%</output></label><input type="range" min="1" max="100" step="1" value="${height}" data-video-effect-action="clip-height" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video"><input type="number" min="1" max="20000" step="1" value="${heightPx}" data-video-effect-action="clip-height-px" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-label="クリッピング高さ（px）">${renderEffectAnimationControls(effect, 'height', 1, 100, 1, '%', index, 'video')}</div>
        <label>横方向の揃え<select data-video-effect-action="clip-align-x" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video"><option value="left" ${effect.alignX === 'left' ? 'selected' : ''}>左揃え</option><option value="center" ${!effect.alignX || effect.alignX === 'center' ? 'selected' : ''}>中央揃え</option><option value="right" ${effect.alignX === 'right' ? 'selected' : ''}>右揃え</option></select></label>
        <label>縦方向の揃え<select data-video-effect-action="clip-align-y" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video"><option value="top" ${effect.alignY === 'top' ? 'selected' : ''}>上揃え</option><option value="middle" ${!effect.alignY || effect.alignY === 'middle' ? 'selected' : ''}>中央揃え</option><option value="bottom" ${effect.alignY === 'bottom' ? 'selected' : ''}>下揃え</option></select></label>
      </div><div class="effect-panel-note">表示領域を縮め、左・中央・右／上・中央・下の位置に揃えて切り抜きます。</div>`;
    } else {
      const value = safeValue(getEffectAnimVal(effect, 'value', clip, 100));
      controls = `<label class="video-effect-value-label">${labels[type]}：<output>${value}%</output></label><input type="range" min="0" max="200" step="1" value="${value}" data-video-effect-action="value" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" style="width:100%;">${renderEffectAnimationControls(effect, 'value', 0, 200, 1, '%', index, 'video')}<div class="effect-panel-note">100%が元の状態です。</div>`;
    }
    return `<section class="effect-card video-effect-card" data-video-effect-id="${id}">
      <div class="effect-card-header">
        <span class="effect-card-name">${labels[type]}</span>
        <div class="effect-card-actions">
          <label class="effect-enabled-toggle"><input type="checkbox" data-video-effect-action="enabled" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" ${effect.enabled !== false ? 'checked' : ''}> 有効</label>
          <button type="button" class="effect-card-reset" data-video-effect-action="reset" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video">初期化</button>
          <button type="button" class="effect-card-reset" data-video-effect-action="move-up" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" title="上へ">↑</button>
          <button type="button" class="effect-card-reset" data-video-effect-action="move-down" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" title="下へ">↓</button>
          <button type="button" class="effect-card-reset" data-video-effect-action="duplicate" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video">複製</button>
          <button type="button" class="effect-card-reset" data-video-effect-action="remove" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video">削除</button>
          <button type="button" class="effect-collapse-btn" data-video-effect-action="collapse" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="video" aria-expanded="${collapsed ? 'false' : 'true'}">${collapsed ? '▸' : '▾'}</button>
        </div>
      </div>
      <div class="effect-card-content" ${collapsed ? 'hidden' : ''}>${controls}</div>
    </section>`;
  }).join('');
  if (!effects.length) list.innerHTML = '<div class="effect-empty-note">追加エフェクトはありません。</div>';
  if (selectedClipIds.size > 1) list.querySelectorAll('[data-video-effect-action="reset"], [data-video-effect-action="move-up"], [data-video-effect-action="move-down"], [data-video-effect-action="duplicate"], [data-video-effect-action="remove"], [data-video-effect-action="collapse"]').forEach(button => { button.hidden = true; });
}

function renderAudioEffectCards(clip) {
  const list = document.getElementById('audioEffectList');
  if (!list) return;
  const effects = Array.isArray(clip.audioEffects) ? clip.audioEffects : [];
  const labels = { equalizer: 'イコライザー', pan: '左右バランス', reverb: 'リバーブ', pitch: '音程変更' };
  list.innerHTML = effects.map((effect, index) => {
    const type = labels[effect.type] ? effect.type : 'equalizer';
    const id = String(effect.id || `ae_${index}`).replace(/[^a-zA-Z0-9_-]/g, '');
    const collapsed = effect.collapsed === true;
    let controls = '';
    if (type === 'equalizer') {
      controls = `<div class="audio-eq-grid">${EQ_BANDS.map(band => {
        const value = Math.max(-12, Math.min(12, getEqBandValue(effect, band.key)));
        const legacyKey = band.key === 'eq250' ? 'low' : band.key === 'eq1k' ? 'mid' : band.key === 'eq4k' ? 'high' : null;
        const animationEffect = effect[band.key] !== undefined || !legacyKey || !effect.anim?.[legacyKey]
          ? effect
          : { ...effect, [band.key]: value, anim: { ...(effect.anim || {}), [band.key]: effect.anim[legacyKey] } };
        return `<div class="audio-effect-control"><label>${band.label}</label><output>${value} dB</output><input type="range" min="-12" max="12" step="1" value="${value}" data-audio-effect-param="${band.key}" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio">${renderEffectAnimationControls(animationEffect, band.key, -12, 12, 1, 'dB', index, 'audio')}</div>`;
      }).join('')}</div><div class="effect-panel-note">10バンド・各帯域 ±12 dB。旧プロジェクトの3帯域設定も読み込み時の音色を引き継ぎます。</div>`;
    } else if (type === 'pitch') {
      const semitones = Math.max(-24, Math.min(24, Number(effect.semitones) || 0));
      const mode = effect.mode === 'linked' ? 'linked' : 'preserve';
      controls = `<div class="audio-effect-control"><label>音程：<output>${semitones > 0 ? '+' : ''}${semitones} 半音</output></label><input type="range" min="-24" max="24" step="1" value="${semitones}" data-audio-effect-param="semitones" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio">${renderEffectAnimationControls(effect, 'semitones', -24, 24, 1, '半音', index, 'audio')}</div><div class="audio-effect-control"><label>変更方式</label><select data-audio-effect-param="pitchMode" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio"><option value="preserve" ${mode === 'preserve' ? 'selected' : ''}>音程のみ変更（長さ維持）</option><option value="linked" ${mode === 'linked' ? 'selected' : ''}>速度連動（音声の進み方も変化）</option></select></div><div class="effect-panel-note">長さ維持方式はプレビュー開始時にこのクリップの音声範囲を一時処理し、停止時に解放します。長尺素材ではメモリ・CPU負荷が高くなります。書き出しでは区間ごとに処理します。時間維持方式ではクリップ長さは変わりません。速度連動方式では音程変更に合わせて素材の進行速度とクリップ長さも変化します。音程のアニメーションはプレビューでも1秒区間ごとに反映します。書き出しも1秒区間で処理し、区間ごとの補正差を抑えます。</div>`;
    } else if (type === 'pan') {
      const value = Math.max(-100, Math.min(100, Number(effect.pan) || 0));
      controls = `<div class="audio-effect-control">左右：<output>${value === 0 ? '中央' : value < 0 ? `左 ${Math.abs(value)}%` : `右 ${value}%`}</output><input type="range" min="-100" max="100" step="1" value="${value}" data-audio-effect-param="pan" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio">${renderEffectAnimationControls(effect, 'pan', -100, 100, 1, '%', index, 'audio')}</div>`;
    } else {
      const amount = Math.max(0, Math.min(100, Number(effect.amount ?? 25))); const room = Math.max(0.3, Math.min(3, Number(effect.room ?? 1.5)));
      controls = `<div class="audio-effect-control">残響量：<output>${amount}%</output><input type="range" min="0" max="100" step="1" value="${amount}" data-audio-effect-param="amount" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio">${renderEffectAnimationControls(effect, 'amount', 0, 100, 1, '%', index, 'audio')}</div><div class="audio-effect-control">残響の長さ：<output>${room.toFixed(1)} 秒</output><input type="range" min="0.3" max="3" step="0.1" value="${room}" data-audio-effect-param="room" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio"><div class="effect-panel-note">残響の長さは残響音の生成特性に関わるため、固定値で設定します。</div></div>`;
    }
    return `<section class="effect-card audio-effect-card" data-audio-effect-id="${id}"><div class="effect-card-header"><span class="effect-card-name">${labels[type]}</span><div class="effect-card-actions"><label class="effect-enabled-toggle"><input type="checkbox" data-audio-effect-action="enabled" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio" ${effect.enabled !== false ? 'checked' : ''}> 有効</label><button type="button" class="effect-card-reset" data-audio-effect-action="reset" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio">初期化</button><button type="button" class="effect-card-reset" data-audio-effect-action="up" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio" title="上へ">↑</button><button type="button" class="effect-card-reset" data-audio-effect-action="down" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio" title="下へ">↓</button><button type="button" class="effect-card-reset" data-audio-effect-action="duplicate" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio">複製</button><button type="button" class="effect-card-reset" data-audio-effect-action="remove" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio">削除</button><button type="button" class="effect-collapse-btn" data-audio-effect-action="collapse" data-effect-id="${id}" data-effect-index="${index}" data-effect-type="${type}" data-effect-stack="audio" aria-expanded="${collapsed ? 'false' : 'true'}">${collapsed ? '▸' : '▾'}</button></div></div><div class="effect-card-content" ${collapsed ? 'hidden' : ''}>${controls}</div></section>`;
  }).join('');
  if (!effects.length) list.innerHTML = '<div class="effect-empty-note">追加音声エフェクトはありません。</div>';
  if (selectedClipIds.size > 1) list.querySelectorAll('[data-audio-effect-action="reset"], [data-audio-effect-action="up"], [data-audio-effect-action="down"], [data-audio-effect-action="duplicate"], [data-audio-effect-action="remove"], [data-audio-effect-action="collapse"]').forEach(button => { button.hidden = true; });
}

function getBulkCommonTargets(selectedClips, field) {
  // 設定項目ごとに、その項目を持つアイテム種別を判定する。
  // 混在選択でも対象項目を持つアイテムだけを抽出し、対象外は選択状態・値ともに変更しない。
  const supportedTypes = {
    posX: ['video', 'image', 'text', 'shape', 'effect'],
    posY: ['video', 'image', 'text', 'shape', 'effect'],
    scale: ['video', 'image', 'text', 'shape', 'effect'],
    rotation: ['video', 'image', 'text', 'shape', 'effect'],
    opacity: ['video', 'image', 'text', 'shape', 'effect'],
    volume: ['video', 'audio'],
    fadeIn: ['video', 'audio', 'image', 'text', 'shape', 'effect'],
    fadeOut: ['video', 'audio', 'image', 'text', 'shape', 'effect'],
    start: ['video', 'audio', 'image', 'text', 'shape', 'effect'],
    duration: ['video', 'audio', 'image', 'text', 'shape', 'effect'],
    scaleX: ['shape', 'effect'],
    scaleY: ['shape', 'effect'],
    effectStrength: ['effect']
  };
  const allowed = supportedTypes[field];
  if (!allowed) return [];
  return selectedClips.filter(item => {
    if (!allowed.includes(item.type)) return false;
    // 変換先プロパティが定義されるアイテム種別であることも確認する。
    // text は positionX/Y、shape/effect は scaleX/Y など、種別ごとの保存キーを使う。
    if (['fadeIn', 'fadeOut', 'start', 'duration'].includes(field)) return true;
    return getBulkCommonPropertyKeys(item, field).length > 0;
  });
}

function getBulkCommonPropertyKeys(item, field) {
  if (field === 'posX') return [item.type === 'text' ? 'positionX' : 'posX'];
  if (field === 'posY') return [item.type === 'text' ? 'positionY' : 'posY'];
  if (field === 'scale') {
    if (item.type === 'text') return ['fontSize'];
    if (item.type === 'shape' || item.type === 'effect') return ['scaleX', 'scaleY'];
    return ['scale'];
  }
  if (field === 'rotation' || field === 'opacity' || field === 'volume' || field === 'scaleX' || field === 'scaleY' || field === 'effectStrength') return [field];
  return [];
}

function getBulkCommonValue(item, field, edge = 'start') {
  if (field === 'fadeIn' || field === 'fadeOut' || field === 'start' || field === 'duration' || field === 'effectStrength') return Number(item[field]) || 0;
  const keys = getBulkCommonPropertyKeys(item, field);
  if (!keys.length) return 0;
  const values = keys.map(key => {
    const anim = item.anim && item.anim[key];
    if (anim && anim[edge] !== undefined) return Number(anim[edge]);
    if (edge === 'end' && anim && anim.start !== undefined && (anim.mode || 'none') === 'none') return Number(anim.start);
    return Number(item[key] !== undefined ? item[key] : (field === 'opacity' ? 100 : field === 'volume' ? 100 : field === 'scale' ? (key === 'fontSize' ? 60 : key === 'scaleX' ? (item.type === 'effect' ? 30 : 20) : key === 'scaleY' ? 20 : 100) : 50));
  });
  if (field === 'scale' && item.type === 'text') return values[0] / 0.6;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function setBulkCommonAnimation(item, field, mode, start, end, easing = 3) {
  const keys = getBulkCommonPropertyKeys(item, field);
  if (!keys.length) return;
  item.anim = item.anim || {};
  keys.forEach(key => {
    const factor = field === 'scale' && item.type === 'text' ? 0.6 : 1;
    const keyStart = start * factor;
    const keyEnd = end * factor;
    item.anim[key] = { mode, start: keyStart, end: mode === 'none' ? keyStart : keyEnd, easing: Math.max(1, Math.min(8, Number(easing) || 3)) };
    item[key] = keyStart;
  });
}

function syncBulkCommonControls(selectedClips) {
  const group = document.getElementById('bulkCommonTransformGroup');
  if (!group) return;
  const isMulti = selectedClips.length > 1;
  let anyAvailable = false;
  group.querySelectorAll('[data-bulk-common]').forEach(control => {
    const field = control.dataset.bulkCommon;
    const targets = getBulkCommonTargets(selectedClips, field);
    const available = isMulti && targets.length > 0;
    control.style.display = available ? '' : 'none';
    if (!available) return;
    anyAvailable = true;
    const first = targets[0];
    if (control.classList.contains('bulk-common-static')) {
      const input = control.querySelector('.bulk-common-static-value');
      if (input) input.value = Math.round(getBulkCommonValue(first, field) * 100) / 100;
      return;
    }
    const key = getBulkCommonPropertyKeys(first, field)[0];
    const anim = first.anim && first.anim[key];
    const mode = anim && anim.mode ? anim.mode : 'none';
    const start = getBulkCommonValue(first, field, 'start');
    const end = getBulkCommonValue(first, field, 'end');
    const modeSelect = control.querySelector('.bulk-common-mode');
    const startInput = control.querySelector('.bulk-common-start');
    const endInput = control.querySelector('.bulk-common-end');
    const easingInput = control.querySelector('.bulk-common-easing');
    const easingOutput = control.querySelector('.bulk-easing-wrap output');
    if (modeSelect) modeSelect.value = mode;
    if (startInput) startInput.value = Math.round(start * 100) / 100;
    if (endInput) endInput.value = Math.round(end * 100) / 100;
    if (easingInput) easingInput.value = String(Math.max(1, Math.min(8, Number(anim?.easing) || 3)));
    if (easingOutput && easingInput) easingOutput.value = easingInput.value;
    control.classList.toggle('is-animated', mode !== 'none');
    const easingWrap = control.querySelector('.bulk-easing-wrap');
    if (easingWrap) easingWrap.style.display = ['easeIn', 'easeOut', 'easeInOut'].includes(mode) ? 'flex' : 'none';
  });
  const homogeneous = selectedClips.length > 0 && selectedClips.every(item => item.type === selectedClips[0].type);
  group.style.display = anyAvailable ? 'block' : 'none';
}

function areEffectStacksCompatible(selectedClips, stackKey) {
  if (!selectedClips.length) return false;
  const signature = clip => (Array.isArray(clip[stackKey]) ? clip[stackKey] : []).map(effect => String(effect?.type || '')).sort().join('|');
  const first = signature(selectedClips[0]);
  return selectedClips.every(clip => signature(clip) === first);
}

function updateClipPropsUI() {
  const count = selectedClipIds.size;
  if (count === 0) {
    noSelectionMsg.style.display = 'block';
    multiSelectionMsg.style.display = 'none';
    clipProps.style.display = 'none';
    return;
  }

  noSelectionMsg.style.display = 'none';
  clipProps.style.display = 'block';

  if (count > 1) {
    multiSelectionMsg.style.display = 'block';
    document.getElementById('multiCount').textContent = count;
  } else {
    multiSelectionMsg.style.display = 'none';
  }

  const selectedClips = project.clips.filter(c => selectedClipIds.has(c.id));
  const clip = selectedClips[0];
  if (!clip) return;
  const isMulti = selectedClips.length > 1;
  const sameType = selectedClips.every(item => item.type === clip.type);
  if (!isMulti) syncEffectPanelCards(clip);
  const setDisabled = (id, disabled) => {
    const element = document.getElementById(id);
    if (element) element.disabled = disabled;
  };
  // 複数選択時は共通の設定だけを表示。時間・素材開始位置・再生速度は個別条件があるため対象外。
  ['propStartTime', 'propDuration'].forEach(id => setDisabled(id, false));
  ['propSourceOffset', 'propMediaWidth', 'propMediaHeight', 'propAspectLock'].forEach(id => setDisabled(id, isMulti));
  setDisabled('propTrackSelect', false);
  const multiHint = document.getElementById('multiSelectionHint');
  if (multiHint) multiHint.textContent = sameType
    ? '変更した設定は選択中の対応アイテムに一括適用されます。開始位置・長さも一括変更できます。'
    : '異なる種類のアイテムが混在していても、各設定に対応するアイテムだけへ一括適用できます。アニメーション方式・開始値・終了値も指定できます。';
  ['propClipName', 'propTrackSelect'].forEach(id => setDisabled(id, !sameType && id !== 'propClipName'));

  document.getElementById('propClipName').value = clip.name || '';
  document.getElementById('propStartTime').value = Math.round(clip.start * 100) / 100;
  document.getElementById('propDuration').value = Math.round(clip.duration * 1000) / 1000;
  const fadeInValue = clip.fadeIn || 0;
  const fadeOutValue = clip.fadeOut || 0;
  document.getElementById('propFadeIn').value = fadeInValue;
  document.getElementById('propFadeOut').value = fadeOutValue;
  document.getElementById('propFadeInEffect').value = fadeInValue;
  document.getElementById('propFadeOutEffect').value = fadeOutValue;

  propTrackSelect.value = clip.trackId;

  const isMedia = clip.type === 'video' || clip.type === 'image';
  const isText = clip.type === 'text';
  const isEffect = clip.type === 'effect';
  const isShape = clip.type === 'shape';
  const isAudioOrVideo = clip.type === 'video' || clip.type === 'audio';
  const canShowVideoEffects = selectedClips.every(item => ['video','image','text','shape'].includes(item.type)) && areEffectStacksCompatible(selectedClips, 'videoEffects');
  const canShowAudioEffects = selectedClips.every(item => ['video','audio'].includes(item.type)) && areEffectStacksCompatible(selectedClips, 'audioEffects');
  if (canShowVideoEffects) renderVideoEffectCards(clip);
  if (canShowAudioEffects) renderAudioEffectCards(clip);
  syncBulkCommonControls(selectedClips);

  playbackRateGroup.style.display = isAudioOrVideo && sameType ? 'block' : 'none';
  const basicAudioControlsGroup = document.getElementById('basicAudioControlsGroup');
  if (basicAudioControlsGroup) basicAudioControlsGroup.style.display = isAudioOrVideo && sameType ? 'block' : 'none';
  const sourcePositionGroup = document.getElementById('sourcePositionGroup');
  if (sourcePositionGroup) sourcePositionGroup.style.display = isAudioOrVideo && !isMulti ? 'block' : 'none';
  if (isAudioOrVideo) {
    const sourceOffsetInput = document.getElementById('propSourceOffset');
    const sourceInfo = document.getElementById('sourcePositionInfo');
    const sourceAsset = assets[clip.assetId];
    const sourceDuration = sourceAsset && Number.isFinite(sourceAsset.duration) ? sourceAsset.duration : null;
    const sourceOffset = Math.max(0, Number(clip.sourceOffset) || 0);
    const rate = getAveragePlaybackRate(clip);
    const sourceEnd = sourceOffset + clip.duration * rate;
    if (sourceOffsetInput) {
      sourceOffsetInput.value = Math.round(sourceOffset * 100) / 100;
      sourceOffsetInput.max = sourceDuration !== null ? sourceDuration : '';
    }
    if (sourceInfo) {
      const fmt = value => Number(value).toFixed(2) + ' 秒';
      sourceInfo.textContent = sourceDuration !== null
        ? `素材全体：${fmt(sourceDuration)} ／ 素材内の使用範囲：${fmt(sourceOffset)} ～ ${fmt(Math.min(sourceDuration, sourceEnd))} ／ 素材終端まで：${fmt(Math.max(0, sourceDuration - sourceEnd))}\nアイテム終端（タイムライン）：${fmt(clip.start + clip.duration)} ／ アイテム長さ：${fmt(clip.duration)}`
        : `素材の長さを取得できません。\nアイテム終端（タイムライン）：${fmt(clip.start + clip.duration)} ／ アイテム長さ：${fmt(clip.duration)}`;
    }
  }
  transformPropsGroup.style.display = isMedia && sameType ? 'block' : 'none';
  chromaPropsGroup.style.display = selectedClips.every(item => ['video','image','text','shape'].includes(item.type)) ? 'block' : 'none';
  const chromaCard = chromaPropsGroup.querySelector('[data-effect-card="chroma"]');
  if (chromaCard) chromaCard.style.display = isMedia && sameType ? '' : 'none';
  audioPropsGroup.style.display = selectedClips.every(item => ['video','audio'].includes(item.type)) ? 'block' : 'none';
  const audioAddRow = document.getElementById('addAudioEffectBtn')?.parentElement;
  if (audioAddRow) audioAddRow.style.display = selectedClips.every(item => ['video','audio'].includes(item.type)) ? '' : 'none';
  const audioEffectList = document.getElementById('audioEffectList');
  if (audioEffectList) { const eligible = selectedClips.every(item => ['video','audio'].includes(item.type)); audioEffectList.style.display = eligible ? '' : 'none'; if (isMulti && eligible && !canShowAudioEffects) audioEffectList.innerHTML = '<div class="effect-panel-note">選択中の音声エフェクトの種類・個数が一致していないため、一括編集できません。エフェクトの順番や設定値は異なっていても構いません。</div>'; }
  textPropsGroup.style.display = isText && sameType ? 'block' : 'none';
  effectPropsGroup.style.display = isEffect && sameType ? 'block' : 'none';
  shapePropsGroup.style.display = isShape && sameType ? 'block' : 'none';
  const videoAddRow = document.getElementById('addVideoEffectBtn')?.parentElement;
  const videoEffectList = document.getElementById('videoEffectList');
  if (videoAddRow) videoAddRow.style.display = selectedClips.every(item => ['video','image','text','shape'].includes(item.type)) ? '' : 'none';
  if (videoEffectList) {
    const eligible = selectedClips.every(item => ['video','image','text','shape'].includes(item.type));
    videoEffectList.style.display = eligible ? '' : 'none';
    if (isMulti && eligible && !canShowVideoEffects) videoEffectList.innerHTML = '<div class="effect-panel-note">選択中の映像エフェクトの種類・個数が一致していないため、一括編集できません。エフェクトの順番や設定値は異なっていても構いません。</div>';
  }
  document.getElementById('basicFadeGroup').style.display = (isAudioOrVideo || isMedia || isText || isShape || isEffect) && sameType ? 'block' : 'none';

  if (isAudioOrVideo && sameType) {
    syncYMMParamUI('param_playbackRate', 'playbackRate', clip);
    syncYMMParamUI('param_volume', 'volume', clip);
    syncYMMParamUI('param_volume_basic', 'volume', clip);
  }

  if (isMedia) {
    syncYMMParamUI('param_posX', 'posX', clip);
    syncYMMParamUI('param_posY', 'posY', clip);
    syncYMMParamUI('param_scale', 'scale', clip);
    syncYMMParamUI('param_rotation', 'rotation', clip);
    syncYMMParamUI('param_opacity', 'opacity', clip);
    const mediaBounds = getClipBounds(clip);
    const mediaWInput = document.getElementById('propMediaWidth');
    const mediaHInput = document.getElementById('propMediaHeight');
    const aspectLockInput = document.getElementById('propAspectLock');
    if (mediaWInput) mediaWInput.value = Math.round(clip.mediaWidth || (mediaBounds ? mediaBounds.width : 1));
    if (mediaHInput) mediaHInput.value = Math.round(clip.mediaHeight || (mediaBounds ? mediaBounds.height : 1));
    if (aspectLockInput) aspectLockInput.checked = clip.aspectLock !== false;

    document.getElementById('propChromaEnable').checked = clip.chromaEnable || false;
    document.getElementById('propChromaColor').value = clip.chromaColor || '#00ff00';
    document.getElementById('propChromaThreshold').value = clip.chromaThreshold !== undefined ? clip.chromaThreshold : 40;
  }

  if (isText) {
    document.getElementById('propTextContent').value = clip.text || '';
    document.getElementById('propTextVertical').checked = clip.isVertical || false;
    document.getElementById('propTextHAlign').value = clip.horizontalAlign || (clip.isVertical ? 'center' : (clip.textAlign || 'center'));
    document.getElementById('propTextVAlign').value = clip.verticalAlign || (clip.isVertical ? ((clip.textAlign === 'left') ? 'top' : (clip.textAlign === 'right') ? 'bottom' : 'middle') : 'middle');
    document.getElementById('propFontFamily').value = clip.fontFamily || 'sans-serif';
    const customFamilyMatch = String(clip.fontFamily || '').match(/^\"(.+)\"$/);
    if (customFamilyMatch) { const family = customFamilyMatch[1]; if (!Array.from(document.getElementById('propFontFamily').options).some(option => option.value === clip.fontFamily)) addFontOptionToSelect(document.getElementById('propFontFamily'), family, family); }
    document.getElementById('propFontWeight').value = ({ normal: '400', bold: '700' }[String(clip.fontWeight)] || String(clip.fontWeight || '700'));
    document.getElementById('propFontThickness').value = clip.fontThickness !== undefined ? clip.fontThickness : 0;
    document.getElementById('propFontStyleItalic').checked = clip.fontStyle === 'italic';

    syncYMMParamUI('param_textPosX', 'positionX', clip);
    syncYMMParamUI('param_textPosY', 'positionY', clip);
    syncYMMParamUI('param_fontSize', 'fontSize', clip);
    syncYMMParamUI('param_textRotation', 'rotation', clip);
    syncYMMParamUI('param_textOpacity', 'opacity', clip);

    document.getElementById('propTextColor').value = clip.color || '#ffffff';
    document.getElementById('propStrokeColor').value = clip.strokeColor || '#000000';
    document.getElementById('propStrokeSize').value = clip.strokeSize !== undefined ? clip.strokeSize : 8;
    document.getElementById('propTextPattern').value = clip.textPattern || 'solid';
    document.getElementById('propTextPatternBg').value = clip.textPatternBg || '#172554';
    document.getElementById('propTextPatternSize').value = clip.textPatternSize !== undefined ? clip.textPatternSize : Math.round(64 * (Number(clip.textPatternScale) || 1));
    document.getElementById('propBgEnable').checked = clip.bgEnable || false;
    document.getElementById('propBgColor').value = clip.bgColor || '#000000';
  }

  if (isEffect) {
    document.getElementById('propEffectType').value = clip.effectType || 'mosaic';
    document.getElementById('propEffectShape').value = clip.effectShape || 'rect';

    syncYMMParamUI('param_effectStrength', 'effectStrength', clip);
    syncYMMParamUI('param_effectPosX', 'posX', clip);
    syncYMMParamUI('param_effectPosY', 'posY', clip);
    syncYMMParamUI('param_effectScaleX', 'scaleX', clip);
    syncYMMParamUI('param_effectScaleY', 'scaleY', clip);
    syncYMMParamUI('param_effectRotation', 'rotation', clip);
    syncYMMParamUI('param_effectOpacity', 'opacity', clip);
  }

  if (isShape) {
    document.getElementById('propShapeType').value = clip.shapeType || 'rect';
    document.getElementById('propShapeFillEnable').checked = clip.fillEnable !== undefined ? clip.fillEnable : true;
    document.getElementById('propShapeFillColor').value = clip.fillColor || '#38bdf8';
    document.getElementById('propShapeStrokeColor').value = clip.strokeColor || '#ffffff';
    document.getElementById('propShapeStrokeSize').value = clip.strokeSize !== undefined ? clip.strokeSize : 4;
    document.getElementById('propShapeStrokeTransparent').checked = clip.strokeTransparent === true;
    document.getElementById('propShapeTriangleAngle').value = clip.triangleAngle !== undefined ? clip.triangleAngle : 60;
    document.getElementById('propShapePolygonSides').value = clip.polygonSides !== undefined ? clip.polygonSides : 6;
    document.getElementById('propShapePattern').value = clip.fillPattern || 'solid';
    document.getElementById('propShapePatternBg').value = clip.fillPatternBg || '#0f172a';
    document.getElementById('propShapePatternSize').value = clip.fillPatternSize !== undefined ? clip.fillPatternSize : Math.round(64 * (Number(clip.fillPatternScale) || 1));

    syncYMMParamUI('param_shapePosX', 'posX', clip);
    syncYMMParamUI('param_shapePosY', 'posY', clip);
    syncYMMParamUI('param_shapeScaleX', 'scaleX', clip);
    syncYMMParamUI('param_shapeScaleY', 'scaleY', clip);
    syncYMMParamUI('param_shapeRotation', 'rotation', clip);
    syncYMMParamUI('param_shapeOpacity', 'opacity', clip);
  }
}

function getSelectedEffectTargets(control, stackKey) {
  const selected = project.clips.filter(item => selectedClipIds.has(item.id));
  const index = Number(control?.dataset.effectIndex);
  const type = control?.dataset.effectType;
  if (!Number.isInteger(index) || index < 0 || !type) {
    if (selected.length !== 1) return [];
    const list = selected[0][stackKey] || [];
    const effect = list.find(item => item.id === control?.dataset.effectId);
    return effect ? [{ clip: selected[0], effect }] : [];
  }
  const referenceList = Array.isArray(selected[0]?.[stackKey]) ? selected[0][stackKey] : [];
  const occurrence = referenceList.slice(0, index + 1).filter(effect => effect?.type === type).length - 1;
  return selected.map(clip => {
    const list = Array.isArray(clip[stackKey]) ? clip[stackKey] : [];
    const matching = list.filter(effect => effect?.type === type);
    const effect = matching[occurrence];
    return effect ? { clip, effect } : null;
  }).filter(Boolean);
}

function setupPropertyListeners() {
  clipProps.addEventListener('click', (event) => {
    const button = event.target.closest('[data-effect-collapse]');
    if (!button) return;
    const key = button.dataset.effectCollapse;
    if (!key || selectedClipIds.size !== 1) return;
    const clip = project.clips.find(item => item.id === Array.from(selectedClipIds)[0]);
    if (!clip) return;
    if (!clip.effectPanelCollapsed || typeof clip.effectPanelCollapsed !== 'object') clip.effectPanelCollapsed = {};
    clip.effectPanelCollapsed[key] = clip.effectPanelCollapsed[key] !== true;
    syncEffectPanelCards(clip);
  });

  // Stage29: reset an individual card to its default values.
  clipProps.addEventListener('click', (event) => {
    const button = event.target.closest('[data-effect-reset]');
    if (!button || selectedClipIds.size !== 1) return;
    const clip = project.clips.find(item => item.id === Array.from(selectedClipIds)[0]);
    if (!clip) return;
    const key = button.dataset.effectReset;
    saveUndoState();
    if (key === 'chroma') {
      clip.chromaEnable = false; clip.chromaColor = '#00ff00'; clip.chromaThreshold = 40;
      document.getElementById('propChromaEnable').checked = false;
      document.getElementById('propChromaColor').value = '#00ff00';
      document.getElementById('propChromaThreshold').value = 40;
    } else if (key === 'volume') {
      clip.volume = 100;
      syncYMMParamUI('param_volume', 'volume', clip);
      syncYMMParamUI('param_volume_basic', 'volume', clip);
    } else if (key === 'fade') {
      clip.fadeIn = 0; clip.fadeOut = 0;
      ['propFadeIn','propFadeInEffect'].forEach(id => { const el = document.getElementById(id); if (el) el.value = 0; });
      ['propFadeOut','propFadeOutEffect'].forEach(id => { const el = document.getElementById(id); if (el) el.value = 0; });
    }
    renderTimelineClips(); renderCanvas();
  });

  // Reorder cards within their own audio/video effect stack.
  let draggedEffectCard = null;
  clipProps.addEventListener('dragstart', (event) => {
    const handle = event.target.closest('.effect-card-drag');
    if (!handle || selectedClipIds.size !== 1) { event.preventDefault(); return; }
    draggedEffectCard = handle.closest('[data-effect-card]');
    if (!draggedEffectCard) { event.preventDefault(); return; }
    draggedEffectCard.classList.add('dragging');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', draggedEffectCard.dataset.effectCard);
  });
  clipProps.addEventListener('dragover', (event) => {
    const target = event.target.closest('[data-effect-card]');
    if (!draggedEffectCard || !target || target === draggedEffectCard || target.parentElement !== draggedEffectCard.parentElement) return;
    event.preventDefault();
    target.classList.add('drag-over');
  });
  clipProps.addEventListener('dragleave', (event) => {
    const target = event.target.closest('[data-effect-card]');
    if (target && !target.contains(event.relatedTarget)) target.classList.remove('drag-over');
  });
  clipProps.addEventListener('drop', (event) => {
    const target = event.target.closest('[data-effect-card]');
    if (!draggedEffectCard || !target || target === draggedEffectCard || target.parentElement !== draggedEffectCard.parentElement) return;
    event.preventDefault();
    const stack = target.parentElement;
    const rect = target.getBoundingClientRect();
    if (event.clientY < rect.top + rect.height / 2) stack.insertBefore(draggedEffectCard, target);
    else stack.insertBefore(draggedEffectCard, target.nextSibling);
    const clip = project.clips.find(item => item.id === Array.from(selectedClipIds)[0]);
    if (clip) {
      saveUndoState();
      if (!clip.effectCardOrder || typeof clip.effectCardOrder !== 'object') clip.effectCardOrder = {};
      const stackKey = stack.id === 'audioPropsGroup' ? 'audio' : 'video';
      clip.effectCardOrder[stackKey] = Array.from(stack.querySelectorAll(':scope > [data-effect-card]')).map(card => card.dataset.effectCard);
    }
  });
  clipProps.addEventListener('dragend', () => {
    if (draggedEffectCard) draggedEffectCard.classList.remove('dragging');
    clipProps.querySelectorAll('.effect-card.drag-over').forEach(card => card.classList.remove('drag-over'));
    draggedEffectCard = null;
  });

  const updateSingleProp = (key, val, isNum = false) => {
    if (selectedClipIds.size === 0) return;
    saveUndoState();
    const parsed = isNum ? parseFloat(val) : val;
    selectedClipIds.forEach(id => {
      const c = project.clips.find(item => item.id === id);
      if (c) c[key] = parsed;
    });
    renderTimelineClips();
    renderCanvas();
  };

  const applyBulkCommonField = (control) => {
    if (selectedClipIds.size < 2 || !control) return;
    const field = control.dataset.bulkCommon;
    const selected = project.clips.filter(item => selectedClipIds.has(item.id));
    const targets = getBulkCommonTargets(selected, field);
    if (!targets.length) return;
    const isStatic = control.classList.contains('bulk-common-static');
    const limits = {
      posX: [-10000, 10000], posY: [-10000, 10000], scale: [1, 500], scaleX: [1, 200], scaleY: [1, 200],
      effectStrength: [1, 200], rotation: [-36000, 36000], opacity: [0, 100], volume: [0, 1000],
      fadeIn: [0, 999], fadeOut: [0, 999], start: [0, 999999], duration: [0.001, 999999]
    }[field];
    if (!limits) return;
    const parseBounded = raw => Math.max(limits[0], Math.min(limits[1], Number(raw)));
    if (isStatic) {
      const input = control.querySelector('.bulk-common-static-value');
      const value = parseBounded(input && input.value);
      if (!Number.isFinite(value)) return;
      saveUndoState();
      if (field === 'start') {
        targets.forEach(item => {
          const nextStart = findNearestNonOverlappingStart(item.trackId, value, item.duration, item.id, item.start);
          item.start = nextStart;
        });
        recalcProjectDuration(); updateTimelineScale(); renderTimelineClips();
      } else if (field === 'duration') {
        const excludedIds = Array.from(selectedClipIds);
        const accepted = [];
        let skipped = 0;
        targets.forEach(item => {
          let nextDuration = value;
          if (item.type === 'video' || item.type === 'audio') {
            const source = assets[item.assetId];
            if (source && Number.isFinite(source.duration) && source.duration > 0) {
              const sourceEnd = Number.isFinite(Number(item.sourceEnd)) ? Math.min(source.duration, Number(item.sourceEnd)) : source.duration;
              nextDuration = Math.min(nextDuration, Math.max(0.001, (sourceEnd - (item.sourceOffset || 0)) / getAveragePlaybackRate(item)));
            }
          }
          const externalCollision = hasOverlap(item.trackId, item.start, nextDuration, excludedIds);
          const selectedCollision = accepted.some(other => other.trackId === item.trackId &&
            Math.max(item.start, other.start) < Math.min(item.start + nextDuration, other.start + other.duration) - 0.001);
          if (externalCollision || selectedCollision) { skipped++; return; }
          accepted.push({ ...item, duration: nextDuration, original: item });
        });
        accepted.forEach(candidate => { candidate.original.duration = candidate.duration; });
        if (skipped) alert(`${accepted.length}件を変更しました。${skipped}件は素材の長さまたは同一トラック上の重なりを避けるため変更できませんでした。`);
        recalcProjectDuration(); updateTimelineScale(); renderTimelineClips();
      } else {
        targets.forEach(item => { item[field] = value; });
      }
    } else {
      const mode = control.querySelector('.bulk-common-mode')?.value || 'none';
      const startInput = control.querySelector('.bulk-common-start');
      const endInput = control.querySelector('.bulk-common-end');
      const start = parseBounded(startInput && startInput.value);
      const end = mode === 'none' ? start : parseBounded(endInput && endInput.value);
      const easing = Math.max(1, Math.min(8, Number(control.querySelector('.bulk-common-easing')?.value) || 3));
      if (!Number.isFinite(start) || !Number.isFinite(end)) return;
      saveUndoState();
      targets.forEach(item => {
        if (field === 'volume') {
          item.anim = item.anim || {};
          item.anim.volume = { mode, start, end: mode === 'none' ? start : end, easing };
          item.volume = start;
        } else {
          setBulkCommonAnimation(item, field, mode, start, end, easing);
        }
      });
      control.classList.toggle('is-animated', mode !== 'none');
    }
    renderCanvas();
    if (field === 'volume') {
      // 基本設定・音声エフェクト欄と同じ clip.volume を参照するため、再選択時に同期される。
      renderTimelineClips();
    }
  };

  document.querySelectorAll('#bulkCommonTransformGroup [data-bulk-common]').forEach(control => {
    // updateClipPropsUIは選択変更のたびに呼ばれるため、イベントは各カードへ一度だけ登録する。
    if (control.dataset.bulkCommonBound === 'true') return;
    control.dataset.bulkCommonBound = 'true';
    control.querySelectorAll('.bulk-common-mode, .bulk-common-start, .bulk-common-end, .bulk-common-static-value, .bulk-common-easing').forEach(input => {
      input.addEventListener('change', () => applyBulkCommonField(control));
      if (input.classList.contains('bulk-common-easing')) input.addEventListener('input', () => {
        const output = control.querySelector('.bulk-easing-wrap output');
        if (output) output.value = input.value;
      });
    });
    control.querySelector('.bulk-common-mode')?.addEventListener('change', event => {
      control.classList.toggle('is-animated', event.target.value !== 'none');
      const startInput = control.querySelector('.bulk-common-start');
      const endInput = control.querySelector('.bulk-common-end');
      if (event.target.value === 'none' && startInput && endInput) endInput.value = startInput.value;
    });
  });

  document.getElementById('propClipName').addEventListener('input', (e) => updateSingleProp('name', e.target.value));
  
  document.getElementById('propStartTime').addEventListener('change', (e) => {
    if (selectedClipIds.size > 1) {
      const control = document.querySelector('[data-bulk-common="start"] .bulk-common-static-value');
      if (control) { control.value = e.target.value; applyBulkCommonField(control.closest('[data-bulk-common]')); updateClipPropsUI(); }
      return;
    }
    if (selectedClipIds.size !== 1) return;
    const clipId = Array.from(selectedClipIds)[0];
    const clip = project.clips.find(c => c.id === clipId);
    if (!clip) return;
    const requestedStart = Math.max(0, parseFloat(e.target.value) || 0);
    const newStart = findNearestNonOverlappingStart(clip.trackId, requestedStart, clip.duration, clip.id, clip.start);
    saveUndoState();
    clip.start = newStart;
    e.target.value = Math.round(newStart * 100) / 100;
    recalcProjectDuration();
    updateTimelineScale();
    renderTimelineClips();
    renderCanvas();
  });

  document.getElementById('propDuration').addEventListener('change', (e) => {
    if (selectedClipIds.size > 1) {
      const control = document.querySelector('[data-bulk-common="duration"] .bulk-common-static-value');
      if (control) { control.value = e.target.value; applyBulkCommonField(control.closest('[data-bulk-common]')); updateClipPropsUI(); }
      return;
    }
    if (selectedClipIds.size !== 1) return;
    const clipId = Array.from(selectedClipIds)[0];
    const clip = project.clips.find(c => c.id === clipId);
    if (!clip) return;
    let newDur = Math.max(0.001, parseFloat(e.target.value) || 0.001);
    if (clip.type === 'video' || clip.type === 'audio') {
      const source = assets[clip.assetId];
      if (source && Number.isFinite(source.duration) && source.duration > 0) {
        const rate = getAveragePlaybackRate(clip);
        const sourceEnd = Number.isFinite(Number(clip.sourceEnd)) ? Math.min(source.duration, Number(clip.sourceEnd)) : source.duration;
        newDur = Math.min(newDur, Math.max(0.001, (sourceEnd - (clip.sourceOffset || 0)) / rate));
      }
    }
    if (hasOverlap(clip.trackId, clip.start, newDur, [clip.id])) {
      e.target.value = Math.round(clip.duration * 1000) / 1000;
      return;
    }
    saveUndoState();
    clip.duration = newDur;
    e.target.value = Math.round(newDur * 1000) / 1000;
    recalcProjectDuration();
    updateTimelineScale();
    renderTimelineClips();
    renderCanvas();
  });

  document.getElementById('propSourceOffset')?.addEventListener('change', (e) => {
    if (selectedClipIds.size !== 1) return;
    const clip = project.clips.find(c => c.id === Array.from(selectedClipIds)[0]);
    if (!clip || !['video', 'audio'].includes(clip.type)) return;
    const source = assets[clip.assetId];
    const sourceDuration = source && Number.isFinite(source.duration) ? source.duration : null;
    let offset = Math.max(0, Number(e.target.value) || 0);
    const rate = getAveragePlaybackRate(clip);
    if (sourceDuration !== null) offset = Math.min(offset, Math.max(0, sourceDuration - 0.001 * rate));
    let nextDuration = clip.duration;
    if (sourceDuration !== null) nextDuration = Math.min(nextDuration, Math.max(0.001, (sourceDuration - offset) / rate));
    if (hasOverlap(clip.trackId, clip.start, nextDuration, [clip.id])) {
      e.target.value = Math.round((Number(clip.sourceOffset) || 0) * 100) / 100;
      return;
    }
    saveUndoState();
    clip.sourceOffset = offset;
    clip.duration = nextDuration;
    e.target.value = Math.round(offset * 100) / 100;
    document.getElementById('propDuration').value = Math.round(nextDuration * 1000) / 1000;
    recalcProjectDuration(); updateTimelineScale(); renderTimelineClips(); updateClipPropsUI(); syncElements(); renderCanvas();
  });

  const bindMirroredFadeInputs = (ids, propKey) => {
    const inputs = ids.map(id => document.getElementById(id)).filter(Boolean);
    inputs.forEach(input => input.addEventListener('input', (e) => {
      const value = Math.max(0, parseFloat(e.target.value) || 0);
      inputs.forEach(other => { if (other !== e.target) other.value = e.target.value; });
      updateSingleProp(propKey, value, true);
    }));
  };
  bindMirroredFadeInputs(['propFadeIn', 'propFadeInEffect'], 'fadeIn');
  bindMirroredFadeInputs(['propFadeOut', 'propFadeOutEffect'], 'fadeOut');

  propTrackSelect.addEventListener('change', (e) => {
    if (selectedClipIds.size === 0) return;
    saveUndoState();
    let targetTrackId = e.target.value;
    if (targetTrackId === 'NEW_TRACK') {
      targetTrackId = addNewTrack();
    }
    const movingClips = project.clips.filter(c => selectedClipIds.has(c.id));
    const collision = movingClips.some(c => hasOverlap(targetTrackId, c.start, c.duration, Array.from(selectedClipIds)));
    if (collision) {
      propTrackSelect.value = movingClips[0]?.trackId || '';
      return;
    }
    movingClips.forEach(c => { c.trackId = targetTrackId; });
    renderTracksUI();
    renderTimelineClips();
    renderCanvas();
  });

  const updateMediaDimension = (key, value) => {
    if (selectedClipIds.size !== 1) return;
    const clip = project.clips.find(c => c.id === Array.from(selectedClipIds)[0]);
    if (!clip || !['video','image'].includes(clip.type)) return;
    const val = Math.max(1, Math.min(16384, Math.round(Number(value) || 1)));
    saveUndoState();
    const otherKey = key === 'mediaWidth' ? 'mediaHeight' : 'mediaWidth';
    const inputOther = document.getElementById(key === 'mediaWidth' ? 'propMediaHeight' : 'propMediaWidth');
    const locked = document.getElementById('propAspectLock').checked;
    const bounds = getClipBounds(clip);
    const ratio = (Number(clip.mediaWidth) > 0 && Number(clip.mediaHeight) > 0) ? Number(clip.mediaWidth) / Number(clip.mediaHeight) : (bounds && bounds.height ? bounds.width / bounds.height : 16/9);
    clip[key] = val;
    if (locked) { clip[otherKey] = Math.max(1, Math.round(key === 'mediaWidth' ? val / ratio : val * ratio)); if (inputOther) inputOther.value = clip[otherKey]; }
    renderCanvas();
  };
  document.getElementById('propMediaWidth')?.addEventListener('change', e => updateMediaDimension('mediaWidth', e.target.value));
  document.getElementById('propMediaHeight')?.addEventListener('change', e => updateMediaDimension('mediaHeight', e.target.value));
  document.getElementById('propAspectLock')?.addEventListener('change', e => updateSingleProp('aspectLock', e.target.checked));

  // Stage30: per-clip video effect stack (brightness / contrast / saturation).
  const addVideoEffectBtn = document.getElementById('addVideoEffectBtn');
  addVideoEffectBtn?.addEventListener('click', () => {
    const targets = project.clips.filter(item => selectedClipIds.has(item.id));
    if (!targets.length || !targets.every(item => ['video','image','text','shape'].includes(item.type))) return;
    const type = document.getElementById('videoEffectTypeSelect')?.value || 'brightness';
    if (type === 'edge-blur' && !targets.every(item => ['video','image'].includes(item.type))) {
      alert('境界ぼかしは現在、動画・画像素材に対応しています。');
      return;
    }
    saveUndoState();
    targets.forEach(clip => {
      if (!Array.isArray(clip.videoEffects)) clip.videoEffects = [];
      clip.videoEffects.push({ id: 've_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), type, enabled: true, value: type === 'outline' ? 4 : type === 'blur' ? 8 : type === 'edge-blur' ? 0 : type === 'mosaic' ? 16 : type === 'round-corners' ? 24 : 100, rotateX: 0, rotateY: 0, rotateZ: 0, width: 100, height: 100, alignX: 'center', alignY: 'middle', color: '#ffffff', collapsed: false });
    });
    updateClipPropsUI();
    renderCanvas();
  });

  clipProps.addEventListener('input', event => {
    const control = event.target.closest('[data-video-effect-action="color"]');
    if (!control) return;
    const targets = getSelectedEffectTargets(control, 'videoEffects');
    if (!targets.length) return;
    if (control.dataset.undoSaved !== 'true') { saveUndoState(); control.dataset.undoSaved = 'true'; }
    targets.forEach(({ effect }) => { effect.color = control.value; }); schedulePreviewRender();
  });
  clipProps.addEventListener('pointerdown', event => {
    const colorControl = event.target.closest('[data-video-effect-action="color"]'); if (colorControl) colorControl.dataset.undoSaved = 'false';
    const control = event.target.closest('[data-video-effect-action="value"]');
    if (control) { control.dataset.undoSaved = 'false'; }
  });
  const updateEffectAnimationControl = (control) => {
    if (!control) return;
    const stackKey = control.dataset.effectStack === 'audio' ? 'audioEffects' : 'videoEffects';
    const targets = getSelectedEffectTargets(control, stackKey);
    if (!targets.length) return;
    const prop = control.dataset.effectAnimProp; const action = control.dataset.effectAnimAction;
    if (!prop || !action) return;
    if (action !== 'start' && action !== 'end' && action !== 'easing' && action !== 'mode') return;
    if ((action === 'start' || action === 'end') && control.value === '') return;
    saveUndoState();
    targets.forEach(({ clip, effect }) => {
      effect.anim = effect.anim || {};
      const current = Number(effect[prop]) || 0;
      const anim = { ...(effect.anim[prop] || { mode: 'none', start: current, end: current, easing: 3 }) };
      if (action === 'mode') { anim.mode = control.value; if (control.value === 'none') anim.end = anim.start; }
      else if (action === 'start') { anim.start = Number(control.value); if (!anim.mode || anim.mode === 'none') anim.end = anim.start; }
      else if (action === 'end') anim.end = Number(control.value);
      else if (action === 'easing') anim.easing = Number(control.value) || 3;
      effect.anim[prop] = anim; effect[prop] = Number(anim.start);
      if (prop === 'width') delete effect.widthPx; if (prop === 'height') delete effect.heightPx;
      const asset = assets[clip.assetId]; if (asset) asset.previewEffectStructure = null;
    });
    const card = control.closest('.effect-card-content');
    if (card) {
      const mode = card.querySelector(`[data-effect-anim-action="mode"][data-effect-anim-prop="${prop}"]`)?.value || 'none';
      const end = card.querySelector(`[data-effect-anim-action="end"][data-effect-anim-prop="${prop}"]`);
      const endWrap = end?.closest('.effect-animation-end');
      const easing = card.querySelector(`[data-effect-anim-action="easing"][data-effect-anim-prop="${prop}"]`)?.closest('.effect-animation-easing');
      if (endWrap) endWrap.hidden = mode === 'none';
      if (easing) easing.hidden = !['easeIn','easeOut','easeInOut'].includes(mode);
      if (end && mode === 'none') end.value = targets[0].effect.anim[prop].start;
      const startValue = targets[0].effect.anim[prop].start;
      if (stackKey === 'audio') {
        const slider = card.querySelector(`[data-audio-effect-param="${prop}"]`);
        if (slider) slider.value = startValue;
      } else if (prop === 'value') {
        card.querySelectorAll('[data-video-effect-action="value"]').forEach(input => { input.value = startValue; });
      } else if (prop === 'width' || prop === 'height') {
        const slider = card.querySelector(`[data-video-effect-action="clip-${prop}"]`);
        if (slider) slider.value = startValue;
      }
    }
    schedulePreviewRender();
  };
  clipProps.addEventListener('change', event => { const control = event.target.closest('[data-effect-anim-action]'); if (control && control.dataset.effectAnimAction === 'mode') updateEffectAnimationControl(control); });
  clipProps.addEventListener('input', event => { const control = event.target.closest('[data-effect-anim-action]'); if (control && control.dataset.effectAnimAction !== 'mode') updateEffectAnimationControl(control); });

  clipProps.addEventListener('input', event => {
    const control = event.target.closest('[data-video-effect-action]');
    if (!control) return;
    const action = control.dataset.videoEffectAction;
    if (!['value', 'clip-width', 'clip-height', 'clip-width-px', 'clip-height-px', 'rotateX', 'rotateY', 'rotateZ'].includes(action) || control.value === '') return;
    const targets = getSelectedEffectTargets(control, 'videoEffects');
    if (!targets.length) return;
    if (control.dataset.undoSaved !== 'true') { saveUndoState(); control.dataset.undoSaved = 'true'; }
    targets.forEach(({ clip, effect }) => {
      const bounds = getClipBounds(clip);
      if (action === 'clip-width') { effect.width = Math.max(1, Math.min(100, Number(control.value) || 100)); delete effect.widthPx; effect.anim = effect.anim || {}; effect.anim.width = { mode: 'none', start: effect.width, end: effect.width, easing: 3 }; }
      else if (action === 'clip-height') { effect.height = Math.max(1, Math.min(100, Number(control.value) || 100)); delete effect.heightPx; effect.anim = effect.anim || {}; effect.anim.height = { mode: 'none', start: effect.height, end: effect.height, easing: 3 }; }
      else if (action === 'clip-width-px') { effect.widthPx = Math.max(1, Math.min(bounds?.width || 20000, Number(control.value) || 1)); effect.width = bounds ? effect.widthPx / Math.max(1, bounds.width) * 100 : effect.width; effect.anim = effect.anim || {}; effect.anim.width = { mode: 'none', start: effect.width, end: effect.width, easing: 3 }; }
      else if (action === 'clip-height-px') { effect.heightPx = Math.max(1, Math.min(bounds?.height || 20000, Number(control.value) || 1)); effect.height = bounds ? effect.heightPx / Math.max(1, bounds.height) * 100 : effect.height; effect.anim = effect.anim || {}; effect.anim.height = { mode: 'none', start: effect.height, end: effect.height, easing: 3 }; }
      else if (['rotateX','rotateY','rotateZ'].includes(action)) { effect[action] = Math.max(-36000, Math.min(36000, Number(control.value) || 0)); effect.anim = effect.anim || {}; effect.anim[action] = { mode: 'none', start: effect[action], end: effect[action], easing: 3 }; }
      else { effect.value = effect.type === 'outline' ? Math.max(1, Math.min(20, Number(control.value) || 4)) : effect.type === 'round-corners' ? Math.max(0, Math.min(500, Number(control.value) || 0)) : (effect.type === 'edge-blur' ? Math.max(0, Math.min(200, Number(control.value) || 0)) : ['blur', 'mosaic'].includes(effect.type) ? Math.max(1, Math.min(100, Number(control.value) || 1)) : Math.max(0, Math.min(200, Number(control.value) || 0))); effect.anim = effect.anim || {}; effect.anim.value = { mode: 'none', start: effect.value, end: effect.value, easing: 3 }; }
    });
    const firstEffect = targets[0].effect;
    const output = control.parentElement.querySelector('output');
    if (output) output.value = ['rotateX','rotateY','rotateZ'].includes(action) ? Math.round(firstEffect[action]) + '°' : action.startsWith('clip-width') ? Math.round(firstEffect.width) + '%' : action.startsWith('clip-height') ? Math.round(firstEffect.height) + '%' : ['outline','blur','edge-blur','mosaic','round-corners'].includes(firstEffect.type) ? firstEffect.value + 'px' : firstEffect.value + '%';
    if (action === 'value' || ['rotateX','rotateY','rotateZ'].includes(action)) control.parentElement.querySelectorAll(`[data-video-effect-action="${action}"]`).forEach(input => { if (input !== control) input.value = control.value; });
    else if (action.startsWith('clip-width')) { const range = control.parentElement.querySelector('[data-video-effect-action="clip-width"]'); if (range) range.value = firstEffect.width; }
    else if (action.startsWith('clip-height')) { const range = control.parentElement.querySelector('[data-video-effect-action="clip-height"]'); if (range) range.value = firstEffect.height; }
    schedulePreviewRender();
  });

  clipProps.addEventListener('change', event => {
    const control = event.target.closest('[data-video-effect-action]');
    if (!control) return;
    const action = control.dataset.videoEffectAction;
    const targets = getSelectedEffectTargets(control, 'videoEffects');
    if (!targets.length) return;
    if (action === 'enabled') { saveUndoState(); targets.forEach(({ effect }) => { effect.enabled = control.checked; }); renderCanvas(); }
    else if (action === 'clip-align-x' || action === 'clip-align-y') { saveUndoState(); targets.forEach(({ effect }) => { if (action === 'clip-align-x') effect.alignX = control.value; else effect.alignY = control.value; }); renderCanvas(); }
  });

  clipProps.addEventListener('keydown', event => {
    const control = event.target;
    if (event.key !== 'Enter' || !(control instanceof HTMLInputElement) || control.type !== 'number') return;
    event.preventDefault();
    control.blur(); // focusoutで範囲補正・確定処理を一度だけ実行
  });

  clipProps.addEventListener('focusout', event => {
    const control = event.target;
    if (!(control instanceof HTMLInputElement) || control.type !== 'number') return;
    const min = control.min === '' ? -Infinity : Number(control.min);
    const max = control.max === '' ? Infinity : Number(control.max);
    const raw = Number(control.value);
    if (!Number.isFinite(raw)) return;
    const bounded = Math.max(min, Math.min(max, raw));
    if (bounded !== raw) {
      control.value = String(bounded);
      control.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  clipProps.addEventListener('click', event => {
    const button = event.target.closest('[data-video-effect-action]');
    // The delegated handler is for effect-card buttons only. Inputs also carry
    // data-video-effect-action, so treating an input click as an action caused
    // the whole card to rerender and immediately stole focus from number fields.
    if (!button || button.tagName !== 'BUTTON' || selectedClipIds.size !== 1) return;
    const action = button.dataset.videoEffectAction;
    if (action === 'value' || action === 'enabled' || action.startsWith('clip-')) return;
    const clip = project.clips.find(item => item.id === Array.from(selectedClipIds)[0]);
    if (!clip || !Array.isArray(clip.videoEffects)) return;
    const index = clip.videoEffects.findIndex(item => item.id === button.dataset.effectId);
    if (index < 0) return;
    saveUndoState();
    const effect = clip.videoEffects[index];
    if (action === 'collapse') effect.collapsed = !effect.collapsed;
    else if (action === 'reset') {
      effect.enabled = true; effect.value = effect.type === 'outline' ? 4 : effect.type === 'blur' ? 8 : effect.type === 'edge-blur' ? 0 : effect.type === 'mosaic' ? 16 : effect.type === 'round-corners' ? 24 : 100; effect.anim = {}; 
      effect.color = '#ffffff'; effect.width = 100; effect.height = 100; effect.rotateX = 0; effect.rotateY = 0; effect.rotateZ = 0; effect.alignX = 'center'; effect.alignY = 'middle';
    }
    else if (action === 'move-up' && index > 0) { clip.videoEffects.splice(index, 1); clip.videoEffects.splice(index - 1, 0, effect); }
    else if (action === 'move-down' && index < clip.videoEffects.length - 1) { clip.videoEffects.splice(index, 1); clip.videoEffects.splice(index + 1, 0, effect); }
    else if (action === 'duplicate') {
      const copy = { ...effect, id: 've_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), collapsed: false };
      clip.videoEffects.splice(index + 1, 0, copy);
    } else if (action === 'remove') clip.videoEffects.splice(index, 1);
    renderVideoEffectCards(clip);
    renderCanvas();
  });

  const addAudioEffectBtn = document.getElementById('addAudioEffectBtn');
  addAudioEffectBtn?.addEventListener('click', () => {
    const targets = project.clips.filter(item => selectedClipIds.has(item.id));
    if (!targets.length || !targets.every(item => ['video','audio'].includes(item.type))) return;
    const type = document.getElementById('audioEffectTypeSelect')?.value || 'equalizer';
    saveUndoState();
    targets.forEach(clip => {
      if (!Array.isArray(clip.audioEffects)) clip.audioEffects = [];
      clip.audioEffects.push({ id: 'ae_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), type, enabled: true, collapsed: false, ...getAudioEffectDefaults(type) });
      const asset = assets[clip.assetId]; if (asset) asset.previewEffectStructure = null;
    });
    updateClipPropsUI();
    syncElements();
  });

  clipProps.addEventListener('pointerdown', event => {
    const control = event.target.closest('[data-audio-effect-param]');
    if (control) control.dataset.undoSaved = 'false';
  });

  clipProps.addEventListener('input', event => {
    const control = event.target.closest('[data-audio-effect-param]');
    if (!control) return;
    const targets = getSelectedEffectTargets(control, 'audioEffects');
    if (!targets.length) return;
    const key = control.dataset.audioEffectParam;
    if (key === 'pitchMode') return;
    if (control.dataset.undoSaved !== 'true') { saveUndoState(); control.dataset.undoSaved = 'true'; }
    const limits = { eq31: [-12, 12], eq62: [-12, 12], eq125: [-12, 12], eq250: [-12, 12], eq500: [-12, 12], eq1k: [-12, 12], eq2k: [-12, 12], eq4k: [-12, 12], eq8k: [-12, 12], eq16k: [-12, 12], low: [-12, 12], mid: [-12, 12], high: [-12, 12], pan: [-100, 100], amount: [0, 100], room: [0.3, 3], semitones: [-24, 24] };
    const [min, max] = limits[key] || [0, 100];
    targets.forEach(({ clip, effect }) => {
      if (key.startsWith('eq') && !EQ_BANDS.some(band => effect[band.key] !== undefined)) {
        effect.anim = effect.anim || {};
        EQ_BANDS.forEach(band => { effect[band.key] = getEqBandValue(effect, band.key); const legacyKey = band.key === 'eq250' ? 'low' : band.key === 'eq1k' ? 'mid' : band.key === 'eq4k' ? 'high' : null; if (legacyKey && effect.anim[legacyKey]) effect.anim[band.key] = { ...effect.anim[legacyKey] }; });
      }
      effect[key] = Math.max(min, Math.min(max, Number(control.value)));
      if (key !== 'room') { effect.anim = effect.anim || {}; effect.anim[key] = { mode: 'none', start: effect[key], end: effect[key], easing: 3 }; }
      if (key === 'semitones' && effect.type === 'pitch' && effect.mode === 'linked') recalculateClipDurationForRateAndPitch(clip);
      else if (effect.anim?.room) delete effect.anim.room;
      const asset = assets[clip.assetId]; if (asset) asset.previewEffectStructure = null;
    });
    const value = targets[0].effect[key];
    const output = control.parentElement.querySelector('output');
    if (output) output.value = key === 'pan' ? (value === 0 ? '中央' : value < 0 ? `左 ${Math.abs(value)}%` : `右 ${value}%`) : key === 'room' ? `${value.toFixed(1)} 秒` : key === 'amount' ? `${value}%` : key === 'semitones' ? `${value > 0 ? '+' : ''}${value} 半音` : `${value} dB`;
    const pitchPreserveEdit = key === 'semitones' && targets.some(({ effect }) => effect.type === 'pitch' && effect.mode !== 'linked');
    if (key === 'semitones' && targets.some(({ effect }) => effect.type === 'pitch' && effect.mode === 'linked')) {
      recalcProjectDuration(); updateTimelineScale(); renderTimelineClips();
    }
    if (!pitchPreserveEdit) syncElements();
  });

  clipProps.addEventListener('change', event => {
    const semitoneControl = event.target.closest('[data-audio-effect-param="semitones"]');
    if (semitoneControl) { syncElements(); return; }
    const modeControl = event.target.closest('[data-audio-effect-param="pitchMode"]');
    if (modeControl) {
      const targets = getSelectedEffectTargets(modeControl, 'audioEffects');
      if (!targets.length) return;
      saveUndoState();
      targets.forEach(({ clip, effect }) => { effect.mode = modeControl.value === 'linked' ? 'linked' : 'preserve'; if (effect.mode === 'linked') recalculateClipDurationForRateAndPitch(clip); const asset = assets[clip.assetId]; if (asset) asset.previewEffectStructure = null; });
      recalcProjectDuration(); updateTimelineScale(); renderTimelineClips(); updateClipPropsUI();
      syncElements();
      return;
    }
    const control = event.target.closest('[data-audio-effect-action="enabled"]');
    if (!control) return;
    const targets = getSelectedEffectTargets(control, 'audioEffects');
    if (!targets.length) return;
    saveUndoState(); targets.forEach(({ clip, effect }) => { effect.enabled = control.checked; const asset = assets[clip.assetId]; if (asset) asset.previewEffectStructure = null; });
    syncElements();
  });

  clipProps.addEventListener('click', event => {
    const button = event.target.closest('[data-audio-effect-action]');
    if (!button || selectedClipIds.size !== 1) return;
    const action = button.dataset.audioEffectAction; if (action === 'enabled') return;
    const clip = project.clips.find(item => item.id === Array.from(selectedClipIds)[0]);
    if (!clip || !Array.isArray(clip.audioEffects)) return;
    const index = clip.audioEffects.findIndex(item => item.id === button.dataset.effectId); if (index < 0) return;
    saveUndoState(); const effect = clip.audioEffects[index];
    if (action === 'collapse') effect.collapsed = !effect.collapsed;
    else if (action === 'reset') Object.assign(effect, { enabled: true, anim: {}, ...getAudioEffectDefaults(effect.type) });
    else if (action === 'up' && index > 0) { clip.audioEffects.splice(index, 1); clip.audioEffects.splice(index - 1, 0, effect); }
    else if (action === 'down' && index < clip.audioEffects.length - 1) { clip.audioEffects.splice(index, 1); clip.audioEffects.splice(index + 1, 0, effect); }
    else if (action === 'duplicate') { const copy = { ...effect, anim: JSON.parse(JSON.stringify(effect.anim || {})), id: 'ae_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), collapsed: false }; clip.audioEffects.splice(index + 1, 0, copy); }
    else if (action === 'remove') clip.audioEffects.splice(index, 1);
    renderAudioEffectCards(clip);
    const asset = assets[clip.assetId]; if (asset) asset.previewEffectStructure = null;
    syncElements();
  });

  document.getElementById('propChromaEnable').addEventListener('change', (e) => updateSingleProp('chromaEnable', e.target.checked));
  document.getElementById('propChromaColor').addEventListener('input', (e) => updateSingleProp('chromaColor', e.target.value));
  document.getElementById('propChromaThreshold').addEventListener('input', (e) => updateSingleProp('chromaThreshold', parseInt(e.target.value) || 40));

  document.getElementById('propTextContent').addEventListener('input', (e) => updateSingleProp('text', e.target.value));
  document.getElementById('propTextVertical').addEventListener('change', (e) => updateSingleProp('isVertical', e.target.checked));
  document.getElementById('propTextHAlign').addEventListener('change', (e) => updateSingleProp('horizontalAlign', e.target.value));
  document.getElementById('propTextVAlign').addEventListener('change', (e) => updateSingleProp('verticalAlign', e.target.value));
  document.getElementById('propFontFamily').addEventListener('change', (e) => {
    updateSingleProp('fontFamily', e.target.value);
    const bundledFamily = getBundledFontFamily(e.target.value);
    const selectedClip = project.clips.find(clip => selectedClipIds.has(clip.id));
    if (bundledFamily) ensureBundledFontFamilyReady(bundledFamily, selectedClip?.fontWeight).then(() => renderCanvas());
  });
  document.getElementById('propFontWeight').addEventListener('change', (e) => {
    updateSingleProp('fontWeight', e.target.value);
    const selectedClip = project.clips.find(clip => selectedClipIds.has(clip.id));
    const bundledFamily = getBundledFontFamily(selectedClip?.fontFamily);
    if (bundledFamily) ensureBundledFontFamilyReady(bundledFamily, e.target.value).then(() => renderCanvas());
  });
  document.getElementById('propFontThickness').addEventListener('change', (e) => updateSingleProp('fontThickness', Math.max(0, Math.min(30, parseFloat(e.target.value) || 0)), true));
  document.getElementById('propFontStyleItalic').addEventListener('change', (e) => updateSingleProp('fontStyle', e.target.checked ? 'italic' : 'normal'));

  document.getElementById('propTextColor').addEventListener('input', (e) => updateSingleProp('color', e.target.value));
  document.getElementById('propStrokeColor').addEventListener('input', (e) => updateSingleProp('strokeColor', e.target.value));
  document.getElementById('propStrokeSize').addEventListener('input', (e) => updateSingleProp('strokeSize', parseInt(e.target.value) || 0));
  document.getElementById('propBgEnable').addEventListener('change', (e) => updateSingleProp('bgEnable', e.target.checked));
  document.getElementById('propBgColor').addEventListener('input', (e) => updateSingleProp('bgColor', e.target.value));

  document.getElementById('propEffectType').addEventListener('change', (e) => updateSingleProp('effectType', e.target.value));
  document.getElementById('propEffectShape').addEventListener('change', (e) => updateSingleProp('effectShape', e.target.value));

  document.getElementById('propTextPattern').addEventListener('change', e => updateSingleProp('textPattern', e.target.value));
  document.getElementById('propTextPatternBg').addEventListener('input', e => updateSingleProp('textPatternBg', e.target.value));
  document.getElementById('propTextPatternSize').addEventListener('change', e => updateSingleProp('textPatternSize', Math.max(8, Math.min(512, Number(e.target.value) || 64)), true));
  document.getElementById('propShapePattern').addEventListener('change', e => updateSingleProp('fillPattern', e.target.value));
  document.getElementById('propShapePatternBg').addEventListener('input', e => updateSingleProp('fillPatternBg', e.target.value));
  document.getElementById('propShapePatternSize').addEventListener('change', e => updateSingleProp('fillPatternSize', Math.max(8, Math.min(512, Number(e.target.value) || 64)), true));
  document.getElementById('propShapeTriangleAngle').addEventListener('change', e => updateSingleProp('triangleAngle', Math.max(10, Math.min(150, Number(e.target.value) || 60))));
  document.getElementById('propShapePolygonSides').addEventListener('change', e => updateSingleProp('polygonSides', Math.max(3, Math.min(16, Math.round(Number(e.target.value) || 6)))));
  document.getElementById('propShapeType').addEventListener('change', (e) => updateSingleProp('shapeType', e.target.value));
  document.getElementById('propShapeFillEnable').addEventListener('change', (e) => updateSingleProp('fillEnable', e.target.checked));
  document.getElementById('propShapeFillColor').addEventListener('input', (e) => updateSingleProp('fillColor', e.target.value));
  document.getElementById('propShapeStrokeColor').addEventListener('input', (e) => updateSingleProp('strokeColor', e.target.value));
  document.getElementById('propShapeStrokeSize').addEventListener('input', (e) => updateSingleProp('strokeSize', parseInt(e.target.value) || 0));
  document.getElementById('propShapeStrokeTransparent').addEventListener('change', (e) => updateSingleProp('strokeTransparent', e.target.checked));

  document.getElementById('deleteClipBtn').addEventListener('click', deleteSelectedClips);
  document.getElementById('deleteClipToolbarBtn').addEventListener('click', deleteSelectedClips);
  document.getElementById('splitClipBtn').addEventListener('click', splitSelectedClip);
}

function splitSelectedClip() {
  if (selectedClipIds.size === 0) return;
  saveUndoState();

  const toSplit = Array.from(selectedClipIds);
  let createdAny = false;

  toSplit.forEach(id => {
    const clip = project.clips.find(c => c.id === id);
    if (!clip || !(currentTime > clip.start && currentTime < clip.start + clip.duration)) return;

    const originalStart = clip.start;
    const originalEnd = clip.start + clip.duration;
    const originalDuration = clip.duration;
    const cutTime = currentTime;
    const firstDuration = cutTime - originalStart;
    const secondDuration = originalEnd - cutTime;
    const isMedia = clip.type === 'video' || clip.type === 'audio';
    const asset = isMedia ? assets[clip.assetId] : null;
    const originalOffset = Math.max(0, Number(clip.sourceOffset) || 0);
    const originalSourceEnd = Number.isFinite(Number(clip.sourceEnd))
      ? Number(clip.sourceEnd)
      : (Number.isFinite(asset?.duration) ? asset.duration : null);

    // 分割位置の素材時刻は平均速度ではなく、実際の速度カーブを積分して求める。
    const cutSourceTime = isMedia && asset
      ? getClipSourceTime(clip, cutTime, asset.duration)
      : null;
    const rateAtStart = getClipPlaybackRate(clip, originalStart) * 100;
    const rateAtCut = getClipPlaybackRate(clip, cutTime) * 100;
    const rateAtEnd = getClipPlaybackRate(clip, originalEnd) * 100;
    const originalAnim = clip.anim?.playbackRate;
    const hadRateAnimation = !!(originalAnim && (originalAnim.mode || 'none') !== 'none');

    const newClip = JSON.parse(JSON.stringify(clip));
    newClip.id = 'clip_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
    newClip.start = cutTime;
    newClip.duration = secondDuration;

    // 速度カーブを分割地点で区切る。既存形式で完全な曲線分割は表現できないため、
    // 各区間の端点速度を引き継いだ直線カーブとして独立編集可能にする。
    if (hadRateAnimation) {
      clip.anim = clip.anim || {};
      clip.anim.playbackRate = { mode: 'linear', start: rateAtStart, end: rateAtCut, easing: originalAnim.easing || 3 };
      newClip.anim = newClip.anim || {};
      newClip.anim.playbackRate = { mode: 'linear', start: rateAtCut, end: rateAtEnd, easing: originalAnim.easing || 3 };
      clip.playbackRate = rateAtStart;
      newClip.playbackRate = rateAtCut;
    }

    clip.duration = firstDuration;
    if (isMedia && asset && Number.isFinite(cutSourceTime)) {
      if (rateAtStart < 0) {
        // 逆再生は既存の下限基準を維持し、分割後の素材範囲を分離する。
        const lowerBound = originalOffset;
        const splitBound = Math.max(lowerBound, Math.min(originalSourceEnd ?? asset.duration, cutSourceTime));
        clip.sourceOffset = splitBound;
        newClip.sourceOffset = lowerBound;
        clip.sourceEnd = originalSourceEnd ?? asset.duration;
        newClip.sourceEnd = splitBound;
      } else {
        clip.sourceOffset = originalOffset;
        clip.sourceEnd = cutSourceTime;
        newClip.sourceOffset = cutSourceTime;
        newClip.sourceEnd = originalSourceEnd ?? asset.duration;
      }
    }

    project.clips.push(newClip);
    createdAny = true;
  });

  if (createdAny) {
    recalcProjectDuration();
    updateTimelineScale();
    renderTimelineClips();
    renderCanvas();
  }
}

function deleteSelectedClips() {
  if (selectedClipIds.size === 0) return;
  saveUndoState();
  project.clips = project.clips.filter(c => !selectedClipIds.has(c.id));
  selectedClipIds.clear();
  recalcProjectDuration();
  updateTimelineScale();
  updateClipPropsUI();
  renderTimelineClips();
  renderCanvas();
}

function arrangeSelectedClipsHorizontally() {
  if (selectedClipIds.size < 2) return;
  const selected = project.clips.filter(c => selectedClipIds.has(c.id));
  if (selected.length < 2) return;

  // 複数トラックに分かれて選択されていても、最上段の選択トラック1本へ集約する。
  // 開始時刻順に左から右へ並べ、未選択アイテムとの重なりだけは避ける。
  const trackOrder = new Map(project.tracks.map((track, index) => [track.id, index]));
  const targetTrackId = selected
    .slice()
    .sort((a, b) => (trackOrder.get(a.trackId) ?? 9999) - (trackOrder.get(b.trackId) ?? 9999))[0].trackId;
  const selectedIds = new Set(selected.map(c => c.id));
  selected.sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)));

  let cursor = Math.max(0, Math.min(...selected.map(c => c.start)));
  const proposed = [];
  for (const clip of selected) {
    let candidate = cursor;
    let guard = 0;
    while (guard++ < 10000) {
      const end = candidate + clip.duration;
      const collision = project.clips
        .filter(other => !selectedIds.has(other.id) && other.trackId === targetTrackId)
        .filter(other => Math.max(candidate, other.start) < Math.min(end, other.start + other.duration) - 0.001)
        .sort((a, b) => a.start - b.start)[0];
      if (!collision) break;
      candidate = collision.start + collision.duration;
    }
    if (guard >= 10000) return;
    proposed.push({ clip, start: candidate });
    cursor = candidate + clip.duration;
  }

  const changed = proposed.some(item => item.clip.trackId !== targetTrackId || Math.abs(item.clip.start - item.start) >= 0.001);
  if (!changed) return;
  saveUndoState();
  proposed.forEach(item => {
    item.clip.trackId = targetTrackId;
    item.clip.start = item.start;
  });
  recalcProjectDuration();
  updateTimelineScale();
  renderTimelineClips();
  updateClipPropsUI();
  renderCanvas();
}


function arrangeSelectedClipsVertically() {
  if (selectedClipIds.size < 2) return;
  const selected = project.clips.filter(clip => selectedClipIds.has(clip.id));
  if (selected.length < 2) return;

  // 選択時のトラック順、同じトラック内では開始時刻順を保ちながら、
  // 全アイテムの開始位置を揃えて別々のトラックへ1つずつ配置する。
  const trackOrder = new Map(project.tracks.map((track, index) => [track.id, index]));
  selected.sort((a, b) => (trackOrder.get(a.trackId) ?? 9999) - (trackOrder.get(b.trackId) ?? 9999) || a.start - b.start || String(a.id).localeCompare(String(b.id)));
  const selectedIds = new Set(selected.map(clip => clip.id));
  const commonStart = Math.max(0, Math.min(...selected.map(clip => Number(clip.start) || 0)));
  const assignments = [];
  const usedTrackIds = new Set();

  for (const clip of selected) {
    let targetTrack = project.tracks.find(track =>
      !usedTrackIds.has(track.id) &&
      !project.clips.some(other => !selectedIds.has(other.id) && other.trackId === track.id &&
        Math.max(commonStart, other.start) < Math.min(commonStart + clip.duration, other.start + other.duration) - 0.001)
    );

    if (!targetTrack) {
      const newTrack = {
        id: 'track_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        name: `トラック ${project.tracks.length + 1}`
      };
      project.tracks.push(newTrack);
      targetTrack = newTrack;
    }
    usedTrackIds.add(targetTrack.id);
    assignments.push({ clip, trackId: targetTrack.id });
  }

  const changed = assignments.some(item => item.clip.trackId !== item.trackId || Math.abs(item.clip.start - commonStart) >= 0.001);
  if (!changed) return;
  saveUndoState();
  assignments.forEach(item => {
    item.clip.trackId = item.trackId;
    item.clip.start = commonStart;
  });
  updateTrackSelectOptions();
  recalcProjectDuration();
  updateTimelineScale();
  renderTracksUI();
  renderTimelineClips();
  updateClipPropsUI();
  renderCanvas();
}

function matchesConfiguredShortcut(event, shortcut) {
  if (!shortcut || !(event.ctrlKey || event.metaKey) || event.altKey) return false;
  const wantsShift = shortcut.startsWith('shift+');
  const key = wantsShift ? shortcut.slice(6) : shortcut;
  return event.key.toLowerCase() === key && event.shiftKey === wantsShift;
}

function setupShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;

    if (matchesConfiguredShortcut(e, appShortcuts.selectAll)) {
      e.preventDefault();
      selectedClipIds = new Set(project.clips.map(clip => clip.id));
      updateClipPropsUI(); renderTimelineClips(); renderCanvas();
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      isPlaying ? pause() : play();
    } else if (matchesConfiguredShortcut(e, appShortcuts.undo)) {
      e.preventDefault();
      undo();
    } else if (matchesConfiguredShortcut(e, appShortcuts.redo)) {
      e.preventDefault();
      redo();
    } else if (matchesConfiguredShortcut(e, appShortcuts.split)) {
      e.preventDefault();
      splitSelectedClip();
    } else if (matchesConfiguredShortcut(e, appShortcuts.arrangeHorizontal)) {
      e.preventDefault();
      arrangeSelectedClipsHorizontally();
    } else if (matchesConfiguredShortcut(e, appShortcuts.arrangeVertical)) {
      e.preventDefault();
      arrangeSelectedClipsVertically();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelectedClips();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (selectedClipIds.size > 0) {
        copiedClips = Array.from(selectedClipIds).map(id => {
          const c = project.clips.find(item => item.id === id);
          return c ? JSON.parse(JSON.stringify(c)) : null;
        }).filter(Boolean);
      }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      if (copiedClips.length > 0) {
        saveUndoState();
        const newSelectedIds = new Set();
        const reservedPlacements = [];
        const minStart = Math.min(...copiedClips.map(c => Number(c.start) || 0));
        const timeOffset = currentTime - minStart;
        const orderedCopies = copiedClips.slice().sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0) || (Number(a.duration) || 0) - (Number(b.duration) || 0));

        // 再生ヘッド位置をグループの先頭にし、各クリップの相対時間差を保つ。
        // それぞれの時間範囲で空いているトラックを割り当て、必要なら新規作成する。
        orderedCopies.forEach((c, index) => {
          const newClip = JSON.parse(JSON.stringify(c));
          newClip.id = 'clip_' + Date.now() + '_' + index + '_' + Math.random().toString(36).substr(2, 4);
          newClip.start = Math.max(0, (Number(c.start) || 0) + timeOffset);
          const duration = Math.max(0.001, Number(newClip.duration) || 0.001);
          newClip.trackId = findFreeTrackAtTime(newClip.start, duration, reservedPlacements);
          project.clips.push(newClip);
          reservedPlacements.push({ trackId: newClip.trackId, start: newClip.start, duration });
          newSelectedIds.add(newClip.id);
        });

        selectedClipIds = newSelectedIds;
        recalcProjectDuration();
        updateTimelineScale();
        updateTrackSelectOptions();
        renderTracksUI();
        updateClipPropsUI();
        renderTimelineClips();
        renderCanvas();
      }
    }
  });
}

window.addEventListener("DOMContentLoaded", init);
