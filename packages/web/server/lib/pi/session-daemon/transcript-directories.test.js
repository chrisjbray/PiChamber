import { afterEach, beforeEach, expect, it } from 'vitest';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { getPiSessionDirectory } from './session-jsonl.js';
import { createPiSessionDaemonSupervisor } from './supervisor.js';
import { readTranscriptDirectories } from './transcript-directories.js';

let root;
let dataDir;
let agentDir;
let project;
let otherProject;
let transcripts;
let configFile;
let daemon;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'pc-transcripts-')));
  [dataDir, agentDir, project, otherProject, transcripts] = ['data', 'agent', join('code', 'project'), 'other', 'transcripts'].map((part) => join(root, part));
  await Promise.all([dataDir, agentDir, project, otherProject, transcripts].map((dir) => mkdir(dir, { recursive: true })));
  configFile = join(dataDir, 'transcript-directories.json');
});

afterEach(async () => {
  try {
    await daemon?.stop();
  } finally {
    daemon = undefined;
    await rm(root, { recursive: true, force: true });
  }
});

const load = () => readTranscriptDirectories(dataDir, () => agentDir);
const save = (directories) => writeFile(configFile, JSON.stringify({
  root,
  projects: Object.fromEntries(Object.entries(directories).map(([cwd, transcriptDirectory]) => [cwd, { transcriptDirectory }])),
}));

it('accepts absent config but rejects invalid paths, overlapping stores and linked worktrees', async () => {
  expect(await load()).toEqual([]);
  const bad = { code: 'TRANSCRIPT_DIRECTORIES_INVALID' };
  const nested = join(transcripts, 'nested');
  await mkdir(nested);
  for (const projects of [
    { [project]: 'relative' }, { [project]: join(root, 'missing') }, { [project]: tmpdir() },
    { [project]: agentDir }, { [project]: dataDir }, { [project]: project },
    { [project]: transcripts, [otherProject]: transcripts },
    { [project]: transcripts, [otherProject]: nested },
  ]) {
    await save(projects);
    await expect(load()).rejects.toMatchObject(bad);
  }
  if (process.platform !== 'win32') {
    const link = join(root, 'link');
    await symlink(tmpdir(), link);
    await save({ [project]: link });
    await expect(load()).rejects.toMatchObject(bad);
  }
  await save({ [project]: transcripts });
  if (process.getuid?.() > 0) {
    await chmod(transcripts, 0o500);
    try {
      await expect(load()).rejects.toMatchObject(bad);
    } finally {
      await chmod(transcripts, 0o700);
    }
  }
  await writeFile(join(project, '.git'), 'gitdir: /some/repository/worktrees/project\n');
  await expect(load()).rejects.toMatchObject(bad);
});

const start = async () => {
  daemon = createPiSessionDaemonSupervisor({
    cwd: otherProject,
    dataDir,
    env: {
      ...process.env,
      XDG_RUNTIME_DIR: root,
      PICHAMBER_PI_SESSION_DAEMON_ENDPOINT: process.platform === 'win32' ? '' : join(root, 'daemon.sock'),
      PICHAMBER_PI_AGENT_DIR: agentDir,
      PICHAMBER_DATA_DIR: dataDir,
    },
    port: 13001,
    transcriptDirectories: await load(),
  });
  return daemon.start();
};

it('provisions one durable general session without starting an agent', async () => {
  await save({ [project]: transcripts });
  await start();
  const provision = () => daemon.request('sessions.ensureGeneral', { cwd: project, transcriptDirectory: transcripts });
  const [first, again] = await Promise.all([provision(), provision()]);
  expect(again).toEqual(first);
  expect((await daemon.request('runtime.health')).residentSessions).toBe(0);
  expect((await daemon.request('sessions.list', { cwd: project })).sessions.map(({ session }) => [session.id, session.title])).toEqual([[first.sessionId, 'general']]);
  await daemon.stop();
  await start();
  expect(await provision()).toEqual(first);
  expect((await readdir(transcripts)).filter((name) => name.endsWith('.jsonl'))).toEqual([`managed-general_${first.sessionId}.jsonl`]);
}, 60_000);

it('creates, reopens by ID, appends and clones in the selected stores across a daemon restart', async () => {
  await save({ [project]: transcripts });
  await mkdir(join(agentDir, 'extensions'));
  await writeFile(join(agentDir, 'extensions', 'faux.ts'), `
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai';
export default (pi) => {
  const faux = fauxProvider({ provider: 'transcript-test', models: [{
    id: 'faux', name: 'Faux', contextWindow: 16384, maxTokens: 2048,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }] });
  faux.setResponses([fauxAssistantMessage('Recorded'), fauxAssistantMessage('Recorded')]);
  pi.registerProvider(faux.provider);
};
`);
  await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'transcript-test', defaultModel: 'faux' }));
  await writeFile(join(agentDir, 'auth.json'), JSON.stringify({ 'transcript-test': { type: 'api_key', key: 'faux-test-key' } }));
  const first = await start();
  const transcript = async (directory, id) => {
    const file = (await readdir(directory)).find((name) => name.endsWith(`_${id}.jsonl`));
    return file ? join(directory, file) : undefined;
  };
  const send = (sessionId, text) => daemon.request('sessions.prompt', { sessionId, text });
  const read = async (file) => (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const sent = async (directory, id, text) => {
    const file = await transcript(directory, id);
    if (!file) return false;
    const messages = (await read(file)).filter((line) => line.type === 'message').map((line) => line.message);
    const last = messages.at(-1);
    return last?.role === 'assistant' && messages.at(-2)?.role === 'user'
      && messages.at(-2)?.content.some((part) => part.text === text);
  };
  const defaultStore = getPiSessionDirectory({ cwd: otherProject, agentDir });
  const skippedStore = getPiSessionDirectory({ cwd: project, agentDir });
  const sessions = [];
  for (const [cwd, directory] of [[project, transcripts], [otherProject, defaultStore]]) {
    const { session: { id } } = await daemon.request('sessions.create', { cwd });
    await send(id, 'Before restart');
    await expect.poll(() => sent(directory, id, 'Before restart'), { timeout: 10_000 }).toBe(true);
    const file = await transcript(directory, id);
    expect((await read(file))[0]).toMatchObject({ type: 'session', id, cwd });
    sessions.push({ id, cwd, directory, file });
  }
  await expect(readdir(skippedStore)).rejects.toMatchObject({ code: 'ENOENT' });
  await daemon.stop();
  const second = await start();
  expect(second.streamEpoch).not.toBe(first.streamEpoch);
  for (const { id, cwd, directory, file } of sessions) {
    expect((await daemon.request('sessions.list', { cwd })).sessions.map((row) => row.session.id)).toEqual([id]);
    expect((await daemon.request('sessions.readPersisted', { sessionId: id })).session.id).toBe(id);
    expect((await daemon.request('sessions.open', { sessionId: id })).session.id).toBe(id);
    await send(id, 'After restart');
    await expect.poll(() => sent(directory, id, 'After restart'), { timeout: 10_000 }).toBe(true);
    expect(await transcript(directory, id)).toBe(file);
  }
  const { session: clone } = await daemon.request('sessions.clone', { sessionId: sessions[0].id });
  expect((await read(await transcript(transcripts, clone.id)))[0]).toMatchObject({ cwd: project, parentSession: sessions[0].file });

  // Removing the override directory cannot revive a stale copy in Pi's default store.
  await daemon.stop();
  await start();
  await mkdir(skippedStore);
  const staleFile = join(skippedStore, basename(sessions[0].file));
  await copyFile(sessions[0].file, staleFile);
  const staleBytes = await readFile(staleFile);
  const collidingProject = join(root, 'code-project');
  await mkdir(collidingProject);
  expect(getPiSessionDirectory({ cwd: collidingProject, agentDir })).toBe(skippedStore);
  expect((await daemon.request('sessions.list', { cwd: collidingProject })).sessions).toEqual([]);
  await rename(transcripts, `${transcripts}-removed`);
  const unreadable = { code: 'SESSION_JSONL_UNREADABLE' };
  await expect(daemon.request('sessions.list', { cwd: project })).rejects.toMatchObject(unreadable);
  await expect(daemon.request('sessions.create', { cwd: project })).rejects.toMatchObject(unreadable);
  await expect(daemon.request('sessions.open', { sessionId: sessions[0].id })).rejects.toMatchObject(unreadable);
  expect(await readFile(staleFile)).toEqual(staleBytes);
}, 60_000);
