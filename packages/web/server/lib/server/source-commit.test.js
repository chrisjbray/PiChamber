import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';

import { readServerSourceCommit } from './source-commit.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test('reads the pinned worktree commit, not the working directory or $GIT_DIR', () => {
  const root = mkdtempSync(join(tmpdir(), 'pichamber-source-'));
  try {
    const repo = join(root, 'repo');
    const release = join(root, 'release');
    mkdirSync(join(repo, 'server'), { recursive: true });
    writeFileSync(join(repo, 'server', 'index.js'), '');
    git(repo, 'init', '--quiet');
    git(repo, 'add', 'server/index.js');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Release');
    const commit = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'worktree', 'add', '--quiet', '--detach', release, commit);

    const packagedServer = join(repo, 'installed', 'server');
    mkdirSync(packagedServer, { recursive: true });
    writeFileSync(join(packagedServer, 'index.js'), '');
    vi.stubEnv('GIT_DIR', join(root, 'wrong.git'));
    expect(readServerSourceCommit(join(release, 'server'))).toBe(commit);
    expect(readServerSourceCommit(packagedServer)).toBeNull();
    expect(readServerSourceCommit(root)).toBeNull();
    vi.stubEnv('PATH', root);
    expect(readServerSourceCommit(join(release, 'server'))).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
