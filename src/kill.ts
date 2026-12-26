import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signal(pid: number, force: boolean): Promise<void> {
  if (process.platform === 'win32') {
    // Windows has no SIGTERM, and console servers ignore a polite taskkill, so always force.
    return new Promise((resolve, reject) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (error, _stdout, stderr) => {
        if (error && isAlive(pid)) reject(new Error(stderr.trim() || error.message));
        else resolve();
      });
    });
  }
  try {
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EPERM') return Promise.reject(new Error('it belongs to another user'));
    if (code !== 'ESRCH') return Promise.reject(error);
  }
  return Promise.resolve();
}

/** Signals a process and waits for it to exit. Resolves false if it is still running afterwards. */
export async function stopProcess(pid: number, options: { force?: boolean; timeoutMs?: number } = {}): Promise<boolean> {
  await signal(pid, options.force ?? false);
  const deadline = Date.now() + (options.timeoutMs ?? 3000);
  while (isAlive(pid)) {
    if (Date.now() > deadline) return false;
    await delay(50);
  }
  return true;
}

/** Stops one container. Docker gives it 10 seconds to shut down before forcing it. */
export function stopContainer(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('docker', ['stop', id], { timeout: 30_000, windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve();
    });
  });
}
