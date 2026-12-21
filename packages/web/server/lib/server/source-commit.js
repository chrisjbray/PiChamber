import { execFileSync } from 'node:child_process';

export const readServerSourceCommit = (serverDirectory) => {
  try {
    // Require the server entry point in HEAD so an install inside a user's repo
    // does not end up reporting that unrelated checkout's commit.
    const output = execFileSync('git', ['rev-parse', 'HEAD^{commit}', 'HEAD:./index.js'], {
      cwd: serverDirectory,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000,
      windowsHide: true,
    });
    const [commit] = output.split('\n');
    return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ? commit : null;
  } catch {
    return null;
  }
};
