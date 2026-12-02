import { spawn } from 'node:child_process';
import { existsSync, createReadStream } from 'node:fs';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { createProjectRoutes } from './projects.mjs';
import { createReferences } from './references.mjs';
import { createCharacters } from './characters.mjs';

const root = import.meta.dirname;
const source = resolve(process.env.SHOT_SOURCE || join(root, '../motion-works/works/claude-doll-sample'));
const storage = resolve(process.env.SHOT_STORAGE || join(root, '.workbench'));
const original = join(source, 'claude-doll.mp4');
const port = Number(process.env.SHOT_PORT || 4318);
const home = 'http://127.0.0.1:' + port;
const require = createRequire(import.meta.url);
const publicFiles = new Map([
  ['/', ['projects.html', 'text/html; charset=utf-8']],
  ['/clip', ['index.html', 'text/html; charset=utf-8']],
  ['/projects.js', ['projects.js', 'text/javascript; charset=utf-8']],
  ['/characters.js', ['characters.js', 'text/javascript; charset=utf-8']],
  ['/references.js', ['references.js', 'text/javascript; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
]);

await mkdir(storage, { recursive: true });

function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function log(task, message) {
  if (message) task.log = [...task.log, String(message).trim().slice(-2500)].slice(-30);
}

function execute(file, args, { cwd, env = process.env, input, onLine, onErrorLine, signal } = {}) {
  return new Promise((fulfill, reject) => {
    const child = spawn(file, args, { cwd, env, signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const output = createInterface({ input: child.stdout });
    const errors = createInterface({ input: child.stderr });
    output.on('line', line => onLine?.(line));
    errors.on('line', line => onErrorLine?.(line));
    child.on('error', error => { if (error.name !== 'AbortError') reject(error); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('close', code => {
      if (signal?.aborted) reject(signal.reason);
      else if (code === 0) fulfill();
      else reject(new Error(file + ' 退出，代码 ' + code));
    });
  });
}

async function revise(task, projectClip) {
  const revisionDir = join(projectClip.directory, task.id);
  const cwd = join(revisionDir, 'shot');
  const base = projectClip.base || source;
  await mkdir(revisionDir, { recursive: true });
  await cp(base, cwd, {
    recursive: true,
    filter: path => !/^clip-photo\.(png|jpg)$/.test(basename(path)) && !['node_modules', '.git', 'claude-doll.mp4', 'claude-doll-source.zip', 'reference.mp4'].includes(basename(path)),
  });

  const format = projectClip.format;
  const scenePath = join(cwd, 'scene.js');
  if (format && existsSync(scenePath)) {
    // The bundled scene uses these constants for both the drawing buffer and camera.
    const scene = await readFile(scenePath, 'utf8');
    const configured = scene.replace(/^(const WIDTH = )\d+(;\r?\nconst HEIGHT = )\d+(;)$/m,
      (_, width, height, end) => width + format.width + height + format.height + end);
    if (configured !== scene) await writeFile(scenePath, configured);
  }

  const instruction = [
    '你在镜头台的 Three.js 单镜头工作副本中。根据用户意见修改镜头源码，主要入口是 scene.js。',
    projectClip.instruction,
    ...(projectClip.portraits.length ? ['前' + projectClip.portraits.length + '张图是项目角色参考，第一张为主图。以主图为准，结合其他角度保持轮廓、颜色、五官和肢体比例跨镜一致。'] : []),
    ...(projectClip.photo ? ['最后一张图是本镜专用参考照片，依照分镜描述使用其中的人物、物件或场景。'] : []),
    ...(projectClip.reference ? ['用 FFmpeg 从工作副本的 reference.mp4 抽帧查看，参考运动和节奏，并按项目画幅重新构图。'] : []),
    '当前画面是第 ' + task.frame + ' 帧（0 起算，30 fps）。',
    '用户意见：' + task.note,
    ...(format ? [
      '成片画幅固定为 ' + format.aspect + '，实际渲染尺寸为 ' + format.width + ' × ' + format.height + ' 像素。',
      '设置渲染画布和相机投影为目标尺寸，按该画幅调整取景、人物及道具位置，保持关键动作入画。输出直接渲染的目标画幅。',
    ] : []),
    '实际写入所需源码修改。保留现有渲染入口，工作台随后执行它。检查修改并用中文简述结果。',
  ].join('\n');

  task.status = 'editing';
  const images = projectClip.portraits.map(path => join(cwd, basename(path)));
  for (const [index, image] of images.entries()) await cp(projectClip.portraits[index], image);
  if (projectClip.photo) {
    const photo = join(cwd, projectClip.photo.endsWith('.png') ? 'clip-photo.png' : 'clip-photo.jpg');
    await cp(projectClip.photo, photo);
    images.push(photo);
  }
  if (projectClip.reference) await cp(projectClip.reference, join(cwd, 'reference.mp4'));
  log(task, 'Codex 正在检查并修改镜头源码。');
  let lastCliError = '';
  try {
    await execute(process.env.SHOT_CODEX || 'codex', [
      'exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-C', cwd,
      ...images.flatMap(image => ['--image', image]), '-',
    ], {
      cwd, input: instruction,
      onLine(line) {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        const item = event.item;
        if (event.type === 'item.completed' && item?.type === 'agent_message') log(task, item.text);
        if (event.type === 'item.completed' && item?.type === 'file_change') {
          log(task, (item.changes || []).map(change => basename(change.path)).join('、'));
        }
        if (event.type === 'turn.failed' || event.type === 'error') {
          lastCliError = event.error?.message || event.message || '';
          log(task, lastCliError);
        }
      },
      onErrorLine(line) {
        if (line && !/\b(TRACE|DEBUG|INFO|WARN)\b/.test(line)) log(task, line);
      },
    });
  } catch (error) {
    throw new Error(lastCliError || error.message, { cause: error });
  }

  task.status = 'rendering';
  log(task, '正在渲染修改后的 MP4。');
  const artifact = join(revisionDir, 'preview.mp4');
  const browser = process.env.DOLL_CHROME || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find(existsSync);
  if (!browser) throw new Error('设置 DOLL_CHROME 为本机 Chrome 或 Edge 的可执行文件路径。');
  await execute(process.execPath, ['render.mjs', artifact], {
    cwd, env: { ...process.env, DOLL_CHROME: browser, DOLL_PUPPETEER: require.resolve('puppeteer-core') },
    onLine: line => { if (line.startsWith('Rendered ')) log(task, line); },
    onErrorLine: line => log(task, line),
  });
  if ((await stat(artifact)).size === 0) throw new Error('渲染输出为空。');
  if (format) {
    let size = '';
    await execute(process.env.SHOT_FFPROBE || 'ffprobe', [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
      '-of', 'csv=p=0:s=x', artifact,
    ], { onLine: line => { size = line.trim(); } });
    if (size !== format.width + 'x' + format.height) {
      throw new Error('渲染画幅不符，目标为 ' + format.width + ' × ' + format.height + '。请重试生成。');
    }
  }

  await projectClip.complete(task, artifact);
  task.status = 'done';
  log(task, '候选版已就绪。');
}

async function video(req, res, path, download, name = 'shot-preview.mp4') {
  const { size } = await stat(path);
  const headers = {
    'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
    ...(download ? { 'Content-Disposition': 'attachment; filename="' + name + '"' } : {}),
  };
  let start = 0;
  let end = size - 1;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match && match[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    } else {
      start = size;
    }
    if (start >= size || end < start) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      return;
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(path, { start, end });
  res.on('close', () => stream.destroy());
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

const references = await createReferences({ storage, execute, json, video });
const characters = await createCharacters({ storage, json });
const projects = await createProjectRoutes({ storage, original, source, json, execute, revise, video, log, references, characters });

async function route(req, res) {
  if (req.headers.host !== '127.0.0.1:' + port && req.headers.host !== 'localhost:' + port) {
    return json(res, 403, { error: '请通过本机工作台访问。' });
  }
  const url = new URL(req.url, home);
  const path = url.pathname;
  if (path.startsWith('/api/references') || path.startsWith('/media/references/')) {
    if (req.method === 'POST' && ![home, 'http://localhost:' + port].includes(req.headers.origin)) {
      return json(res, 403, { error: '请在工作台页面提交。' });
    }
    return references.route(req, res, url);
  }
  const characterRoute = path === '/api/characters' || /^\/(api|media)\/characters\//.test(path);
  if (characterRoute || path.startsWith('/api/projects') || path.startsWith('/media/projects/')) {
    if (req.method === 'POST' && (![home, 'http://localhost:' + port].includes(req.headers.origin) ||
      !/^application\/json\b/.test(req.headers['content-type'] || ''))) {
      return json(res, 403, { error: '请在工作台页面提交。' });
    }
    return (characterRoute ? characters.route : projects)(req, res, url);
  }
  if (req.method === 'GET' && publicFiles.has(path)) {
    const [file, mime] = publicFiles.get(path);
    const body = await readFile(join(root, 'public', file));
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    return res.end(body);
  }
  if (['GET', 'HEAD'].includes(req.method) && path === '/media/original') {
    return video(req, res, original, false);
  }
  return json(res, 404, { error: '找不到这个地址。' });
}

createServer((req, res) => {
  route(req, res).catch(error => {
    if (!res.headersSent) json(res, error.statusCode || (error.code === 'ENOENT' ? 404 : 500), { error: error.message });
    else res.destroy();
  });
}).listen(port, '127.0.0.1', () => console.log('镜头台 ' + home));
