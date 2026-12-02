import { createHash, randomUUID } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';

const FPS = 30;
const MAX_CLIPS = 20;
const DRAFT_LIFETIME = 15 * 60_000;
const legacyAspect = '16:9';
const formats = new Map([
  ['9:16', { width: 1080, height: 1920 }],
  ['3:4', { width: 1080, height: 1440 }],
  ['16:9', { width: 1280, height: 720 }],
]);
const projectAspect = project => project.aspect ?? legacyAspect;
const aspectLocked = project => Boolean(project.aspectLocked ||
  project.clips.some(clip => clip.versions.length) ||
  project.removedClips?.some(({ clip }) => clip.versions.length));
const fields = ['title', 'purpose', 'opening', 'ending'];
const running = new Set(['queued', 'editing', 'rendering']);
const projectIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function fail(code, message) {
  throw Object.assign(new Error(message), { statusCode: code });
}

function requireAspect(value) {
  if (!formats.has(value)) fail(400, '请选择 9:16、3:4 或 16:9。');
  return value;
}

export async function readInput(req, limit = 24000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, '请求内容过长。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}; }
  catch { fail(400, '请求格式有误。'); }
}

function clipDesign(input) {
  const frames = Math.round(Number(input.seconds) * FPS);
  if (!Number.isFinite(frames) || frames < FPS / 2 || frames > FPS * 30) {
    fail(400, '片段时长须在 0.5 到 30 秒之间。');
  }
  return { ...Object.fromEntries(fields.map(field => [field, clean(input[field], 500)])), frames };
}

function newClip(design) {
  return { id: randomUUID(), ...design, versions: [], adopted: null };
}

function findProject(projects, id) {
  const project = projects.find(item => item.id === id);
  if (!project) fail(404, '找不到项目。');
  return project;
}

function projectInput(input, drafting, characters) {
  const count = Number(input.count);
  const title = clean(input.title, 100);
  const idea = clean(input.idea, 2000);
  if (!title || !Number.isInteger(count) || count < 1 || count > MAX_CLIPS) fail(400, '请填写名称并选择 1 到 20 段。');
  if (drafting && !idea) fail(400, '请填写创意再起草分镜。');
  if (input.portrait && input.character) fail(400, '请选择素材库角色或上传主角图。');
  const portraits = input.character ? characters.selection(input.character) :
    input.portrait ? [readPortrait(input.portrait)] : [];
  const aspect = input.aspect === undefined ? undefined : requireAspect(input.aspect);
  return { count, title, idea, portraits, aspect };
}

export function readPortrait(value) {
  const match = typeof value === 'string' && /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match) fail(400, '请选择 PNG 或 JPEG 图片。');
  const bytes = Buffer.from(match[2], 'base64');
  const signature = Buffer.from(match[1] === 'png' ? '89504e470d0a1a0a' : 'ffd8ff', 'hex');
  if (bytes.length > 4 * 1024 * 1024 || !bytes.subarray(0, signature.length).equals(signature)) fail(400, '参考图无效或超过 4 MB。');
  return { bytes, ext: match[1] === 'png' ? 'png' : 'jpg' };
}

export async function createProjectRoutes({ storage, original, source, json, execute, revise, video, log, references, characters }) {
  const projectRoot = join(storage, 'projects');
  await mkdir(projectRoot, { recursive: true });
  const dir = realpathSync(projectRoot);
  const draftDir = join(dir, 'draft');
  await mkdir(draftDir, { recursive: true });
  const file = join(dir, 'projects.json');
  let projects = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const jobs = new Map();
  const draftJobs = new Map();
  const builds = new Map();
  const clipDir = (project, clip) => join(dir, project.id, clip.id);
  const versionPath = (project, clip, version) => join(clipDir(project, clip), version.id, 'segment.mp4');
  const clipView = clip => ({ ...clip, generation: jobs.get(clip.id)?.status ?? null });

  function projectView({ removedClips, ...project }) {
    return {
      ...project, aspect: projectAspect(project), aspectLocked: aspectLocked({ ...project, removedClips }),
      clips: project.clips.map(clipView), canRestoreClip: Boolean(removedClips?.length),
    };
  }

  function ownedDirectory(name) {
    const path = join(dir, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || info.isSymbolicLink() || realpathSync(path) !== path)) {
      fail(409, '项目文件夹异常，未清理文件。');
    }
    return path;
  }

  for (const entry of await readdir(dir)) {
    const id = entry.slice('.deleting-'.length);
    if (!entry.startsWith('.deleting-') || !projectIdPattern.test(id)) continue;
    const staged = ownedDirectory(entry);
    if (projects.some(project => project.id === id)) renameSync(staged, ownedDirectory(id));
    else await rm(staged, { recursive: true, force: true, maxRetries: 2 }).catch(error => console.error(error.message));
  }

  function save(change, editedId) {
    const next = structuredClone(projects);
    change(next);
    if (editedId) findProject(next, editedId).updatedAt = new Date().toISOString();
    writeFileSync(file + '.tmp', JSON.stringify(next, null, 2));
    renameSync(file + '.tmp', file);
    projects = next;
  }

  function editClip(project, clip, change) {
    save(list => change(list.find(item => item.id === project.id).clips.find(item => item.id === clip.id)), project.id);
  }

  function createProject({ title, idea, portraits, aspect }, designs, from) {
    const project = { id: randomUUID(), title, idea, aspect, clips: designs.map(newClip) };
    const directory = join(dir, project.id);
    mkdirSync(directory);
    const filenames = portraits.map(({ ext }, index) =>
      (index === 0 ? 'character' : 'character-view-' + index) + '.' + ext);
    const copiedPhotos = [];
    try {
      for (const [index, filename] of filenames.entries()) {
        writeFileSync(join(directory, filename), portraits[index].bytes);
      }
      if (filenames.length) project.portrait = filenames[0];
      if (filenames.length > 1) project.portraitViews = filenames.slice(1);
      if (from) {
        for (const [index, clip] of project.clips.entries()) {
          const sourceClip = from.clips[index];
          if (!sourceClip.photo) continue;
          const bytes = readFileSync(join(clipDir(from, sourceClip), sourceClip.photo));
          const folder = clipDir(project, clip);
          mkdirSync(folder);
          const path = join(folder, sourceClip.photo);
          copiedPhotos.push({ folder, path });
          writeFileSync(path, bytes);
          clip.photo = sourceClip.photo;
        }
      }
      save(list => list.push(project), project.id);
    }
    catch (error) {
      for (const { folder, path } of copiedPhotos) {
        if (existsSync(path)) unlinkSync(path);
        rmdirSync(folder);
      }
      for (const filename of filenames) {
        if (existsSync(join(directory, filename))) unlinkSync(join(directory, filename));
      }
      rmdirSync(directory);
      throw error;
    }
    return projectView(project);
  }

  async function askCodex(input, { signal, onTurnStarted, images = [] } = {}) {
    let answer = '';
    await execute(process.env.SHOT_CODEX || 'codex', [
      'exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', draftDir, ...images.flatMap(image => ['--image', image]), '-',
    ], {
      cwd: draftDir,
      input,
      signal,
      onLine(line) {
        try {
          const event = JSON.parse(line);
          if (event.type === 'turn.started') onTurnStarted?.();
          if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
        } catch { /* 只读取 CLI 的 JSON 事件。 */ }
      },
    });
    return JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  }

  async function draft({ idea, count, portraits, aspect }, options) {
    const images = portraits.map(({ ext }) => join(draftDir, randomUUID() + '.' + ext));
    try {
      for (const [index, image] of images.entries()) await writeFile(image, portraits[index].bytes);
      const data = await askCodex([
        '你是分镜作者。根据创意起草恰好 ' + count + ' 个连续分镜，每段独立生成。',
        '成片画幅为 ' + projectAspect({ aspect }) + '。按这个画幅设计构图，交代人物、道具和关键动作怎样入画。',
        '输出单个 JSON 数组，每项含 title（短标题）、purpose（观众看到什么及动作）、opening、ending、seconds（0.5 到 30 的数字）。',
        ...(images.length ? ['第一张图是主角的主图，后续图片是同一角色的补充视角。以主图确定造型，用补充图理解其他角度。在主角出镜时描述其可辨认的特征。'] : []),
        '只输出 JSON。共有的角色和风格应一致。创意如下：', idea,
      ].join('\n'), { ...options, images });
      if (!Array.isArray(data) || data.length !== count || data.some(item => !item?.title || !item?.purpose)) {
        throw new Error();
      }
      return data.map(clipDesign);
    } catch (error) { fail(502, '分镜起草失败：' + error.message); }
    finally { for (const image of images) await rm(image, { force: true }); }
  }

  function startDraft(input) {
    const id = randomUUID();
    const controller = new AbortController();
    const job = { status: 'waiting', input, controller };
    draftJobs.set(id, job);
    job.expiry = setTimeout(() => {
      draftJobs.delete(id);
      controller.abort();
    }, DRAFT_LIFETIME).unref();
    job.finished = draft(input, {
      signal: controller.signal,
      onTurnStarted: () => { if (job.status === 'waiting') job.status = 'drafting'; },
    }).then(designs => {
      if (controller.signal.aborted) return;
      job.designs = designs;
      job.status = 'ready';
    }, error => {
      if (controller.signal.aborted) return;
      job.error = error.message;
      job.status = 'failed';
    });
    return id;
  }

  const chatFields = [...fields, 'seconds'];
  const designValue = (clip, key) => key === 'seconds' ? clip.frames / FPS : clip[key] ?? '';

  async function discuss(project, input) {
    const message = clean(input.message, 2000);
    if (!message) fail(400, '请先输入想讨论的内容。');
    const requested = input.clipIds ?? (input.clipId ? [input.clipId] : []);
    if (!Array.isArray(requested) || requested.length > MAX_CLIPS || requested.some(id => typeof id !== 'string')) {
      fail(400, '讨论范围格式有误。');
    }
    const focus = new Set(requested);
    if ([...focus].some(id => !project.clips.some(clip => clip.id === id))) fail(404, '讨论范围包含已移出的分镜。');
    const history = Array.isArray(input.history) ? input.history.slice(-4).map(turn => ({
      role: turn?.role === 'assistant' ? 'assistant' : 'user', text: clean(turn?.text, 1000),
    })) : [];
    const clips = project.clips.map((clip, index) => ({
      id: clip.id, number: index + 1,
      ...Object.fromEntries(chatFields.map(key => [key, designValue(clip, key)])),
    }));
    const cuts = clips.slice(0, -1).flatMap((clip, index) =>
      focus.has(clip.id) && focus.has(clips[index + 1].id) ? [[clip.number, clips[index + 1].number]] : []);
    const discussCuts = input.mode === 'cuts';
    if (discussCuts && !cuts.length) fail(400, '请至少选中两张相邻分镜。');
    try {
      const data = await askCodex([
        '你是短片创作者的分镜搭档。只根据提供的分镜设计文字判断，不声称看过视频。',
        '根据用户想要的观感主动选镜，解释为什么动这些镜，以及前后如何衔接。分镜为空时，先协助构思一个具体开场。',
        '若 focus 非空，重点讨论所选镜头，只能对 focus 内的镜头给出修改。其他镜头可供理解上下文。clipId 必须用提供的 id。不要建议新增、删除或重排分镜。',
        'cuts 是所选镜头在当前编排中的相邻切点，按镜号列出。不要把不相邻的镜头当成直接切换。',
        ...(discussCuts ? ['逐个说明 cuts 中的切点。写清前镜最后看见什么、后镜第一眼看见什么、在哪个动作或视线处切，以及这样切对节奏和信息揭示的影响。需要改画面时优先在 ending 和 opening 上给出可配合的建议。'] : []),
        '只输出 JSON 对象 {"reply":"自然语言回复","suggestions":[{"clipId":"分镜 id","reason":"选择理由","changes":{"purpose":"新值"}}]}。',
        'changes 只包含有变化的 title（最多100字）、purpose、opening、ending（各最多500字）、seconds（0.5到30的数字）。同一镜最多一条建议，纯讨论时 suggestions 为空。',
        JSON.stringify({ title: project.title, idea: project.idea, aspect: projectAspect(project), clips, focus: [...focus], cuts, history, message }),
      ].join('\n'));
      const reply = clean(data?.reply, 4000);
      if (!reply || !Array.isArray(data.suggestions)) throw new Error();
      const suggestions = [];
      for (const item of data.suggestions.slice(0, MAX_CLIPS)) {
        const clip = project.clips.find(clip => clip.id === item?.clipId);
        if (!clip || (focus.size && !focus.has(clip.id)) || suggestions.some(entry => entry.clipId === clip.id)) continue;
        const changes = {};
        const before = {};
        for (const key of chatFields) {
          const candidate = item.changes?.[key];
          const value = key === 'seconds' ? Math.round(candidate * FPS) / FPS : clean(candidate, key === 'title' ? 100 : 500);
          if (key === 'seconds' ? typeof candidate !== 'number' || !(candidate >= 0.5 && candidate <= 30) :
            typeof candidate !== 'string' || (key === 'title' && !value)) continue;
          const previous = designValue(clip, key);
          if (value === previous) continue;
          changes[key] = value;
          before[key] = previous;
        }
        if (Object.keys(changes).length) suggestions.push({ clipId: clip.id, reason: clean(item.reason, 500), changes, before });
      }
      return { reply, suggestions };
    } catch {
      fail(502, 'Codex 暂时没有返回可用的分镜回复，请重试。');
    }
  }

  function compose(project, url) {
    const target = url.searchParams.get('clip');
    const candidate = url.searchParams.get('version');
    const index = project.clips.findIndex(clip => clip.id === target);
    if (target && index < 0) fail(404, '找不到片段。');
    const clips = target ? project.clips.slice(Math.max(0, index - 1), index + 2) : project.clips;
    const items = clips.map(clip => {
      const id = clip.id === target && candidate ? candidate : clip.adopted;
      return { clip, version: clip.versions.find(item => item.id === id) };
    });
    if (target && !items.find(item => item.clip.id === target)?.version) fail(409, '先生成可用于试看的版本。');
    if (!target && items.some(item => !item.version)) fail(409, '请为每个片段采用一个版本。');
    const ready = items.filter(item => item.version);
    const key = createHash('sha256').update(JSON.stringify(ready.map(item => item.version.id))).digest('hex');
    let frames = 0;
    const timeline = ready.map(({ clip, version }) => {
      const entry = { id: clip.id, start: frames / FPS, duration: version.frames / FPS };
      frames += version.frames;
      return entry;
    });
    return { ready, key, timeline };
  }

  async function build(project, { ready, key }) {
    const output = join(dir, project.id, key + '.mp4');
    if (existsSync(output)) return;
    if (!builds.has(output)) {
      builds.set(output, (async () => {
        const list = join(dir, project.id, key + '.txt');
        // 采用相对路径，列表中只有服务生成的 UUID。
        await writeFile(list, ready.map(({ clip, version }) => "file '" + clip.id + '/' + version.id + "/segment.mp4'").join('\n') + '\n');
        const temp = output + '.tmp.mp4';
        await execute(process.env.SHOT_FFMPEG || 'ffmpeg', [
          '-v', 'error', '-y', '-f', 'concat', '-i', list, '-c', 'copy', '-movflags', '+faststart', temp,
        ]);
        renameSync(temp, output);
      })().finally(() => builds.delete(output)));
    }
    await builds.get(output);
  }

  return async (req, res, url) => {
    try {
      const parts = url.pathname.split('/').slice(1);
      const [surface, collection, projectId, section, clipId, action] = parts;
      const get = req.method === 'GET';
      const post = req.method === 'POST';
      if (collection !== 'projects') fail(404, '找不到这个地址。');
      if (surface === 'api' && !projectId && get) {
        const summaries = [...projects].reverse().map(project => {
          const { id, title, clips, updatedAt } = project;
          let thumbnail;
          for (const clip of clips) {
            const version = clip.versions.find(item => item.id === clip.adopted && item.thumbnail)
              || clip.versions.findLast(item => item.thumbnail);
            if (!version) continue;
            thumbnail = '/media/projects/' + id + '/clips/' + clip.id + '/' + version.id + '.jpg';
            break;
          }
          return { id, title, updatedAt, count: clips.length, aspect: projectAspect(project),
            adoptedCount: clips.filter(clip => clip.adopted).length, thumbnail };
        });
        summaries.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
        return json(res, 200, { projects: summaries });
      }
      if (surface === 'api' && !projectId && post) {
        const input = await readInput(req, 6 * 1024 * 1024);
        const meta = projectInput(input, input.draft, characters);
        const designs = input.draft ? await draft(meta) : Array.from({ length: meta.count }, (_, index) =>
          clipDesign({ title: '片段 ' + (index + 1), seconds: 4 }));
        return json(res, 201, createProject(meta, designs));
      }
      if (surface === 'api' && projectId === 'drafts') {
        if (post && parts.length === 3) {
          const input = projectInput(await readInput(req, 6 * 1024 * 1024), true, characters);
          return json(res, 202, { id: startDraft(input) });
        }
        const job = draftJobs.get(section);
        if (post && parts.length === 5 && clipId === 'stop') {
          if (job?.projectId) fail(409, '项目已经保存。');
          if (job) {
            job.controller.abort();
            job.status = 'stopping';
            await job.finished;
            clearTimeout(job.expiry);
            draftJobs.delete(section);
          }
          return json(res, 200, { stopped: true });
        }
        if (!job) fail(404, '这次起草已结束，请重新起草。');
        if (get && parts.length === 4) return json(res, 200, { status: job.status, error: job.error });
        if (post && parts.length === 5 && clipId === 'save') {
          if (job.projectId) return json(res, 200, { id: job.projectId });
          if (job.status !== 'ready') fail(409, '这次起草没有可保存的草稿。');
          const project = createProject(job.input, job.designs);
          job.projectId = project.id;
          job.status = 'saved';
          delete job.designs;
          delete job.input;
          return json(res, 201, { id: project.id });
        }
        fail(404, '找不到这个地址。');
      }

      const project = findProject(projects, projectId);
      if (surface === 'media' && get && section === 'portrait') {
        const filename = parts.length === 4 ? project.portrait :
          parts.length === 5 && /^[1-3]$/.test(clipId) ? project.portraitViews?.[Number(clipId) - 1] : null;
        if (!filename) fail(404, '找不到参考图。');
        const bytes = await readFile(join(dir, project.id, filename));
        res.writeHead(200, { 'Content-Type': filename.endsWith('.png') ? 'image/png' : 'image/jpeg', 'X-Content-Type-Options': 'nosniff' });
        return res.end(bytes);
      }
      if (surface === 'api' && post && section === 'discuss' && parts.length === 4) {
        const input = await readInput(req);
        return json(res, 200, await discuss(findProject(projects, projectId), input));
      }
      if (surface === 'api' && post && section === 'delete' && parts.length === 4) {
        const { confirm } = await readInput(req);
        if (confirm !== projectId || !projectIdPattern.test(projectId)) fail(400, '请确认要永久删除的项目。');
        const latest = findProject(projects, projectId);
        const directory = ownedDirectory(projectId);
        if (latest.clips.some(clip => running.has(jobs.get(clip.id)?.status)) ||
            [...builds.keys()].some(path => path.startsWith(directory + sep))) {
          fail(409, '项目正在生成片段或合成整片，完成后可删除。');
        }
        const staged = ownedDirectory('.deleting-' + projectId);
        const hasFiles = existsSync(directory);
        if (hasFiles) renameSync(directory, staged);
        try {
          save(list => list.splice(list.findIndex(item => item.id === projectId), 1));
        } catch (error) {
          if (hasFiles) renameSync(staged, directory);
          throw error;
        }
        for (const clip of [...latest.clips, ...(latest.removedClips || []).map(item => item.clip)]) jobs.delete(clip.id);
        try {
          if (hasFiles) await rm(staged, { recursive: true, force: true, maxRetries: 2 });
          return json(res, 200, { deleted: projectId });
        } catch (error) {
          console.error(error.message);
          return json(res, 200, { deleted: projectId, cleanupPending: true });
        }
      }
      if (surface === 'media' && (get || req.method === 'HEAD')) {
        if (section === 'film' && /^[a-f0-9]{64}$/.test(clipId || '')) {
          return video(req, res, join(dir, project.id, clipId + '.mp4'), url.searchParams.has('download'), 'film.mp4');
        }
        const clip = project.clips.find(item => item.id === clipId);
        if (section === 'clips' && clip?.photo && action === 'photo') {
          const bytes = await readFile(join(clipDir(project, clip), clip.photo));
          res.writeHead(200, { 'Content-Type': clip.photo.endsWith('.png') ? 'image/png' : 'image/jpeg',
            'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
          return res.end(get ? bytes : undefined);
        }
        const [versionId, extension] = (action || '').split('.');
        const version = clip?.versions.find(item => item.id === versionId);
        if (section === 'clips' && version && extension === 'jpg' && version.thumbnail) {
          const image = await readFile(join(clipDir(project, clip), version.id, 'thumbnail.jpg'));
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': image.length });
          return res.end(get ? image : undefined);
        }
        if (section === 'clips' && version && !extension) return video(req, res, versionPath(project, clip, version), false);
        fail(404, '找不到视频。');
      }
      if (get && !section) return json(res, 200, projectView(project));
      if (post && parts.length === 4 && section === 'aspect') {
        const aspect = requireAspect((await readInput(req)).aspect);
        const latest = findProject(projects, projectId);
        if (aspectLocked(latest)) fail(409, '项目已开始生成，可以复制项目来更换画幅。');
        save(list => { findProject(list, projectId).aspect = aspect; }, projectId);
        return json(res, 200, projectView(findProject(projects, projectId)));
      }
      if (post && parts.length === 4 && section === 'copy-aspect') {
        const aspect = requireAspect((await readInput(req)).aspect);
        const latest = findProject(projects, projectId);
        if (aspect === projectAspect(latest)) fail(400, '请选择另一种画幅。');
        const portraits = (latest.portrait ? [latest.portrait, ...(latest.portraitViews || [])] : []).map(filename => ({
          bytes: readFileSync(join(dir, projectId, filename)), ext: filename.split('.').at(-1),
        }));
        const designs = latest.clips.map(clip => ({
          ...clipDesign({ ...clip, seconds: clip.frames / FPS }), reference: clip.reference,
        }));
        return json(res, 201, createProject({
          title: clean(latest.title, 90) + '（' + aspect + '）', idea: latest.idea, portraits, aspect,
        }, designs, latest));
      }
      if (post && section === 'compose') {
        const plan = compose(project, url);
        await build(project, plan);
        return json(res, 200, { url: '/media/projects/' + project.id + '/film/' + plan.key, timeline: plan.timeline });
      }
      if (post && section === 'order') {
        const { id, direction } = await readInput(req);
        const latest = findProject(projects, projectId);
        const from = latest.clips.findIndex(item => item.id === id);
        const to = from + direction;
        if (from < 0 || ![-1, 1].includes(direction) || to < 0 || to >= latest.clips.length) {
          fail(400, '片段无法移动到该位置。');
        }
        save(list => {
          const clips = list.find(item => item.id === projectId).clips;
          [clips[from], clips[to]] = [clips[to], clips[from]];
        }, projectId);
        return json(res, 200, projectView(projects.find(item => item.id === projectId)));
      }
      if (post && section === 'clips' && (!clipId || action === 'remove')) {
        const input = await readInput(req);
        let selectedId;
        save(list => {
          const item = findProject(list, projectId);
          const index = item.clips.findIndex(clip => clip.id === (clipId || input.after));
          if (index < 0) fail(404, '找不到这张分镜。');
          if (action === 'remove') {
            if (item.clips.length === 1) fail(409, '项目至少保留一张分镜。');
            if (running.has(jobs.get(clipId)?.status)) fail(409, '片段正在生成，完成后可以删除。');
            const [removed] = item.clips.splice(index, 1);
            (item.removedClips ??= []).push({ index, clip: removed });
            selectedId = item.clips[Math.min(index, item.clips.length - 1)].id;
          } else {
            if (item.clips.length >= MAX_CLIPS) fail(409, '项目最多可以使用 20 张分镜。');
            const added = newClip(clipDesign({ title: '新分镜', seconds: 4 }));
            item.clips.splice(index + 1, 0, added);
            selectedId = added.id;
          }
        }, projectId);
        return json(res, clipId ? 200 : 201, {
          project: projectView(projects.find(item => item.id === projectId)), selectedId,
        });
      }
      if (post && section === 'restore-clip') {
        let selectedId;
        save(list => {
          const item = list.find(entry => entry.id === projectId);
          if (item.clips.length >= MAX_CLIPS) fail(409, '项目最多可以使用 20 张分镜。');
          const removed = item.removedClips?.pop();
          if (!removed) fail(409, '没有可恢复的分镜。');
          item.clips.splice(removed.index, 0, removed.clip);
          selectedId = removed.clip.id;
        }, projectId);
        return json(res, 200, {
          project: projectView(projects.find(item => item.id === projectId)), selectedId,
        });
      }

      const clip = project.clips.find(item => item.id === clipId);
      if (section !== 'clips' || !clip) fail(404, '找不到片段。');
      const sourceReady = existsSync(join(source, 'render.mjs'));
      const state = (item) => ({
        clip: clipView(item), job: jobs.get(item.id) || null, sourceReady, templateReady: existsSync(original),
        projectTitle: project.title, aspect: projectAspect(findProject(projects, projectId)),
        clipNumber: project.clips.indexOf(clip) + 1, clipCount: project.clips.length,
      });
      if (get && !action) return json(res, 200, state(clip));
      if (!post) fail(404, '找不到这个地址。');
      const input = await readInput(req, action === 'design' ? 6 * 1024 * 1024 : 24000);
      // 读取请求体期间，另一个请求可能已完成生成或选版。
      const latestProject = findProject(projects, projectId);
      const latest = latestProject.clips.find(item => item.id === clipId);
      if (!latest) fail(404, '找不到这张分镜。');
      if (action === 'apply-suggestion') {
        const { changes, before } = input;
        const keys = Object.keys(changes || {});
        if (!keys.length || keys.some(key => !chatFields.includes(key) ||
          typeof changes[key] !== (key === 'seconds' ? 'number' : 'string'))) fail(400, '分镜建议格式有误。');
        if (keys.some(key => before?.[key] !== designValue(latest, key))) {
          fail(409, '分镜设计已更新。请根据最新设计重新讨论后再应用。');
        }
        const design = clipDesign({ ...latest, seconds: latest.frames / FPS, ...changes });
        if (!design.title) fail(400, '请填写片段标题。');
        const patch = Object.fromEntries(keys.map(key => key === 'seconds' ? ['frames', design.frames] : [key, design[key]]));
        editClip(project, latest, item => Object.assign(item, patch));
      } else if (action === 'design') {
        const design = clipDesign(input);
        if ('reference' in input) {
          if (input.reference) references.savedPath(input.reference, { existing: input.reference === latest.reference });
          design.reference = input.reference || null;
        }
        if (!design.title) fail(400, '请填写片段标题。');
        if ('photo' in input) {
          design.photo = null;
          if (input.photo !== null) {
            const { bytes, ext } = readPortrait(input.photo);
            const filename = 'photo-' + createHash('sha256').update(bytes).digest('hex') + '.' + ext;
            const directory = clipDir(project, latest);
            mkdirSync(directory, { recursive: true });
            const path = join(directory, filename);
            if (!existsSync(path)) writeFileSync(path, bytes);
            design.photo = filename;
          }
        }
        editClip(project, latest, item => Object.assign(item, design));
      } else if (action === 'adopt') {
        if (!latest.versions.some(item => item.id === input.version)) fail(404, '找不到该版本。');
        editClip(project, latest, item => { item.adopted = input.version; });
      } else if (action === 'generate') {
        if (!sourceReady) fail(409, '找不到渲染工程，请检查工程路径。');
        if (running.has(jobs.get(clip.id)?.status)) fail(409, '此片段正在生成。');
        const note = clean(input.note, 2000);
        if (!note && !latest.purpose) fail(400, '请先填写片段设计或修改意见。');
        const frame = input.frame ?? 0;
        if (!Number.isInteger(frame) || frame < 0 || frame > 100000) fail(400, '请定位到有效帧。');
        const base = input.base || latest.adopted;
        if (base && !latest.versions.some(item => item.id === base)) fail(404, '找不到修改所基于的版本。');
        const directory = clipDir(project, latest);
        const reference = latest.reference ? references.savedPath(latest.reference, { existing: true }) : null;
        const aspect = projectAspect(latestProject);
        const { width, height } = formats.get(aspect);
        const task = { id: randomUUID(), frame, note: note || '根据分镜设计生成片段。', status: 'queued', log: [] };
        if (!aspectLocked(latestProject)) save(list => { findProject(list, projectId).aspectLocked = true; });
        jobs.set(clip.id, task);
        revise(task, {
          format: latestProject.aspect ? { aspect, width, height } : null,
          portraits: project.portrait ? [project.portrait, ...(project.portraitViews || [])]
            .map(filename => join(dir, project.id, filename)) : [],
          photo: latest.photo ? join(directory, latest.photo) : null,
          reference,
          directory, base: base ? join(directory, base, 'shot') : null,
          instruction: [
            '项目创意：' + project.idea,
            '片段：' + latest.title, '画面与动作：' + latest.purpose,
            '首画面：' + latest.opening, '尾画面：' + latest.ending,
            '目标时长为 ' + latest.frames + ' 帧。让有意义的动画在此时长内完成。',
          ].join('\n'),
          async complete(updated, artifact) {
            const segment = join(directory, updated.id, 'segment.mp4');
            await execute(process.env.SHOT_FFMPEG || 'ffmpeg', [
              '-v', 'error', '-y', '-i', artifact, '-an', '-vf',
              'fps=30,scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease,' +
              'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=stop_mode=clone:stop_duration=30',
              '-frames:v', String(latest.frames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-video_track_timescale', '30000',
              '-movflags', '+faststart', segment,
            ]);
            let thumbnail = false;
            try {
              await execute(process.env.SHOT_FFMPEG || 'ffmpeg', [
                '-v', 'error', '-y', '-ss', String(Math.floor(latest.frames / 2) / FPS), '-i', segment,
                '-frames:v', '1', '-vf', 'scale=256:-2', join(directory, updated.id, 'thumbnail.jpg'),
              ]);
              thumbnail = true;
            } catch { log(updated, '缩略图生成失败，片段视频仍可使用。'); }
            editClip(project, latest, item => item.versions.push({
              id: updated.id, frames: latest.frames, frame, number: item.versions.length + 1, note: updated.note, thumbnail,
            }));
          },
        }).catch(error => {
          task.status = 'failed';
          log(task, error.message);
        });
        return json(res, 202, state(latest));
      } else fail(404, '找不到这个地址。');
      const changed = projects.find(item => item.id === projectId).clips.find(item => item.id === clipId);
      return json(res, 200, state(changed));
    } catch (error) {
      return json(res, error.statusCode || 500, { error: error.message });
    }
  };
}
