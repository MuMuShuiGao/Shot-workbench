import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readInput, readPortrait } from './projects.mjs';

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

export async function createCharacters({ storage, json }) {
  const directory = join(storage, 'characters');
  const index = join(directory, 'characters.json');
  await mkdir(directory, { recursive: true });
  let roles = await readFile(index, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const file = photo => join(directory, photo.id + '.' + photo.ext);
  const find = id => roles.find(role => role.id === id);

  function save(role) {
    const next = find(role.id) ? roles.map(item => item.id === role.id ? role : item) : [...roles, role];
    writeFileSync(index + '.tmp', JSON.stringify(next, null, 2));
    renameSync(index + '.tmp', index);
    roles = next;
  }

  function selection(input) {
    const role = find(input.id);
    if (!role) fail(404, '找不到角色，请重新选择。');
    const ids = input.photos;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 4 || new Set(ids).size !== ids.length) {
      fail(400, '请选择一张主图及最多三张补充视角。');
    }
    return ids.map(id => {
      const photo = role.photos.find(item => item.id === id);
      if (!photo) fail(404, '所选照片已移除，请重新选择。');
      return { ext: photo.ext, bytes: readFileSync(file(photo)) };
    });
  }

  async function route(req, res, url) {
    const [surface, , id, photoId] = url.pathname.split('/').filter(Boolean);
    const role = find(id);
    if (req.method === 'GET' && surface === 'api' && !id) return json(res, 200, { roles });
    if (req.method === 'GET' && surface === 'media' && photoId) {
      const photo = role?.photos.find(item => item.id === photoId);
      if (!photo) fail(404, '找不到照片。');
      const bytes = await readFile(file(photo));
      res.writeHead(200, {
        'Content-Type': photo.ext === 'png' ? 'image/png' : 'image/jpeg',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      });
      return res.end(bytes);
    }
    if (req.method !== 'POST' || surface !== 'api' || photoId) fail(404, '找不到这个地址。');
    const input = await readInput(req, 43 * 1024 * 1024);
    const previous = find(id);
    if (id && !previous) fail(404, '找不到角色。');
    const name = typeof input.name === 'string' ? input.name.trim() : previous?.name;
    if (!name || name.length > 100) fail(400, '请填写 100 字以内的角色名称。');
    const photos = [...(previous?.photos || [])];
    const uploads = input.uploads ?? [];
    if (!Array.isArray(uploads) || uploads.length > 8) fail(400, '一次最多导入 8 张照片。');
    const additions = uploads.map(upload => ({
      ...readPortrait(upload?.data),
      id: randomUUID(),
      label: typeof upload?.label === 'string' ? upload.label.trim().slice(0, 100) : '',
    }));
    const removed = photos.find(photo => photo.id === input.remove);
    if (removed) photos.splice(photos.indexOf(removed), 1);
    photos.push(...additions.map(({ bytes, ...photo }) => photo));
    if (input.cover && !photos.some(photo => photo.id === input.cover)) fail(400, '请选择角色内的照片作为默认主图。');
    const cover = input.cover || (photos.some(photo => photo.id === previous?.cover) ? previous.cover : photos[0]?.id);
    const next = { id: previous?.id || randomUUID(), name, cover, photos };

    const written = [];
    try {
      for (const photo of additions) {
        written.push(file(photo));
        writeFileSync(file(photo), photo.bytes);
      }
      save(next);
    } catch (error) {
      for (const path of written) {
        try { unlinkSync(path); } catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT') console.error(cleanupError);
        }
      }
      throw error;
    }
    if (removed) {
      try { unlinkSync(file(removed)); } catch (error) {
        if (error.code !== 'ENOENT') console.error(error);
      }
    }
    return json(res, previous ? 200 : 201, next);
  }
  return { route, selection };
}
