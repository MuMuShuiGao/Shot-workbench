const get = id => document.getElementById(id);
const preview = get('preview');
const original = get('original');
const timeline = get('timeline');
const status = get('status');
const logs = get('logs');
const form = get('revision');
const runRecord = get('run-record');
const viewRun = location.hash === '#run-record';
const query = new URLSearchParams(location.search);
const projectId = query.get('project');
const clipId = query.get('clip');
const projectApi = '/api/projects/' + encodeURIComponent(projectId);
const clipApi = projectApi + '/clips/' + encodeURIComponent(clipId);
const media = id => clipApi.replace('/api/', '/media/') + '/' + id;
const fps = 30;
const active = new Set(['queued', 'editing', 'rendering']);
const statuses = {
  queued: '正在准备镜头副本。',
  editing: 'Codex 正在修改镜头。',
  rendering: '正在生成新版预览。',
  done: '视频已生成，可以播放或采用到整片。',
  failed: '本次修改未完成。可查看日志后重试。',
};

let updating = false;
let canRevise = false;
let animationRequest;
let selectedFrame = 0;
let clipState;
let selectedVersion;
let lastJob;
let pickerKey;
let comparing = false;
let running = false;
const getFrame = () => selectedFrame;

function showPosition(frame) {
  selectedFrame = frame;
  timeline.value = frame;
  const ms = Math.round(frame * 1000 / fps);
  const seconds = Math.floor(ms / 1000);
  const time = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' +
    String(seconds % 60).padStart(2, '0') + '.' + String(ms % 1000).padStart(3, '0');
  get('position').value = time + ' / 帧 ' + String(frame).padStart(3, '0');
  get('target').textContent = '第 ' + frame + ' 帧';
}

function seekVideo(video, frame) {
  if (Number.isFinite(video.duration)) {
    video.currentTime = Math.min((frame + 0.1) / fps, Math.max(0, video.duration - 0.001));
  }
}

function seek(frame) {
  const target = Math.max(0, Math.min(Number(timeline.max), frame));
  for (const video of [preview, original]) seekVideo(video, target);
  showPosition(target);
}

function syncPlayback() {
  if (preview.paused) return;
  showPosition(Math.floor(preview.currentTime * fps + 0.001));
  if (comparing && !original.seeking && Math.abs(preview.currentTime - original.currentTime) > 0.12 &&
    preview.currentTime < original.duration) original.currentTime = preview.currentTime;
  animationRequest = requestAnimationFrame(syncPlayback);
}

preview.addEventListener('loadedmetadata', () => {
  timeline.max = Math.max(0, Math.round(preview.duration * fps) - 1);
  seek(getFrame());
});
original.addEventListener('loadedmetadata', () => { if (preview.paused) seekVideo(original, getFrame()); });
preview.addEventListener('play', () => {
  get('play').textContent = '暂停';
  if (comparing) original.play().catch(() => {});
  syncPlayback();
});
preview.addEventListener('pause', () => {
  get('play').textContent = '播放';
  original.pause();
  cancelAnimationFrame(animationRequest);
});
get('play').addEventListener('click', () => {
  if (!preview.paused) preview.pause();
  else preview.play().catch(() => { status.textContent = '无法播放这个版本。'; });
});
timeline.addEventListener('input', () => seek(Number(timeline.value)));
for (const [id, step] of [['previous', -1], ['next', 1]]) {
  get(id).addEventListener('click', () => { preview.pause(); seek(getFrame() + step); });
}

async function getJson(path, options) {
  const res = await fetch(path, options);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function setControls(blocked, generating = false) {
  running = blocked;
  const submit = get('submit');
  const first = get('first-version');
  submit.disabled = blocked || !canRevise;
  first.disabled = blocked || !canRevise || !clipState?.purpose;
  submit.textContent = generating ? '生成中…' : '生成候选版';
  first.textContent = generating ? '生成中…' : '生成这一镜的首版';
  get('note').readOnly = blocked;
}

function loadVideo(element, src) {
  if (src && element.getAttribute('src') !== src) element.src = src;
  else if (!src && element.hasAttribute('src')) {
    element.removeAttribute('src');
    element.load();
  }
}

const versionName = version => '第 ' + version.number + ' 版';

function showVersions() {
  const { versions, adopted } = clipState;
  const candidate = versions.find(version => version.id === selectedVersion);
  const alternatives = versions.filter(version => version.id !== selectedVersion);
  const baseline = alternatives.find(version => version.id === adopted) ||
    alternatives.findLast(version => version.number < candidate?.number) || alternatives[0];
  const compareButton = get('toggle-compare');
  if (!baseline) comparing = false;
  compareButton.hidden = !baseline;
  compareButton.textContent = !baseline || comparing ? '退出对比' :
    '对比' + versionName(baseline) + '与' + versionName(candidate);
  compareButton.setAttribute('aria-pressed', String(comparing));
  get('reference-viewer').hidden = !comparing;
  get('viewers').classList.toggle('is-comparing', comparing);
  loadVideo(original, comparing ? media(baseline.id) : null);
  if (comparing) get('reference-label').textContent = versionName(baseline) + (baseline.id === adopted ? ' · 已采用' : '');
  loadVideo(preview, candidate ? media(candidate.id) : null);
  get('version').textContent = candidate ? versionName(candidate) + (candidate.id === adopted ? ' · 已采用' : '') : '';
  get('adopt').disabled = !candidate || candidate.id === adopted;
  get('adopt').textContent = candidate && candidate.id === adopted ? '已采用到整片' : '采用到整片';
}

function showClip({ clip, job, sourceReady, projectTitle, aspect, clipNumber, clipCount }) {
  clipState = clip;
  canRevise = sourceReady;
  const hasVideo = clip.versions.length > 0;
  const inProgress = active.has(job?.status);
  get('clip-name').textContent = clip.title;
  if (aspect) document.body.style.setProperty('--project-aspect', aspect.replace(':', ' / '));
  get('clip-description').textContent = [
    projectTitle, clipNumber && '第 ' + String(clipNumber).padStart(2, '0') + ' 镜 / 共 ' + clipCount + ' 镜',
    aspect,
    !hasVideo && Number((clip.frames / fps).toFixed(2)) + ' 秒',
    inProgress ? '生成中' : job?.status === 'failed' ? '生成失败' : !hasVideo && '待生成',
  ].filter(Boolean).join(' · ');
  get('clip-plan').hidden = hasVideo;
  get('clip-player').hidden = !hasVideo;
  get('revision').hidden = !hasVideo;
  get('revision').parentElement.classList.toggle('first-generation', !hasVideo);
  get('first-version-help').hidden = !!clip.purpose;
  for (const [id, field] of [['clip-opening', 'opening'], ['clip-purpose', 'purpose'], ['clip-ending', 'ending']]) {
    get(id).textContent = clip[field] || '未填写';
  }
  if (job) showJob(job);
  else {
    setControls(false);
    logs.hidden = true;
    logs.textContent = '';
    status.textContent = sourceReady ? (hasVideo ? '可以在当前版本上继续修改。' : '') : '找不到渲染工程。';
  }
  const completed = job?.status === 'done' && (lastJob ? lastJob !== job.id + ':done' : viewRun);
  if (completed) selectedVersion = job.id;
  if (job) lastJob = job.id + ':' + job.status;
  if (!selectedVersion) selectedVersion = clip.adopted || clip.versions.at(-1)?.id;
  if (completed) {
    preview.pause();
    showPosition(job.frame);
  }
  const key = clip.versions.length + ':' + clip.adopted + ':' + selectedVersion;
  if (key !== pickerKey) {
    pickerKey = key;
    get('version-picker').replaceChildren(...clip.versions.map(version =>
      new Option(versionName(version) + (version.id === clip.adopted ? ' · 已采用' : ''), version.id)));
    get('version-picker').value = selectedVersion || '';
  }
  get('version-tools').hidden = !hasVideo;
  showVersions();
}

async function post(path, data = {}) {
  return getJson(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

function showJob(job) {
  if (status.textContent !== statuses[job.status]) status.textContent = statuses[job.status];
  const output = job.log.join('\n');
  if (logs.textContent !== output) {
    logs.hidden = !output;
    logs.textContent = output;
    logs.scrollTop = logs.scrollHeight;
  }
  const generating = active.has(job.status);
  setControls(generating, generating);
}

async function refresh() {
  if (updating) return;
  try {
    const data = await getJson(clipApi);
    if (!updating) showClip(data);
  } catch {
    status.textContent = '连接已断开，正在尝试重连。';
    setControls(true);
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (updating || running || !canRevise || (!selectedVersion && !clipState.purpose)) return;
  const note = selectedVersion ? get('note').value.trim() : '';
  updating = true;
  preview.pause();
  setControls(true, true);
  try {
    const { job } = await post(clipApi + '/generate',
      { note, frame: getFrame(), base: selectedVersion });
    lastJob = job.id + ':' + job.status;
    showJob(job);
  } catch (error) {
    status.textContent = error.message;
    setControls(true);
  } finally {
    updating = false;
  }
});

get('back').href = '/?' + new URLSearchParams({ project: projectId, clip: clipId });
get('edit-design').href = get('back').href + '&edit=1';
get('back').textContent = '返回项目';
showPosition(Math.max(0, Number(query.get('frame')) || 0));
get('version-picker').onchange = () => {
  preview.pause();
  selectedVersion = get('version-picker').value;
  showVersions();
};
get('toggle-compare').onclick = () => {
  preview.pause();
  comparing = !comparing;
  showVersions();
};
get('adopt').onclick = async () => {
  if (updating) return;
  updating = true;
  try { showClip(await post(clipApi + '/adopt', { version: selectedVersion })); }
  catch (error) { status.textContent = error.message; }
  finally { updating = false; }
};
get('neighbor').onclick = async () => {
  const button = get('neighbor');
  button.disabled = true;
  try {
    const parameters = new URLSearchParams({ clip: clipId, version: selectedVersion });
    const result = await post(projectApi + '/compose?' + parameters);
    const player = get('neighbor-video');
    get('neighbor-panel').hidden = false;
    preview.pause();
    player.src = result.url;
    player.play().catch(() => {});
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
};

setControls(true);
await refresh();
if (viewRun) {
  runRecord.focus({ preventScroll: true });
  runRecord.scrollIntoView({ block: 'start' });
}
setInterval(refresh, 1000);
window.addEventListener('pageshow', event => { if (event.persisted) void refresh(); });
