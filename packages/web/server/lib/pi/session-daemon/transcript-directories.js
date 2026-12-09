import { constants, realpathSync } from 'node:fs';
import { access, lstat, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readSmallRegularFile } from '../../server/cross-process-lock.js';

const inside = (root, path) => {
  const child = relative(root, path);
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`));
};
const overlaps = (a, b) => inside(a, b) || inside(b, a);

const configurationError = () => Object.assign(new Error(
  'Invalid transcript-directories.json. Use distinct, existing project and transcript directories under the configured root.',
), { code: 'TRANSCRIPT_DIRECTORIES_INVALID' });

const unreadable = () => Object.assign(new Error('The configured Pi transcript directory is unavailable.'), {
  code: 'SESSION_JSONL_UNREADABLE',
});

const canonicalDirectory = async (path) => {
  if (typeof path !== 'string' || !isAbsolute(path) || await realpath(path) !== path || !(await stat(path)).isDirectory()) {
    throw configurationError();
  }
  return path;
};

const requireProjectDirectory = async (cwd) => {
  // A linked worktree has a .git file rather than a repository directory.
  const git = await lstat(join(cwd, '.git')).catch((error) => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (git && !git.isDirectory()) throw configurationError();
};

// Read only from the deployment's data directory, never from project or UI settings.
export async function readTranscriptDirectories(dataDir, resolveAgentDir) {
  let source;
  try {
    // The supervisor passes the validated snapshot as a private daemon argument.
    source = await readSmallRegularFile(join(dataDir, 'transcript-directories.json'), 16 * 1024);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw configurationError();
  }
  try {
    const { root: inputRoot, projects } = JSON.parse(source);
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) throw configurationError();
    const root = await canonicalDirectory(inputRoot);
    const agentDir = await resolveAgentDir();
    const agentRoot = await realpath(agentDir).catch((error) => {
      if (error?.code === 'ENOENT') return resolve(agentDir);
      throw error;
    });
    const dataRoot = await realpath(dataDir);
    const entries = [];
    for (const [cwd, { transcriptDirectory: directory }] of Object.entries(projects)) {
      await canonicalDirectory(cwd);
      await canonicalDirectory(directory);
      await requireProjectDirectory(cwd);
      if (cwd === root || !inside(root, cwd) || !inside(root, directory)
        || overlaps(cwd, directory) || overlaps(directory, agentRoot) || overlaps(directory, dataRoot)
        || entries.some(([otherCwd, otherDirectory]) => overlaps(directory, otherDirectory)
          || overlaps(cwd, otherDirectory) || overlaps(directory, otherCwd))) throw configurationError();
      await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
      entries.push([cwd, directory]);
    }
    return entries.sort(([a], [b]) => a.localeCompare(b));
  } catch {
    throw configurationError();
  }
}

export function createTranscriptDirectoryResolver(entries = []) {
  const overrides = new Map(entries);
  const configuredCwd = (cwd) => {
    if (!overrides.size || typeof cwd !== 'string' || !isAbsolute(cwd)) return undefined;
    if (overrides.has(cwd)) return cwd;
    try {
      const real = realpathSync(cwd);
      return overrides.has(real) ? real : undefined;
    } catch {
      return undefined;
    }
  };
  const directoryFor = async (cwd) => {
    const project = configuredCwd(cwd);
    if (project === undefined) return undefined;
    const directory = overrides.get(project);
    try {
      await requireProjectDirectory(project);
      await canonicalDirectory(directory);
      await access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
      return directory;
    } catch {
      throw unreadable();
    }
  };
  return { configuredCwd, directoryFor, entries };
}
