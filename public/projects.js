const get = id => document.getElementById(id);
const post = (path, body = {}) => request(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const projectId = new URLSearchParams(location.search).get('project');
const api = '/api/projects' + (projectId ? '/' + encodeURIComponent(projectId) : '');
const film = get('film');
const aspectForm = get('project-aspect');
const aspectChoice = get('aspect-choice');
const design = get('design');
const notice = get('project-status');
const deleteDialog = get('delete-project-dialog');
const listStatus = get('project-list-status');
let project;
let selected;
let timeline = [];
let busy = false;
let deleteTarget;
let deleting = false;
let deleteNoticeTimer;
const drafts = new Map();
const saveErrors = new Map();
let saveTimer;
let saving;
let savingClip;
let refreshingGeneration = false;

async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  return result;
}

async function act(callback, message = '') {
  if (busy) return;
  busy = true;
  notice.textContent = message;
  try { await callback(); }
  catch (error) { notice.textContent = error.message; }
  finally { busy = false; }
}

function editLink(id, frame = 0) {
  return '/clip?' + new URLSearchParams({ project: projectId, clip: id, frame });
}

function showProjectAspect() {
  aspectForm.hidden = !project.aspect;
  if (!project.aspect) return;
  const ratio = project.aspect.replace(':', ' / ');
  get('project').style.setProperty('--project-aspect', ratio);
  get('aspect-label').textContent = '成片画幅 ' + project.aspect;
  aspectChoice.value = project.aspect;
  updateAspectAction();
}

function updateAspectAction() {
  const button = get('apply-aspect');
  button.textContent = project.aspectLocked ? '复制为所选画幅' : '更改画幅';
  button.disabled = aspectChoice.value === project.aspect;
}

aspectChoice.onchange = updateAspectAction;
aspectForm.onsubmit = event => {
  event.preventDefault();
  const aspect = aspectChoice.value;
  if (aspect === project.aspect) return;
  void act(async () => {
    if (project.aspectLocked) {
      await saveDrafts({ retry: true });
      if (drafts.size) throw new Error('请先保存分镜设计，再复制项目。');
      const copied = await post(api + '/copy-aspect', { aspect });
      location.assign('/?project=' + copied.id);
      return;
    }
    const updated = await post(api + '/aspect', { aspect });
    project.aspect = updated.aspect;
    project.aspectLocked = updated.aspectLocked;
    showProjectAspect();
    notice.textContent = '已更改画幅。可以在分镜设计里调整构图。';
  });
};

let creatingProject = false;
const openCreate = get('open-create');
const closeCreate = get('close-create');

function updateLibraryView() {
  const list = get('project-list');
  const count = list.children.length;
  const editing = !count || creatingProject || Boolean(draftRun);
  list.hidden = editing;
  openCreate.hidden = editing;
  closeCreate.hidden = !count || !editing || Boolean(draftRun);
  createForm.hidden = !editing || Boolean(draftRun);
  const title = get('library-title');
  title.textContent = editing ? (count ? '新建项目' : '创建第一个视频项目') : '视频项目';
  const counter = get('project-count');
  counter.hidden = editing;
  counter.textContent = count + ' 个项目';
}

openCreate.onclick = () => {
  creatingProject = true;
  updateLibraryView();
  get('title').focus();
};

closeCreate.onclick = () => {
  if (busy || draftRun) return;
  creatingProject = false;
  notice.textContent = '';
  updateLibraryView();
  openCreate.focus();
};

const projectDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });

function showProjects(items) {
  const rows = items.map(item => {
    const row = document.createElement('div');
    row.className = 'project-row';
    const link = document.createElement('a');
    link.className = 'project-link';
    link.href = '/?project=' + item.id;
    const mark = document.createElement('span');
    mark.className = 'project-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.style.setProperty('--frame-ratio', (item.aspect || '16:9').replace(':', ' / '));
    if (item.thumbnail) {
      const image = new Image();
      image.alt = '';
      image.loading = 'lazy';
      image.onerror = () => image.remove();
      image.src = item.thumbnail;
      mark.append(image);
    }
    const info = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = item.title;
    const count = document.createElement('small');
    count.textContent = item.count + ' 个分镜' +
      (Number.isInteger(item.adoptedCount) ? '，已采用 ' + item.adoptedCount + ' 个' : '');
    info.append(title, count);
    link.append(mark, info);
    if (item.updatedAt) {
      const time = document.createElement('time');
      time.dateTime = item.updatedAt;
      time.textContent = projectDate.format(new Date(item.updatedAt));
      link.append(time);
    }
    const menu = document.createElement('details');
    menu.className = 'project-menu';
    const menuToggle = document.createElement('summary');
    menuToggle.textContent = '⋯';
    menuToggle.setAttribute('aria-label', '项目操作 ' + item.title);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'delete-project-button';
    remove.textContent = '删除';
    remove.setAttribute('aria-label', '删除项目 ' + item.title);
    const error = document.createElement('p');
    error.className = 'project-delete-error';
    error.setAttribute('role', 'alert');
    remove.onclick = () => {
      deleteTarget = { item, row, remove, error };
      get('delete-project-title').textContent = '删除项目「' + item.title + '」？';
      error.textContent = '';
      deleteDialog.showModal();
    };
    menu.append(menuToggle, remove);
    row.append(link, menu, error);
    return row;
  });
  get('project-list').replaceChildren(...rows);
  updateLibraryView();
}

get('cancel-delete-project').onclick = () => deleteDialog.close();
deleteDialog.addEventListener('cancel', event => {
  if (deleting) event.preventDefault();
});
deleteDialog.addEventListener('close', () => { deleteTarget = undefined; });
get('delete-project-form').onsubmit = async event => {
  event.preventDefault();
  if (deleting || !deleteTarget) return;
  const { item, row, remove, error } = deleteTarget;
  const confirm = get('confirm-delete-project');
  const cancel = get('cancel-delete-project');
  deleting = confirm.disabled = cancel.disabled = true;
  clearTimeout(deleteNoticeTimer);
  listStatus.textContent = '';
  try {
    const result = await post('/api/projects/' + item.id + '/delete', { confirm: item.id });
    const nextLink = (row.nextElementSibling || row.previousElementSibling)?.querySelector('.project-link');
    deleteDialog.close();
    row.remove();
    updateLibraryView();
    (nextLink || get('title')).focus();
    if (result.cleanupPending) {
      listStatus.textContent = '已删除「' + item.title + '」，剩余文件会在下次启动时清理。';
    } else if (nextLink) {
      listStatus.textContent = '已删除「' + item.title + '」';
      deleteNoticeTimer = setTimeout(() => { listStatus.textContent = ''; }, 5000);
    }
  } catch {
    deleteDialog.close();
    remove.focus();
    error.textContent = '删除失败，请重试';
  } finally {
    deleting = confirm.disabled = cancel.disabled = false;
  }
};

const seconds = value => Number(value.toFixed(2)) + ' 秒';
const adopted = clip => clip.versions.find(version => version.id === clip.adopted);
const previewVersion = clip => adopted(clip) || clip.versions.at(-1);
const clipButtons = () => get('strip').querySelectorAll('.strip-select');
const generating = new Set(['queued', 'editing', 'rendering']);
const hasRunDetails = clip => generating.has(clip.generation) || clip.generation === 'failed';

function showClipAction() {
  const inProgress = generating.has(selected.generation);
  get('open-clip').textContent = inProgress ? '查看生成进度' :
    selected.generation === 'failed' ? '查看生成记录' :
    selected.versions.length ? '查看这一镜' : '制作这一镜';
  get('remove-clip').disabled = inProgress || project.clips.length === 1;
  get('remove-clip').title = inProgress ? '生成完成后可删除分镜' :
    project.clips.length === 1 ? '项目至少保留一张分镜' : '';
}

async function readGeneration(snapshot) {
  // 仍在运行的旧服务通过片段接口提供任务状态。
  return Promise.all(snapshot.clips.map(async clip => {
    if ('generation' in clip) return clip;
    const detail = await request(api + '/clips/' + clip.id);
    return { ...detail.clip, generation: detail.job?.status ?? null };
  }));
}

async function refreshGeneration() {
  if (!project || document.hidden || busy || saving || refreshingGeneration) return;
  refreshingGeneration = true;
  const current = project;
  try {
    const snapshot = await request(api);
    const updates = await readGeneration(snapshot);
    if (project !== current || busy || saving) return;
    if (snapshot.aspect !== project.aspect || snapshot.aspectLocked !== project.aspectLocked) {
      project.aspect = snapshot.aspect;
      project.aspectLocked = snapshot.aspectLocked;
      showProjectAspect();
    }
    const byId = new Map(updates.map(clip => [clip.id, clip]));
    let changed = false;
    let adoptionChanged = false;
    for (const clip of project.clips) {
      const update = byId.get(clip.id);
      if (!update) continue;
      const newVersion = update.versions.length > clip.versions.length;
      const adoption = update.adopted !== clip.adopted;
      if (update.generation === clip.generation && !newVersion && !adoption) continue;
      if (adoption) {
        clip.adopted = update.adopted;
        adoptionChanged = true;
      }
      clip.generation = update.generation;
      if (newVersion) clip.versions = update.versions;
      changed = true;
    }
    if (changed) drawClipCards();
    if (adoptionChanged) void refreshFilm();
  } catch {
    // 暂时保留已知状态，下次轮询重试。
  } finally {
    refreshingGeneration = false;
  }
}

function select(id) {
  selected = project.clips.find(clip => clip.id === id);
  const values = drafts.get(id) || { ...selected, seconds: Number((selected.frames / 30).toFixed(3)) };
  for (const name of ['title', 'purpose', 'opening', 'ending', 'seconds']) design.elements.namedItem(name).value = values[name];
  get('photo-error').textContent = '';
  showClipPhoto();
  references?.selectReference(values.reference || '');
  const index = project.clips.indexOf(selected);
  get('design-title').textContent = '片段 ' + (index + 1) + ' · 设计';
  get('earlier').disabled = index === 0;
  get('later').disabled = index === project.clips.length - 1;
  showDesignStatus();
  showClipAction();
  for (const button of clipButtons()) button.setAttribute('aria-pressed', String(button.dataset.clip === id));
  highlight();
}

function selectFromStrip(id) {
  const entry = timeline.find(item => item.id === id);
  if (entry && film.readyState) {
    film.pause();
    film.currentTime = entry.start;
  }
  select(id);
}

function drawStrip() {
  get('prompt-list').replaceChildren(...project.clips.map(clip => {
    const row = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = clip.title + ' · ' + seconds(clip.frames / 30);
    row.append(title);
    for (const [label, value] of [['开场', clip.opening], ['画面与动作', clip.purpose], ['收尾', clip.ending]]) {
      const line = document.createElement('p');
      line.textContent = label + '：' + (value || '待填写');
      row.append(line);
    }
    return row;
  }));
  get('clip-count').textContent = project.clips.length + ' 段';
  const full = project.clips.length >= 20;
  get('add-clip').disabled = full;
  get('add-clip').title = full ? '最多 20 张分镜' : '在选中的分镜之后插入';
  get('restore-clip').hidden = !project.canRestoreClip;
  get('restore-clip').disabled = full;
  get('restore-clip').title = full ? '最多 20 张分镜' : '恢复最近删除的一张分镜';
  drawClipCards();
  drawChatScope();
}

function drawClipCards() {
  const strip = get('strip');
  const focused = strip.contains(document.activeElement) ? document.activeElement : null;
  strip.replaceChildren(...project.clips.map((clip, index) => {
    const card = document.createElement('div');
    card.className = 'strip-card';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'strip-select';
    button.dataset.clip = clip.id;
    button.setAttribute('aria-pressed', String(clip.id === selected?.id));
    button.classList.toggle('in-chat-scope', !chat.hidden && chatSelection.has(clip.id));
    const number = document.createElement('span');
    number.className = 'strip-number';
    number.textContent = String(index + 1).padStart(2, '0');
    const title = document.createElement('strong');
    title.textContent = clip.title;
    const meta = document.createElement('small');
    const version = adopted(clip);
    const preview = previewVersion(clip);
    if (preview?.thumbnail) {
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.src = clipMedia(clip, preview) + '.jpg';
      button.append(image);
    }
    meta.textContent = generating.has(clip.generation) ? '生成中 · 查看进度' :
      clip.generation === 'failed' ? '生成失败 · 查看记录' :
      version ? '第 ' + version.number + ' 版 · ' + seconds(version.frames / 30) :
      preview ? '待采用 · ' + seconds(preview.frames / 30) : '待生成 · ' + seconds(clip.frames / 30);
    button.append(number, title, meta);
    button.onclick = () => {
      if (hasRunDetails(clip)) {
        void openClip(clip.id, 0, true);
        return;
      }
      selectFromStrip(clip.id);
    };
    card.append(button);
    if (preview) {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'strip-play' + (preview.thumbnail ? ' on-thumbnail' : '');
      play.dataset.clip = clip.id;
      play.setAttribute('aria-label', '试看 ' + number.textContent + ' ' + clip.title);
      play.setAttribute('aria-controls', 'preview-panel');
      play.textContent = '▶';
      play.onclick = () => openDraftPreview([clip], play);
      card.append(play);
    }
    return card;
  }));
  if (focused) {
    const buttons = [...strip.querySelectorAll('button')].filter(button => button.dataset.clip === focused.dataset.clip);
    (buttons.find(button => button.className === focused.className) || buttons[0])?.focus({ preventScroll: true });
  }
  drawPreviewBar();
  showClipAction();
  highlight();
  drawChatScope();
  highlightSuggestions();
  labelSuggestions();
}

function atTime() {
  return timeline.find(item => film.currentTime < item.start + item.duration) || timeline.at(-1);
}

function highlight() {
  const target = atTime();
  get('edit-at-time').disabled = !target;
  get('film-actions').hidden = !target;
  const playingId = target?.id ?? previewQueue[previewIndex]?.clip.id;
  for (const button of clipButtons()) button.classList.toggle('playing', button.dataset.clip === playingId);
}

const previewPanel = get('preview-panel');
const previewToggle = get('open-preview');
const previewTitle = get('preview-title');
const filmMessage = get('film-message');
const closePreviewButton = get('close-preview');
let previewMode;
let previewTrigger;
let previewQueue = [];
let previewIndex = 0;
let composedFilm;
let composePromise;
let filmRefresh = 0;

function clipMedia(clip, version) {
  return api.replace('/api/', '/media/') + '/clips/' + clip.id + '/' + version.id;
}

function drawPreviewBar() {
  const ready = project.clips.filter(adopted).length;
  const available = project.clips.filter(previewVersion).length;
  const total = project.clips.length;
  get('film-meta').textContent = available + '/' + total + ' 段可试看 · ' + ready + '/' + total + ' 段已采用';
  previewToggle.hidden = !available;
  previewToggle.textContent = ready === total ? '▶ 预览整片' : '▶ 试看已有片段';
}

function showFilmMessage(message = '') {
  filmMessage.textContent = message;
  filmMessage.hidden = !message;
}

function closePreview() {
  previewMode = undefined;
  previewQueue = [];
  timeline = [];
  film.pause();
  film.hidden = true;
  film.removeAttribute('src');
  film.load();
  previewPanel.hidden = true;
  previewToggle.setAttribute('aria-expanded', 'false');
  showFilmMessage();
  highlight();
}

function openPreview(mode, trigger) {
  closePreview();
  previewMode = mode;
  previewTrigger = trigger;
  previewPanel.hidden = false;
  if (trigger === previewToggle) previewToggle.setAttribute('aria-expanded', 'true');
  closePreviewButton.focus();
}

function playDraftClip() {
  const { clip, version } = previewQueue[previewIndex];
  const number = String(project.clips.findIndex(item => item.id === clip.id) + 1).padStart(2, '0');
  previewTitle.textContent = number + ' · ' + clip.title + '（第 ' + version.number + ' 版）';
  film.src = clipMedia(clip, version);
  film.hidden = false;
  showFilmMessage();
  void film.play().catch(() => {}); // 浏览器可能要求用户通过播放器启动下一段。
  highlight();
}

function openDraftPreview(clips, trigger) {
  openPreview('draft', trigger);
  previewQueue = clips.map(clip => ({ clip, version: previewVersion(clip) }));
  previewIndex = 0;
  playDraftClip();
}

function showComposedFilm() {
  if (previewMode !== 'film' || !composedFilm) return;
  timeline = composedFilm.timeline;
  film.src = composedFilm.url;
  film.hidden = false;
  showFilmMessage();
  highlight();
}

async function refreshFilm() {
  const refresh = ++filmRefresh;
  const download = get('download-film');
  composedFilm = composePromise = undefined;
  download.hidden = true;
  if (!project.clips.every(adopted)) {
    if (previewMode === 'film') closePreview();
    return;
  }
  if (previewMode === 'film') {
    timeline = [];
    film.pause();
    film.hidden = true;
    highlight();
    showFilmMessage('正在合成整片…');
  }
  const pending = post(api + '/compose');
  composePromise = pending;
  try {
    const result = await pending;
    if (refresh !== filmRefresh) return;
    composedFilm = result;
    download.href = result.url + '?download';
    download.hidden = false;
    showComposedFilm();
  } catch (error) {
    if (refresh === filmRefresh && previewMode === 'film') {
      showFilmMessage(error.message + ' 可再次点击「预览整片」重试。');
    }
  } finally {
    if (refresh === filmRefresh) composePromise = undefined;
  }
}

previewToggle.onclick = () => {
  if (!project.clips.every(adopted)) {
    openDraftPreview(project.clips.filter(previewVersion), previewToggle);
    return;
  }
  openPreview('film', previewToggle);
  previewTitle.textContent = '整片预览';
  if (composedFilm) {
    showComposedFilm();
    void film.play().catch(() => {});
  } else {
    showFilmMessage('正在合成整片…');
    if (!composePromise) void refreshFilm();
  }
};

closePreviewButton.onclick = () => {
  const trigger = previewTrigger;
  closePreview();
  const replacement = [...get('strip').querySelectorAll('.strip-play')].find(button => button.dataset.clip === trigger?.dataset.clip);
  (trigger?.isConnected ? trigger : replacement || previewToggle).focus();
};

film.onended = () => {
  if (previewMode !== 'draft' || previewIndex + 1 >= previewQueue.length) return;
  previewIndex += 1;
  playDraftClip();
};

film.onerror = () => {
  if (previewMode && !film.hidden) showFilmMessage('视频加载失败，请关闭预览后重试。');
};

const createForm = get('create-project');
const draftPanel = get('draft-progress');
const draftButton = createForm.querySelector('[data-draft]');
const stopDraftButton = get('stop-draft');
const draftSteps = [...draftPanel.querySelectorAll('li')];
const draftStatus = get('draft-status');
const draftApi = '/api/projects/drafts';
const nextDraftCheck = () => new Promise(resolve => setTimeout(resolve, 450));
let draftRun;
const draftRunKey = 'storyboard-draft-run';

function draftStep(index, message) {
  draftSteps.forEach((step, position) => {
    step.classList.toggle('done', position < index);
    if (position === index) step.setAttribute('aria-current', 'step');
    else step.removeAttribute('aria-current');
  });
  if (draftStatus.textContent !== message) draftStatus.textContent = message;
}

function restoreCreateForm(run, message) {
  clearInterval(run.clock);
  sessionStorage.removeItem(draftRunKey);
  draftRun = undefined;
  draftPanel.hidden = true;
  updateLibraryView();
  notice.textContent = message;
  draftButton.focus();
}

async function stopDraft(run) {
  if (!run.path || run.stopPending) return;
  run.stopPending = stopDraftButton.disabled = true;
  draftStatus.textContent = '正在停止并丢弃本次草稿…';
  try {
    await post(run.path + '/stop');
    restoreCreateForm(run, '已停止起草，已填内容可以继续修改。');
  } catch {
    draftStatus.textContent = '暂时无法确认是否已停止，请重试。';
    stopDraftButton.textContent = '重试停止';
    stopDraftButton.disabled = false;
    stopDraftButton.focus();
  } finally {
    run.stopPending = false;
  }
}

stopDraftButton.onclick = () => {
  const run = draftRun;
  if (!run || run.saving) return;
  run.stopping = stopDraftButton.disabled = true;
  draftStatus.textContent = '正在停止起草…';
  void stopDraft(run);
};

async function startDraft(data, existing) {
  const since = existing?.since ?? Date.now();
  const run = draftRun = { path: existing?.path };
  const showElapsed = () => {
    get('draft-elapsed').textContent = '已等待 ' + Math.floor((Date.now() - since) / 1000) + ' 秒';
  };
  notice.textContent = '';
  get('draft-project').textContent = data.title.trim() + ' · ' + data.count + ' 个分镜' +
    (data.aspect ? ' · ' + data.aspect : '');
  stopDraftButton.disabled = false;
  stopDraftButton.textContent = '停止起草';
  get('stop-draft-hint').hidden = false;
  draftStep(0, existing ? '正在恢复起草进度…' : '正在提交整片创意…');
  showElapsed();
  run.clock = setInterval(showElapsed, 1000);
  creatingProject = true;
  updateLibraryView();
  draftPanel.hidden = false;
  get('draft-title').focus();

  try {
    if (!run.path) {
      const { id } = await post(draftApi, data);
      run.path = draftApi + '/' + id;
      const { title, idea, count, aspect } = data;
      sessionStorage.setItem(draftRunKey, JSON.stringify({ path: run.path, since, title, idea, count, aspect }));
    }
    if (run.stopping) return void stopDraft(run);
    draftStep(0, '创意已提交，正在等待 Codex 响应…');
    while (!run.stopping) {
      let task;
      try { task = await request(run.path); }
      catch (error) {
        if (run.stopping) return;
        if (error.status) throw error;
        draftStatus.textContent = '正在重新连接以获取起草进度…';
      }
      if (run.stopping) return;
      if (task?.status === 'failed') throw new Error(task.error);
      if (['ready', 'saved'].includes(task?.status)) break;
      if (task?.status === 'drafting') draftStep(1, 'Codex 正在起草 ' + data.count + ' 个分镜…');
      if (task?.status === 'waiting') draftStep(0, '创意已提交，正在等待 Codex 响应…');
      await nextDraftCheck();
    }
    if (run.stopping) return;
    run.saving = stopDraftButton.disabled = get('stop-draft-hint').hidden = true;
    draftStep(2, '正在保存完整草稿，保存后将打开工作台…');
    let created;
    try { created = await post(run.path + '/save'); }
    catch (error) {
      if (error.status) throw error;
      created = await post(run.path + '/save');
    }
    clearInterval(run.clock);
    sessionStorage.removeItem(draftRunKey);
    location.assign('/?project=' + created.id + '&overview=1');
  } catch (error) {
    if (!run.stopping || !run.path) restoreCreateForm(run, error.status ? error.message :
      run.saving ? '无法确认保存结果，请查看已有项目。' : error.message);
  }
}

const shotCount = get('count');
const portraitInput = get('portrait-input');
const portraitDrop = get('portrait-drop');
const portraitError = get('portrait-error');
const clearPortrait = get('clear-portrait');
const referenceDetails = get('project-reference');

function updateReferenceSummary() {
  const photos = get('project-role-photos');
  const main = photos.querySelector('input[type=radio]:checked');
  const src = main?.closest('.asset-card').querySelector('img').src ||
    get('portrait-preview').getAttribute('src');
  const image = get('reference-summary-image');
  image.hidden = !src;
  if (src) image.src = src;
  else image.removeAttribute('src');
  const extras = photos.querySelectorAll('input[type=checkbox]:checked').length;
  get('reference-summary').textContent = src
    ? '主角参考图' + (extras ? '，另有 ' + extras + ' 张补充视角' : '') + ' · 更换'
    : '添加主角参考图（可选）';
}

referenceDetails.addEventListener('change', updateReferenceSummary);
referenceDetails.addEventListener('invalid', () => { referenceDetails.open = true; }, true);
let portraitData;
function showPortraitError(message = '') {
  portraitInput.setCustomValidity(message);
  portraitError.textContent = message;
  portraitError.hidden = !message;
}

clearPortrait.onclick = () => {
  portraitInput.value = '';
  portraitInput.dispatchEvent(new Event('change'));
  portraitInput.focus();
};
portraitInput.onchange = () => {
  const file = portraitInput.files[0];
  clearPortrait.hidden = !file;
  const preview = get('portrait-preview');
  get('portrait-action').textContent = '选择参考图';
  portraitInput.setAttribute('aria-label', '选择主角参考图');
  preview.hidden = true;
  preview.removeAttribute('src');
  updateReferenceSummary();
  portraitData = undefined;
  showPortraitError();
  if (!file) return;
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 4 * 1024 * 1024) {
    showPortraitError('请选择不超过 4 MB 的 JPEG 或 PNG 图片。');
    return;
  }
  portraitData = new Promise(resolve => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
  portraitData.then(url => {
    if (portraitInput.files[0] !== file) return;
    if (!url) { showPortraitError('无法读取图片，请重新选择。'); return; }
    preview.src = url;
    updateReferenceSummary();
    preview.hidden = false;
    portraitInput.setAttribute('aria-label', '更换主角参考图');
    get('portrait-action').textContent = '更换参考图';
  });
};
portraitDrop.ondragover = event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  portraitDrop.classList.add('dragging');
};
portraitDrop.ondragleave = () => portraitDrop.classList.remove('dragging');
portraitDrop.ondrop = event => {
  event.preventDefault();
  portraitDrop.classList.remove('dragging');
  const file = event.dataTransfer.files[0];
  if (!file) return;
  const selection = new DataTransfer();
  selection.items.add(file);
  portraitInput.files = selection.files;
  portraitInput.dispatchEvent(new Event('change'));
};
get('fewer-shots').onclick = () => shotCount.stepDown();
get('more-shots').onclick = () => shotCount.stepUp();
createForm.onsubmit = async event => {
  event.preventDefault();
  if (busy || draftRun) return;
  const data = Object.fromEntries(new FormData(event.currentTarget));
  const character = characters?.selection();
  if (character) data.character = character;
  else if (portraitData) {
    data.portrait = await portraitData;
    if (!data.portrait || busy || draftRun) return;
  }
  if (event.submitter === draftButton) {
    if (!data.idea.trim()) {
      notice.textContent = '请填写创意再起草分镜。';
      get('idea').focus();
      return;
    }
    void startDraft(data);
    return;
  }
  act(async () => {
    const created = await post(api, data);
    location.assign('/?project=' + created.id);
  }, '正在创建项目…');
};

function validDraft(data) {
  return data.title.trim() && Number(data.seconds) >= 0.5 && Number(data.seconds) <= 30;
}

function showDesignStatus() {
  const id = selected.id;
  const draft = drafts.get(id);
  const error = saveErrors.get(id);
  const message = error ? '保存失败。' + error :
    draft && !validDraft(draft) ? '请填写名称和有效时长。' :
    savingClip === id ? '正在保存…' : draft ? '等待保存…' : '分镜已保存';
  const status = get('design-status');
  if (status.textContent !== message) status.textContent = message;
  get('retry-design').hidden = !error;
}

async function saveDrafts({ retry = false } = {}) {
  while (true) {
    if (saving) {
      await saving;
      continue;
    }
    const next = [...drafts].find(([id, data]) => validDraft(data) && (retry || !saveErrors.has(id)));
    if (!next) return;
    const [id, data] = next;
    savingClip = id;
    saveErrors.delete(id);
    showDesignStatus();
    saving = (async () => {
      try {
        const payload = { ...data };
        if (payload.photo instanceof File) payload.photo = (await characters.uploadData(payload.photo)).data;
        const { clip } = await post(api + '/clips/' + id + '/design', payload);
        if (payload.photo && !clip.photo) throw new Error('请重启本地镜头台服务以保存分镜照片，再重试保存。');
        if (drafts.get(id) === data) drafts.delete(id);
        const previous = project.clips.find(item => item.id === id);
        const updated = { generation: previous?.generation, ...clip };
        project.clips = project.clips.map(item => item.id === id ? updated : item);
        if (selected.id === id) { selected = updated; showClipPhoto(); }
        drawStrip();
        return true;
      } catch (error) {
        saveErrors.set(id, error.message);
        return false;
      } finally {
        savingClip = null;
        saving = null;
        showDesignStatus();
      }
    })();
    if (!await saving && retry) return;
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => busy ? scheduleSave() : void saveDrafts(), 500);
}

let localPhotoUrl;
function showClipPhoto() {
  const draft = drafts.get(selected.id);
  const preview = get('clip-photo-preview');
  const photo = draft && 'photo' in draft ? draft.photo : selected.photo;
  if (localPhotoUrl) URL.revokeObjectURL(localPhotoUrl);
  localPhotoUrl = photo instanceof File ? URL.createObjectURL(photo) : null;
  preview.hidden = get('clear-photo').hidden = !photo;
  if (photo) preview.src = localPhotoUrl || '/media/projects/' + projectId + '/clips/' + selected.id + '/photo?v=' + photo;
  else preview.removeAttribute('src');
  get('pick-photo').textContent = photo ? '更换照片' : '添加照片';
}

function changePhoto(photo) {
  captureDraft({ photo });
  showClipPhoto();
}

const photoFile = get('clip-photo-file');
get('pick-photo').onclick = () => photoFile.click();
get('clear-photo').onclick = () => {
  get('photo-error').textContent = '';
  changePhoto(null);
};
photoFile.onchange = () => {
  const file = photoFile.files[0];
  photoFile.value = '';
  if (!file) return;
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 4 * 1024 * 1024) {
    get('photo-error').textContent = '请选择 4 MB 以内的 PNG 或 JPEG 照片。';
    return;
  }
  get('photo-error').textContent = '';
  changePhoto(file);
};
design.oninput = event => {
  if (event.target !== photoFile) captureDraft();
};
function captureDraft(changes) {
  drafts.set(selected.id, { ...drafts.get(selected.id), ...Object.fromEntries(new FormData(design)), ...changes });
  saveErrors.delete(selected.id);
  showDesignStatus();
  scheduleSave();
};
get('retry-design').onclick = () => {
  saveErrors.delete(selected.id);
  scheduleSave();
};
window.addEventListener('beforeunload', event => {
  if (!drafts.size) return;
  event.preventDefault();
  event.returnValue = '';
});

function openClip(id, frame, showRun = false) {
  return act(async () => {
    await saveDrafts({ retry: true });
    if (drafts.size) {
      select(drafts.keys().next().value);
      showChat(false);
      throw new Error('请先处理分镜表单中的未保存修改。');
    }
    location.assign(editLink(id, frame) + (showRun ? '#run-record' : ''));
  });
}

design.onsubmit = event => {
  event.preventDefault();
  void openClip(selected.id, 0, hasRunDetails(selected));
};

for (const [id, direction] of [['earlier', -1], ['later', 1]]) {
  get(id).onclick = () => act(async () => {
    const selectedId = selected.id;
    await saving;
    project = await post(api + '/order', { id: selectedId, direction });
    if (previewMode === 'draft') closePreview();
    select(selectedId);
    drawStrip();
    await refreshFilm();
  });
}

function changeClips(path, payload, message, focusTitle = false, removedId) {
  return act(async () => {
    await saveDrafts();
    const result = await post(api + path, payload);
    drafts.delete(removedId);
    saveErrors.delete(removedId);
    project = result.project;
    if (previewMode === 'draft') closePreview();
    select(result.selectedId);
    drawStrip();
    if (focusTitle && !design.hidden) {
      get('clip-title').focus();
      get('clip-title').select();
    } else {
      get('strip').querySelector('[aria-pressed="true"]').focus();
    }
    notice.textContent = message;
    await refreshFilm();
  });
}

get('add-clip').onclick = () => changeClips('/clips', { after: selected.id }, '已在当前分镜后新增一段。', true);
get('remove-clip').onclick = () => changeClips('/clips/' + selected.id + '/remove', {}, '已删除分镜，可撤销。', false, selected.id);
get('restore-clip').onclick = () => changeClips('/restore-clip', {}, '已恢复分镜及其版本。');

const chat = get('shot-chat');
const chatLog = get('shot-chat-log');
const chatStatus = get('shot-chat-status');
const chatInput = get('shot-chat-message');
const chatTurns = [];
const chatSelection = new Set();
let currentSuggestions = [];
let discussing = false;
const fieldLabels = {
  title: '名称', purpose: '这段要呈现什么', opening: '开头画面', ending: '结束画面', seconds: '下次生成时长',
};

function highlightSuggestions() {
  for (const button of clipButtons()) {
    button.classList.toggle('suggested', !chat.hidden && currentSuggestions.some(item => !item.applied && item.clipId === button.dataset.clip));
  }
}

function selectedCuts() {
  return project.clips.slice(0, -1).flatMap((clip, index) =>
    chatSelection.has(clip.id) && chatSelection.has(project.clips[index + 1].id) ? [index + 1 + ' → ' + (index + 2)] : []);
}

function drawChatScope() {
  const picker = get('shot-chat-scope');
  const focused = picker.contains(document.activeElement) ? document.activeElement.dataset.scope : undefined;
  const buttons = project.clips.map((clip, index) => ({
    id: clip.id, label: String(index + 1).padStart(2, '0'), name: '第 ' + (index + 1) + ' 镜 · ' + clip.title,
  }));
  const activeIds = new Set(buttons.map(item => item.id));
  for (const id of chatSelection) if (!activeIds.has(id)) chatSelection.delete(id);
  const options = [{ id: 'all', label: '整片', name: '整片' }, ...buttons].map(({ id, label, name }) => {
    const button = chatElement('button', label);
    button.type = 'button';
    button.dataset.scope = id;
    button.title = name;
    button.setAttribute('aria-label', name);
    button.setAttribute('aria-pressed', String(id === 'all' ? !chatSelection.size : chatSelection.has(id)));
    button.onclick = () => {
      if (id === 'all') chatSelection.clear();
      else if (chatSelection.has(id)) chatSelection.delete(id);
      else chatSelection.add(id);
      drawChatScope();
    };
    return button;
  });
  picker.replaceChildren(...options);
  if (focused) (options.find(button => button.dataset.scope === focused) || options[0]).focus({ preventScroll: true });
  const cuts = selectedCuts();
  get('shot-chat-range').textContent = cuts.length ? '可聊切点 · ' + cuts.join('、') :
    chatSelection.size ? '已选 ' + chatSelection.size + ' 镜。多选相邻镜头可聊衔接。' : '点镜号可限定范围，支持多选。';
  get('discuss-cuts').disabled = discussing || !cuts.length;
  for (const button of clipButtons()) button.classList.toggle('in-chat-scope', !chat.hidden && chatSelection.has(button.dataset.clip));
}

function showChat(open) {
  chat.hidden = !open;
  design.hidden = open;
  get('open-shot-chat').setAttribute('aria-expanded', String(open));
  drawChatScope();
  highlightSuggestions();
  if (open) {
    const blank = project.clips.every(clip => !clip.purpose && !clip.opening && !clip.ending);
    chatInput.placeholder = blank ? '你最想让观众记住哪个画面？' : '例如，前半段把悬念揭得太早。';
    chatInput.focus();
  } else get('open-shot-chat').focus();
}

get('open-shot-chat').onclick = () => showChat(chat.hidden);
get('close-shot-chat').onclick = () => showChat(false);
get('chat-at-time').onclick = () => {
  const current = atTime();
  if (!current) return;
  select(current.id);
  showChat(true);
  chatSelection.clear();
  chatSelection.add(current.id);
  drawChatScope();
  chatInput.value = '聊聊第 ' + (project.clips.indexOf(selected) + 1) + ' 镜的 ' +
    seconds(Math.max(0, film.currentTime - current.start)) + ' 处。' +
    (chatInput.value.trim() ? '\n' + chatInput.value.trim() : '');
};

function chatElement(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function suggestionCard(suggestion) {
  const { clipId, before, changes, reason } = suggestion;
  const card = chatElement('article', '', 'shot-suggestion');
  const locate = chatElement('button', '查看对应分镜');
  const apply = chatElement('button', '应用到分镜', 'primary');
  const title = chatElement('strong', '');
  card.append(title, chatElement('p', reason));
  for (const [key, value] of Object.entries(changes)) {
    const line = chatElement('div', '', 'shot-change');
    const display = value => key === 'seconds' ? seconds(value) : value || '（空）';
    line.append(chatElement('strong', fieldLabels[key]), chatElement('del', display(before[key])), chatElement('ins', display(value)));
    card.append(line);
  }
  const actions = chatElement('div', '', 'actions');
  actions.append(locate, apply);
  card.append(actions);
  card.dataset.suggestion = clipId;
  locate.type = apply.type = 'button';
  locate.onclick = () => {
    const button = [...clipButtons()].find(item => item.dataset.clip === clipId);
    if (!button) return;
    selectFromStrip(clipId);
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    button.focus({ preventScroll: true });
  };
  apply.onclick = async () => {
    if (busy || suggestion.applied || apply.disabled) return;
    if (drafts.has(clipId)) {
      chatStatus.textContent = '这张分镜有未保存的修改。请返回设计检查保存状态，再检查这条建议。';
      return;
    }
    busy = apply.disabled = true;
    chatStatus.textContent = '';
    try {
      const result = await post(api + '/clips/' + clipId + '/apply-suggestion', { before, changes });
      project.clips = project.clips.map(clip => clip.id === clipId ? result.clip : clip);
      if (selected.id === clipId) select(clipId);
      suggestion.applied = true;
      apply.textContent = '已应用';
      drawStrip();
      chatStatus.textContent = '已保存分镜设计，可前往片段生成候选版。';
    } catch (error) {
      chatStatus.textContent = error.message;
    } finally {
      busy = false;
      apply.disabled = suggestion.applied;
    }
  };
  return card;
}

function labelSuggestions() {
  for (const card of chatLog.querySelectorAll('[data-suggestion]')) {
    const index = project.clips.findIndex(clip => clip.id === card.dataset.suggestion);
    card.querySelector('strong').textContent = index < 0 ? '分镜已移出' :
      '第 ' + String(index + 1).padStart(2, '0') + ' 镜 · ' + project.clips[index].title;
    for (const button of card.querySelectorAll('button')) {
      button.disabled = index < 0 || button.textContent === '已应用';
    }
  }
}

get('shot-chat-form').onsubmit = async event => {
  event.preventDefault();
  const mode = event.submitter?.id === 'discuss-cuts' ? 'cuts' : 'chat';
  const cuts = selectedCuts();
  const message = chatInput.value.trim() || (mode === 'cuts' ? '帮我看看这些镜头怎么接更顺。' : '');
  if (!message || busy || discussing || (mode === 'cuts' && !cuts.length)) return;
  const clipIds = project.clips.filter(clip => chatSelection.has(clip.id)).map(clip => clip.id);
  const scope = mode === 'cuts' ? '切点 ' + cuts.join('、') : clipIds.length ?
    '第 ' + project.clips.flatMap((clip, index) => chatSelection.has(clip.id) ? [index + 1] : []).join('、') + ' 镜' : '整片';
  const send = get('send-shot-chat');
  discussing = send.disabled = chatInput.readOnly = true;
  get('discuss-cuts').disabled = true;
  chatStatus.textContent = 'Codex 正在查看分镜设计…';
  const entry = chatElement('p', message, 'shot-chat-user');
  entry.prepend(chatElement('span', scope, 'chat-turn-scope'));
  chatLog.append(entry);
  chatLog.scrollTop = chatLog.scrollHeight;
  try {
    await saveDrafts({ retry: true });
    if (drafts.size) throw new Error('请返回分镜设计，保存修改后再发送。');
    const { reply, suggestions } = await post(api + '/discuss', { message, history: chatTurns.slice(-4), clipIds, mode });
    chatTurns.push({ role: 'user', text: message }, {
      role: 'assistant', text: reply + (suggestions.length ? '\n' + JSON.stringify(suggestions.map(({ clipId, changes }) => ({ clipId, changes }))) : ''),
    });
    currentSuggestions = suggestions;
    chatLog.append(chatElement('p', reply, 'shot-chat-reply'), ...suggestions.map(suggestionCard));
    labelSuggestions();
    highlightSuggestions();
    chatInput.value = '';
    chatStatus.textContent = '';
    chatLog.scrollTop = entry.offsetTop;
  } catch (error) {
    entry.remove();
    chatStatus.textContent = error.message;
  } finally {
    discussing = send.disabled = chatInput.readOnly = false;
    get('discuss-cuts').disabled = !selectedCuts().length;
  }
};

film.ontimeupdate = highlight;
get('edit-at-time').onclick = () => {
  const current = atTime();
  if (current) void openClip(current.id, Math.max(0,
    Math.min(Math.round(current.duration * 30) - 1, Math.floor((film.currentTime - current.start) * 30 + 0.001))));
};

const view = new URLSearchParams(location.search).get('view');
const showAssets = !projectId && ['assets', 'shots'].includes(view);
const showShots = showAssets && view === 'shots';
if (showAssets) {
  get('assets').hidden = false;
  get(showShots ? 'shot-tab' : 'character-tab').setAttribute('aria-current', 'page');
}
const characters = await import('./characters.js').catch(() => null);
get(showAssets ? 'shots-nav' : 'projects-nav').setAttribute('aria-current', 'page');
let references;
try {
  references = await import('./references.js');
} catch {
  get('pick-reference').disabled = true;
  get('reference').disabled = true;
  if (showShots) notice.textContent = '请重新启动本地镜头台服务以加载拆镜功能。';
}

if (showShots) await references?.openReferences();
else if (showAssets && characters) await characters.openCharacters();
else if (showAssets) {
  get('characters').hidden = false;
  get('create-role').hidden = true;
  get('role-status').textContent = '请重新启动本地镜头台服务以加载人物库。';
}
else await act(async () => {
  const data = await request(api);
  if (projectId) {
    data.clips = await readGeneration(data).catch(() => data.clips);

    project = data;
    get('project').hidden = false;
    get('project-title').textContent = project.title;
    showProjectAspect();
    if (project.portrait) {
      const url = '/media/projects/' + project.id + '/portrait';
      [project.portrait, ...(project.portraitViews || [])].forEach((_, index) => {
        const image = document.createElement('img');
        image.className = 'character-image';
        image.src = index ? url + '/' + index : url;
        image.alt = index ? '补充视角 ' + index : '本片主角主图';
        get('project-portraits').append(image);
      });
    }
    get('prompt-overview').open = new URLSearchParams(location.search).has('overview');
    get('project-idea').textContent = project.idea;
    select(project.clips.find(clip => clip.id === new URLSearchParams(location.search).get('clip'))?.id || project.clips[0].id);
    drawStrip();
    if (references) {
      void references.loadReferenceOptions()
        .then(() => references.selectReference(get('reference').value))
        .catch(() => { notice.textContent = '暂时无法读取参考素材。打开素材选择器可重试。'; });
    }
    setInterval(refreshGeneration, 2000);
    window.addEventListener('pageshow', event => { if (event.persisted) void refreshGeneration(); });
    document.addEventListener('visibilitychange', refreshGeneration);
    if (new URLSearchParams(location.search).has('edit')) {
      get('clip-title').focus();
    }
    await refreshFilm();
  } else {
    get('library').hidden = false;
    get('library-workspace').append(notice);
    showProjects(data.projects);
    void characters?.loadPicker();
    const savedRun = JSON.parse(sessionStorage.getItem(draftRunKey));
    if (savedRun) {
      for (const name of ['title', 'idea', 'count']) get(name).value = savedRun[name];
      if (savedRun.aspect) createForm.elements.aspect.value = savedRun.aspect;
      void startDraft(savedRun, savedRun);
    }
  }
});
