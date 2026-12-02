const get = id => document.getElementById(id);
const photoUrl = (role, photo) => '/media/characters/' + role.id + '/' + photo.id;

async function request(id = '', data) {
  const response = await fetch('/api/characters' + (id ? '/' + id : ''), data ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  } : undefined);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function thumbnail(role, photo) {
  const image = element('img', '', 'asset-thumb');
  image.src = photoUrl(role, photo);
  image.alt = photo.label || role.name;
  image.loading = 'lazy';
  return image;
}

export function uploadData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ data: reader.result, label: file.name });
    reader.onerror = () => reject(new Error('无法读取照片，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

export async function openCharacters() {
  get('characters').hidden = false;
  const form = get('create-role');
  const status = get('role-status');
  const list = get('role-list');
  const detail = get('role-detail');
  const picker = get('role-photos');
  const gallery = get('role-gallery');
  let roles = [];
  let selected;
  let busy = false;

  async function act(action, message) {
    if (busy) return;
    busy = true;
    form.inert = list.inert = detail.inert = true;
    status.textContent = '正在保存…';
    try {
      await action();
      status.textContent = message;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      form.inert = list.inert = detail.inert = false;
    }
  }

  function draw() {
    const cards = roles.map(role => {
      const card = element('button', '', 'asset-card');
      card.type = 'button';
      card.setAttribute('aria-pressed', String(role.id === selected?.id));
      const cover = role.photos.find(photo => photo.id === role.cover);
      if (cover) card.append(thumbnail(role, cover));
      else card.append(element('span', '暂无照片', 'asset-thumb asset-placeholder'));
      card.append(element('strong', role.name), element('small', role.photos.length + ' 张照片'));
      card.onclick = () => {
        selected = role;
        draw();
        get('role-title').focus();
      };
      return card;
    });
    list.replaceChildren(...(cards.length ? cards : [element('p', '创建角色后，就可以导入不同视角的照片。')]));
    detail.hidden = !selected;
    if (!selected) return;
    get('role-title').textContent = selected.name;
    get('role-title').tabIndex = -1;
    gallery.replaceChildren(...selected.photos.map(photo => {
      const tile = element('div', '', 'asset-card');
      const main = photo.id === selected.cover;
      const cover = element('button', main ? '默认主图' : '设为主图');
      cover.disabled = main;
      cover.onclick = () => edit({ cover: photo.id }, '已设置默认主图。');
      const remove = element('button', '移除');
      remove.setAttribute('aria-label', '移除照片 ' + (photo.label || ''));
      remove.onclick = () => {
        if (confirm('移除这张照片？已创建的项目仍可使用保存的副本。')) {
          void edit({ remove: photo.id }, '已移除照片。');
        }
      };
      tile.append(thumbnail(selected, photo), element('small', photo.label), cover, remove);
      return tile;
    }));
  }

  function refreshRole(role) {
    const index = roles.findIndex(item => item.id === role.id);
    if (index < 0) roles.push(role);
    else roles[index] = role;
    selected = role;
    draw();
  }

  function edit(data, message) {
    return act(async () => refreshRole(await request(selected.id, data)), message);
  }

  form.onsubmit = event => {
    event.preventDefault();
    void act(async () => {
      refreshRole(await request('', { name: get('role-name').value }));
      form.reset();
    }, '角色已创建，可以导入照片。').then(() => { if (selected) picker.focus(); });
  };
  picker.onchange = () => {
    const files = [...picker.files];
    if (!files.length) return;
    picker.value = '';
    if (files.length > 8 || files.some(file => !['image/png', 'image/jpeg'].includes(file.type) || file.size > 4 * 1024 * 1024)) {
      status.textContent = '每次请选择最多 8 张 JPEG 或 PNG，每张不超过 4 MB。';
      return;
    }
    void act(async () => {
      const uploads = await Promise.all(files.map(uploadData));
      refreshRole(await request(selected.id, { uploads }));
    }, '已导入 ' + files.length + ' 张照片。');
  };
  form.inert = true;
  try { ({ roles } = await request()); }
  catch (error) { status.textContent = error.message; }
  finally { form.inert = false; }
  draw();
}

export async function loadPicker() {
  const picker = get('project-role');
  const pictures = get('project-role-photos');
  const status = get('project-role-status');
  const upload = get('portrait-drop');
  const localInput = get('portrait-input');
  let roles;
  try { ({ roles } = await request()); }
  catch { return; }
  roles = roles.filter(role => role.photos.length);
  if (!roles.length) return;

  picker.replaceChildren(new Option('选择角色', ''), ...roles.map(role => new Option(role.name, role.id)));
  get('character-picker').hidden = false;
  picker.onchange = () => {
    const role = roles.find(item => item.id === picker.value);
    upload.hidden = Boolean(role);
    pictures.hidden = !role;
    localInput.disabled = Boolean(role);
    const clear = get('clear-portrait');
    if (role && localInput.files.length) {
      localInput.value = '';
      localInput.dispatchEvent(new Event('change'));
    }
    clear.hidden = !localInput.files.length;
    status.textContent = '';
    pictures.replaceChildren(pictures.querySelector('legend'));
    if (!role) return;
    pictures.append(...role.photos.map((photo, index) => {
      const tile = element('div', '', 'asset-card');
      const main = element('input');
      main.type = 'radio';
      main.name = 'main-photo';
      main.value = photo.id;
      main.checked = photo.id === role.cover;
      const extra = element('input');
      extra.type = 'checkbox';
      extra.value = photo.id;
      const mainLabel = element('label');
      const extraLabel = element('label');
      const caption = photo.label || '照片 ' + (index + 1);
      mainLabel.append(main, ' 主图');
      extraLabel.append(extra, ' 补充视角');
      main.setAttribute('aria-label', caption + '作为主图');
      extra.setAttribute('aria-label', caption + '作为补充视角');
      tile.append(thumbnail(role, photo), element('small', caption), mainLabel, extraLabel);
      return tile;
    }));
    function sync() {
      const main = pictures.querySelector('input[type=radio]:checked').value;
      const extras = [...pictures.querySelectorAll('input[type=checkbox]')];
      const mainExtra = extras.find(extra => extra.value === main);
      mainExtra.checked = false;
      const count = extras.filter(extra => extra.checked).length;
      for (const extra of extras) extra.disabled = extra === mainExtra || (!extra.checked && count >= 3);
      status.textContent = '已选 1 张主图和 ' + count + ' 张补充视角。';
    }
    pictures.onchange = sync;
    sync();
  };
}

export function selection() {
  const id = get('project-role').value;
  if (!id) return;
  const pictures = get('project-role-photos');
  const main = pictures.querySelector('input[type=radio]:checked');
  return { id, photos: [main.value, ...Array.from(pictures.querySelectorAll('input[type=checkbox]:checked'), input => input.value)] };
}
