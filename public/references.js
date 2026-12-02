const get = id => document.getElementById(id);
const media = (id, ext) => '/media/references/' + id + '.' + ext;
const time = t => {
  const centiseconds = Math.round(t * 100);
  return Math.floor(centiseconds / 6000) + ':' + ((centiseconds % 6000) / 100).toFixed(2).padStart(5, '0');
};
const label = n => '镜头 ' + String(n + 1).padStart(2, '0');
const post = body => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function request(path = '', options) {
  const response = await fetch('/api/references' + path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function allShots(data) {
  return data.imports.flatMap(batch => batch.shots.map((shot, n) => ({
    ...shot, title: shot.title || label(n), source: batch.name, batch: batch.id,
    nextPending: batch.shots[n + 1]?.review === 'pending',
  })));
}

const referenceShots = new Map();
const picker = get('reference-picker');

export async function loadReferenceOptions() {
  const data = await request();
  referenceShots.clear();
  for (const shot of allShots(data)) {
    if (data.saved.includes(shot.id) || data.removed?.includes(shot.id)) {
      referenceShots.set(shot.id, { ...shot, available: data.saved.includes(shot.id) });
    }
  }
}

export function selectReference(id) {
  const video = get('design-reference');
  get('reference').value = id;
  const shot = referenceShots.get(id);
  video.hidden = !id;
  const caption = get('reference-caption');
  caption.hidden = !id;
  caption.textContent = shot ? shot.title + ' · ' + shot.source + (shot.available ? '' : '（已从素材库删除）') : '';
  get('pick-reference').textContent = id ? '更换视频' : '从素材库选视频';
  get('clear-reference').hidden = !id;
  if (video.dataset.shot === id) return;
  video.dataset.shot = id;
  video.pause();
  if (id) {
    video.poster = media(id, 'jpg');
    video.src = media(id, 'mp4');
  } else {
    video.removeAttribute('poster');
    video.removeAttribute('src');
    video.load();
  }
}

function applyReference(id) {
  selectReference(id);
  get('reference').dispatchEvent(new Event('input', { bubbles: true }));
}

get('clear-reference').onclick = () => applyReference('');
get('close-picker').onclick = () => picker.close();
picker.onclose = () => get('reference-choices').replaceChildren();
get('pick-reference').onclick = async () => {
  const choices = get('reference-choices');
  choices.textContent = '正在读取素材…';
  get('design-reference').pause();
  picker.showModal();
  try { await loadReferenceOptions(); }
  catch { choices.textContent = '读取素材失败，请关闭后重试。'; return; }
  if (!picker.open) return;
  choices.replaceChildren();
  for (const shot of referenceShots.values()) {
    if (!shot.available) continue;
    const card = document.createElement('article');
    const player = document.createElement('video');
    player.controls = player.playsInline = true;
    player.preload = 'none';
    player.poster = media(shot.id, 'jpg');
    player.src = media(shot.id, 'mp4');
    player.setAttribute('aria-label', '试看' + shot.title);
    player.onplay = () => choices.querySelectorAll('video').forEach(other => {
      if (other !== player) other.pause();
    });
    const title = document.createElement('strong');
    title.textContent = shot.title;
    const detail = document.createElement('small');
    detail.textContent = shot.source + ' · ' + (shot.end - shot.start).toFixed(2) + ' 秒';
    const choose = document.createElement('button');
    choose.type = 'button';
    choose.textContent = shot.id === get('reference').value ? '当前已选' : '用这一段';
    choose.onclick = () => { applyReference(shot.id); picker.close(); };
    card.append(player, title, detail, choose);
    choices.append(card);
  }
  if (!choices.childElementCount) choices.textContent = '暂无已保存的片段。导入视频并审核片段后，重新打开这里即可选用。';
};

export async function openReferences() {
  get('references').hidden = false;
  const history = get('import-history');
  const status = get('ref-status');
  const picker = get('reference-file');
  const player = get('ref-video');
  const editor = get('ref-editor');
  const remove = get('remove-ref');
  const dialog = get('delete-reference-dialog');
  const cancelDelete = get('cancel-delete-reference');
  const confirmDelete = get('confirm-delete-reference');
  const deleteError = get('delete-reference-error');
  let deleteTarget;
  const tools = get('ref-recut');
  const list = get('ref-shots');
  const search = get('ref-search');
  let data, selected, savedOnly = true, busy = false, listKey = '', revision = 0;

  const metadata = () => ({
    title: get('ref-name').value,
    description: get('ref-description').value,
    type: get('ref-type').value,
    camera: get('ref-camera').value,
  });

  const reviewFields = ['ref-name', 'ref-description', 'ref-type', 'ref-camera', 'ref-start', 'ref-end', 'ref-cut'];
  const reviewKey = id => 'reference-review-draft:' + id;

  function rememberReview(event) {
    if (!selected || savedOnly || !reviewFields.includes(event.target.id)) return;
    const fields = Object.fromEntries(reviewFields.map(id => [id, get(id).value]));
    sessionStorage.setItem(reviewKey(selected.id), JSON.stringify(fields));
  }

  editor.addEventListener('input', rememberReview);

  function select(shot) {
    selected = shot;
    if (!savedOnly) {
      localStorage.setItem('reference-review-batch', shot.batch);
      localStorage.setItem('reference-review:' + shot.batch, shot.id);
    }
    const pending = shot.review === 'pending' && !savedOnly;
    player.src = media(shot.id, 'mp4');
    player.poster = media(shot.id, 'jpg');
    player.loop = pending;
    get('ref-title').textContent = shot.title;
    get('ref-time').textContent = time(shot.start) + ' – ' + time(shot.end);
    get('download-ref').href = player.src + '?download';
    get('ref-readout').textContent = pending ? '' : [shot.type, shot.description, shot.camera].filter(Boolean).join(' · ');
    get('save-legacy-ref').hidden = Boolean(shot.review) || savedOnly || data.saved.includes(shot.id);
    remove.hidden = !savedOnly;
    editor.hidden = !pending;
    tools.open = false;
    get('ref-name').value = shot.title;
    get('ref-description').value = shot.needsAnnotation ? '' : shot.description || '';
    get('ref-type').value = shot.type || '待确认';
    get('ref-camera').value = shot.camera || '';
    get('ref-start').value = shot.start;
    get('ref-end').value = shot.end;
    get('ref-cut').value = ((shot.start + shot.end) / 2).toFixed(3);
    if (pending) {
      const draft = JSON.parse(sessionStorage.getItem(reviewKey(shot.id)));
      if (draft) for (const id of reviewFields) get(id).value = draft[id];
    }
    get('merge-ref').disabled = !shot.nextPending;
    for (const button of list.children) button.setAttribute('aria-pressed', String(button.dataset.id === shot.id));
  }

  function draw(preferred) {
    const batch = data.imports.find(item => item.id === history.value);
    const query = search.value.trim().toLowerCase();
    const shots = allShots(data).filter(shot => savedOnly
      ? data.saved.includes(shot.id) && [shot.title, shot.type, shot.description, shot.camera, shot.source]
        .some(value => value?.toLowerCase().includes(query))
      : shot.batch === batch?.id && (!shot.review || shot.review === 'pending') && !data.removed?.includes(shot.id));
    get('split-tab').setAttribute('aria-pressed', String(!savedOnly));
    get('saved-tab').setAttribute('aria-pressed', String(savedOnly));
    history.hidden = savedOnly || !data.imports.length;
    get('ref-search-box').hidden = !savedOnly;
    get('ref-workspace').hidden = !shots.length;
    get('ref-empty').hidden = Boolean(shots.length);
    get('ref-empty').textContent = savedOnly
      ? (query ? '没有匹配的素材。' : '通过审核的片段会显示在这里。')
      : (batch ? '这批视频目前没有待审核片段。' : '导入视频后，候选动作片段会出现在这里。');
    get('ref-list-title').textContent = savedOnly ? '已保存素材' : batch?.status ? '待审核片段' : '历史拆镜';
    get('ref-count').textContent = shots.length + ' 段';
    get('retry-ref').hidden = savedOnly || batch?.status !== 'failed';
    const progress = get('ref-progress');
    progress.hidden = savedOnly || !batch?.status;
    if (!progress.hidden) {
      const phase = {
        queued: '排队中',
        processing: batch.cuts ? '识别动作 ' + batch.processed + ' / ' + (batch.cuts.length - 1) + ' 镜' : '正在检测画面切点',
        ready: '分析完成',
        failed: batch.error,
      }[batch.status];
      const finished = batch.shots.filter(shot => shot.review !== 'pending').length;
      progress.textContent = phase + ' · 已审核 ' + finished + ' 段';
    }

    const key = JSON.stringify([savedOnly, shots.map(shot => [shot.id, shot.title, shot.type])]);
    const changed = key !== listKey;
    if (changed) {
      listKey = key;
      list.replaceChildren(...shots.map(shot => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.id = shot.id;
        const img = document.createElement('img');
        img.src = media(shot.id, 'jpg');
        img.alt = '';
        img.loading = 'lazy';
        const title = document.createElement('strong');
        title.textContent = shot.title;
        const detail = document.createElement('small');
        detail.textContent = shot.type || (savedOnly ? shot.source : time(shot.start));
        const length = document.createElement('span');
        length.textContent = (shot.end - shot.start).toFixed(2) + ' 秒';
        button.append(img, title, detail, length);
        button.onclick = () => { if (!busy) select(shot); };
        return button;
      }));
    }
    const remembered = !savedOnly && batch && localStorage.getItem('reference-review:' + batch.id);
    const next = shots.find(shot => shot.id === preferred) || shots.find(shot => shot.id === selected?.id) ||
      shots.find(shot => shot.id === remembered) || shots[0];
    if (next) {
      if (next.id !== selected?.id) select(next);
      else {
        selected = next;
        get('merge-ref').disabled = !next.nextPending;
        if (changed) for (const button of list.children) button.setAttribute('aria-pressed', String(button.dataset.id === next.id));
      }
    } else if (player.hasAttribute('src')) {
      selected = null;
      player.removeAttribute('src');
      player.load();
    }
  }

  async function refresh(batchId = history.value, preferred, polling = false) {
    const before = revision;
    const latest = await request();
    if (polling && (busy || revision !== before)) return;
    if (!data) get('ref-type').replaceChildren(...latest.types.map(type => new Option(type, type)));
    data = latest;
    const activeBatch = (polling ? history.value : batchId) || localStorage.getItem('reference-review-batch');
    const completedDigests = new Set(data.imports.filter(batch => batch.status === 'ready' && batch.digest)
      .map(batch => batch.digest));
    const historyBatches = data.imports.filter(batch => batch.status || !completedDigests.has(batch.digest));
    const ids = historyBatches.map(batch => batch.id).join(',');
    if (history.dataset.ids !== ids) {
      history.dataset.ids = ids;
      history.replaceChildren(...historyBatches.map(batch => new Option(batch.name, batch.id)));
    }
    if (historyBatches.some(batch => batch.id === activeBatch)) history.value = activeBatch;
    draw(preferred);
  }

  async function perform(run) {
    if (busy) return;
    busy = true;
    revision++;
    const controls = [editor, history, remove, get('split-tab'), get('saved-tab')];
    for (const control of controls) control.disabled = true;
    get('import-video').disabled = true;
    status.textContent = '';
    try { await run(); }
    catch (error) { status.textContent = error.message; }
    finally {
      busy = false;
      for (const control of controls) control.disabled = false;
      get('import-video').disabled = false;
    }
  }

  function nextPending() {
    const batch = data.imports.find(item => item.id === selected.batch);
    return batch.shots.slice(batch.shots.findIndex(shot => shot.id === selected.id) + 1)
      .find(shot => shot.review === 'pending')?.id;
  }

  function enterReview() {
    if (!savedOnly) return;
    selected = null;
    savedOnly = false;
  }

  get('import-video').onclick = () => picker.click();
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    if (file.size > 256 * 1024 * 1024) { status.textContent = '请选择 256 MB 以内的视频。'; return; }
    void perform(async () => {
      status.textContent = '正在上传视频…';
      const batch = await request('/import?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
      enterReview();
      await refresh(batch.id);
      status.textContent = '上传完成，可以离开页面。处理完成的片段会进入待审核列表。';
    });
  };
  history.onchange = () => { if (data) draw(); };
  search.oninput = () => { if (data) draw(); };
  get('split-tab').onclick = () => { enterReview(); if (data) draw(); };
  get('saved-tab').onclick = () => {
    if (!savedOnly) selected = null;
    savedOnly = true;
    if (data) draw();
  };
  get('retry-ref').onclick = () => perform(async () => {
    const id = history.value;
    await request('/' + id + '/retry', post());
    await refresh(id);
  });
  get('save-legacy-ref').onclick = () => perform(async () => {
    await request('/' + selected.id + '/save', post());
    get('save-legacy-ref').hidden = true;
    await refresh();
    status.textContent = '已保存，可在项目中选用。';
  });

  remove.onclick = () => {
    if (busy || !selected || !savedOnly) return;
    deleteTarget = selected;
    get('delete-reference-title').textContent = '删除素材「' + deleteTarget.title + '」？';
    deleteError.textContent = '';
    dialog.showModal();
  };
  cancelDelete.onclick = () => dialog.close();
  dialog.oncancel = event => { if (confirmDelete.disabled) event.preventDefault(); };
  get('delete-reference-form').onsubmit = event => {
    event.preventDefault();
    if (busy) return;
    const shot = deleteTarget;
    void perform(async () => {
      confirmDelete.disabled = cancelDelete.disabled = true;
      deleteError.textContent = '';
      try {
        await request('/' + shot.id + '/remove', post({ confirm: shot.id }));
        data = { ...data, saved: data.saved.filter(id => id !== shot.id), removed: [...(data.removed || []), shot.id] };
        draw();
        dialog.close();
        status.textContent = '已删除「' + shot.title + '」。';
        (list.querySelector('[aria-pressed="true"]') || search).focus();
      } catch (error) {
        deleteError.textContent = error.message;
        cancelDelete.disabled = false;
        cancelDelete.focus();
      } finally {
        confirmDelete.disabled = cancelDelete.disabled = false;
      }
    });
  };

  function validAnnotation() {
    return ['ref-name', 'ref-description', 'ref-type'].every(id => get(id).reportValidity());
  }
  function review(action) {
    if (action !== 'discard' && !validAnnotation()) return;
    return perform(async () => {
      const id = selected.id;
      const batch = selected.batch;
      const next = nextPending();
      await request('/' + id + '/review', post({ ...metadata(), action }));
      sessionStorage.removeItem(reviewKey(id));
      if (action === 'draft') selected = null;
      await refresh(batch, action === 'draft' ? id : next);
      status.textContent = { approve: '已入库。', discard: '已舍弃。', draft: '已保存标注，片段仍待审核。' }[action];
    });
  }
  get('save-ref').onclick = () => review('approve');
  get('draft-ref').onclick = () => review('draft');
  get('later-ref').onclick = () => {
    if (!busy) draw(nextPending() || allShots(data).find(shot => shot.batch === selected.batch && shot.review === 'pending')?.id);
  };
  get('discard-ref').onclick = () => review('discard');

  function recut(action, bounds) {
    return perform(async () => {
      const fields = metadata();
      if (!fields.description.trim()) fields.description = selected.description;
      const shot = selected;
      const { id } = await request('/' + shot.id + '/recut', post({ ...fields, action, ...bounds }));
      sessionStorage.removeItem(reviewKey(shot.id));
      await refresh(shot.batch, id);
      status.textContent = '已更新片段，请播放确认。';
    });
  }
  get('trim-ref').onclick = () => recut('trim', { start: get('ref-start').valueAsNumber, end: get('ref-end').valueAsNumber });
  get('cut-ref').onclick = () => recut('split', { at: get('ref-cut').valueAsNumber });
  get('merge-ref').onclick = () => recut('merge');
  get('use-ref-playhead').onclick = () => {
    get('ref-cut').value = (selected.start + player.currentTime).toFixed(3);
    get('ref-cut').dispatchEvent(new Event('input', { bubbles: true }));
  };

  async function poll() {
    if (!busy && !document.hidden) {
      try { await refresh(undefined, undefined, true); }
      catch (error) { if (!data) status.textContent = error.message; }
    }
    setTimeout(poll, 2500);
  }

  await poll();
}
