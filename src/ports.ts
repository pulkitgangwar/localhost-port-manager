import { execFile } from 'node:child_process';
import { readlink } from 'node:fs/promises';

/** One process listening on one port. */
export interface PortEntry {
  port: number;
  pid: number;
  process: string;
  /** Addresses the port is bound to, e.g. `*`, `127.0.0.1`, `::1`. */
  addresses: string[];
  /** Full command line, when the platform exposes it. */
  command?: string;
  /** Working directory of the process, when the platform exposes it. */
  cwd?: string;
  /** The container that published the port, when the process is a container runtime. */
  container?: Container;
}

export interface Container {
  id: string;
  name: string;
}

interface ProcessInfo {
  ppid: number;
  command: string;
}

class CommandMissingError extends Error {}

/**
 * Runs a command and resolves with stdout. lsof exits non-zero whenever any part of the query
 * matched nothing, so an exit code alone is not treated as a failure.
 */
function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const options = { timeout: 10_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true };
    execFile(file, args, options, (error, stdout) => {
      if (error?.code === 'ENOENT') reject(new CommandMissingError(`${file} was not found`));
      else if (error?.killed) reject(new Error(`${file} timed out`));
      else resolve(stdout);
    });
  });
}

/** Splits `127.0.0.1:3000`, `*:3000` or `[::1]:3000` into address and port. */
function splitAddress(value: string): { address: string; port: number } | undefined {
  const match = /^(.*):(\d+)$/.exec(value);
  if (!match) return undefined;
  const address = match[1]!.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  return { address, port: Number(match[2]) };
}

/** Collects sockets into one entry per process and port. */
class EntryCollector {
  private readonly entries = new Map<string, PortEntry>();

  add(pid: number, process: string, socket: string): void {
    const parsed = splitAddress(socket);
    if (!parsed || !pid) return;
    const key = `${pid}:${parsed.port}`;
    const existing = this.entries.get(key);
    if (!existing) {
      this.entries.set(key, { port: parsed.port, pid, process, addresses: [parsed.address] });
    } else if (!existing.addresses.includes(parsed.address)) {
      existing.addresses.push(parsed.address);
    }
  }

  list(): PortEntry[] {
    return [...this.entries.values()];
  }
}

/** Parses `lsof -F pcn`: one field per line, prefixed with its type. */
export function parseLsof(output: string): PortEntry[] {
  const collector = new EntryCollector();
  let pid = 0;
  let name = '';
  for (const line of output.split('\n')) {
    const value = line.slice(1);
    if (line[0] === 'p') pid = Number(value);
    // lsof escapes spaces and other special characters as \x20.
    else if (line[0] === 'c') {
      name = value.replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    } else if (line[0] === 'n') collector.add(pid, name, value);
  }
  return collector.list();
}

/** Parses `ss -ltnpH`. Sockets owned by other users carry no process and are skipped. */
export function parseSs(output: string): PortEntry[] {
  const collector = new EntryCollector();
  for (const line of output.split('\n')) {
    const socket = line.trim().split(/\s+/)[3];
    if (!socket) continue;
    for (const match of line.matchAll(/\("((?:[^"\\]|\\.)*)",pid=(\d+)/g)) {
      collector.add(Number(match[2]), match[1]!, socket);
    }
  }
  return collector.list();
}

/** Parses `netstat -ano` and `tasklist /FO CSV /NH`. */
export function parseWindows(netstat: string, tasklist: string): PortEntry[] {
  const names = new Map<number, string>();
  for (const line of tasklist.split(/\r?\n/)) {
    const match = /^"([^"]*)","(\d+)"/.exec(line);
    if (match) names.set(Number(match[2]), match[1]!);
  }
  const collector = new EntryCollector();
  for (const line of netstat.split(/\r?\n/)) {
    const [protocol, local, remote, , pid] = line.trim().split(/\s+/);
    // The state column is translated on localized Windows. A remote port of 0 means listening.
    if (protocol !== 'TCP' || !local || !remote?.endsWith(':0')) continue;
    collector.add(Number(pid), names.get(Number(pid)) ?? 'unknown', local);
  }
  return collector.list();
}

/** Parses `ps -o pid=,ppid=,args=`. */
export function parsePs(output: string): Map<number, ProcessInfo> {
  const result = new Map<number, ProcessInfo>();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match) result.set(Number(match[1]), { ppid: Number(match[2]), command: match[3]!.trim() });
  }
  return result;
}

/** Parses `lsof -d cwd -F pn`. */
export function parseCwd(output: string): Map<number, string> {
  const result = new Map<number, string>();
  let pid = 0;
  for (const line of output.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n') result.set(pid, line.slice(1));
  }
  return result;
}

/**
 * Pre-forking servers (gunicorn, nginx, node cluster) share one socket between a parent and its
 * workers. Keeps only the parent: killing a worker just makes the parent start another.
 */
export function dropWorkers(entries: PortEntry[], parents: Map<number, number>): PortEntry[] {
  const owners = new Set(entries.map((entry) => `${entry.pid}:${entry.port}`));
  return entries.filter((entry) => !owners.has(`${parents.get(entry.pid)}:${entry.port}`));
}

/** Container runtimes hold every published port themselves, on behalf of the containers. */
export function isContainerRuntime(entry: Pick<PortEntry, 'process'>): boolean {
  return /^(com\.docker\.|docker|orbstack|limactl|colima|vpnkit|podman|gvproxy|rootlesskit|wslrelay)/i.test(entry.process);
}

/** Parses `docker ps --format '{{.ID}}\t{{.Names}}\t{{.Ports}}'` into containers by published TCP port. */
export function parseDocker(output: string): Map<number, Container> {
  const result = new Map<number, Container>();
  for (const line of output.split(/\r?\n/)) {
    const [id, name, ports] = line.split('\t');
    if (!id || !name || !ports) continue;
    // Published ports look like 0.0.0.0:3000->80/tcp, or 0.0.0.0:3000-3002->80-82/tcp for a range.
    for (const match of ports.matchAll(/:(\d+)(?:-(\d+))?->[\d-]+\/tcp/g)) {
      const last = Number(match[2] ?? match[1]);
      for (let port = Number(match[1]); port <= last; port++) result.set(port, { id, name });
    }
  }
  return result;
}

async function listSockets(): Promise<PortEntry[]> {
  if (process.platform === 'win32') {
    const [netstat, tasklist] = await Promise.all([
      run('netstat', ['-ano']),
      run('tasklist', ['/FO', 'CSV', '/NH']),
    ]);
    return parseWindows(netstat, tasklist);
  }
  try {
    return parseLsof(await run('lsof', ['+c0', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn']));
  } catch (error) {
    if (!(error instanceof CommandMissingError) || process.platform !== 'linux') throw error;
  }
  try {
    return parseSs(await run('ss', ['-ltnpH']));
  } catch (error) {
    if (error instanceof CommandMissingError) throw new Error('Install lsof or ss to list ports.');
    throw error;
  }
}

async function readCwds(pids: number[]): Promise<Map<number, string>> {
  if (process.platform !== 'linux') {
    return parseCwd(await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')]));
  }
  const result = new Map<number, string>();
  await Promise.all(
    pids.map(async (pid) => {
      const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
      if (cwd) result.set(pid, cwd);
    }),
  );
  return result;
}

/** Lists every process listening on a TCP port, ordered by port. */
export async function listPorts(): Promise<PortEntry[]> {
  let entries = await listSockets();
  if (entries.length > 0 && process.platform !== 'win32') {
    const pids = [...new Set(entries.map((entry) => entry.pid))];
    // Command lines and folders are extras: the port list is still useful without them.
    const [processes, cwds] = await Promise.all([
      run('ps', ['-ww', '-o', 'pid=,ppid=,args=', '-p', pids.join(',')]).then(parsePs, () => new Map<number, ProcessInfo>()),
      readCwds(pids).catch(() => new Map<number, string>()),
    ]);
    entries = dropWorkers(entries, new Map([...processes].map(([pid, info]) => [pid, info.ppid])));
    for (const entry of entries) {
      entry.command = processes.get(entry.pid)?.command;
      entry.cwd = cwds.get(entry.pid);
    }
  }
  const published = entries.filter(isContainerRuntime);
  if (published.length > 0) {
    const format = '{{.ID}}\t{{.Names}}\t{{.Ports}}';
    const containers = await run('docker', ['ps', '--no-trunc', '--format', format])
      .then(parseDocker, () => new Map<number, Container>());
    for (const entry of published) entry.container = containers.get(entry.port);
  }
  return entries.sort((a, b) => a.port - b.port || a.pid - b.pid);
}
