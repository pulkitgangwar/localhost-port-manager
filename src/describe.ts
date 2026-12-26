import { isContainerRuntime, type PortEntry } from './ports.ts';

const RUNTIMES = /^(node|nodejs|bun|deno|python[\d.]*|ruby|php|java|tsx|ts-node)$/i;
/** Runtime flags whose value is the next argument, so it is not mistaken for the script. */
const FLAGS_WITH_VALUE = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions',
  '--env-file', '-cp', '-classpath', '--class-path', '-W', '-X', '-I',
]);

/** Flags followed by source code, which leaves no script to name. */
const INLINE_CODE = /^(-e|--eval|-p|--print|-pe|-c)$/;

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Turns `node /app/node_modules/.bin/vite --port 3000` into `vite`. */
export function describeProcess(entry: Pick<PortEntry, 'process' | 'command' | 'container'>): string {
  if (entry.container) return entry.container.name;
  const tokens = entry.command?.split(/\s+/) ?? [];
  // Some tools install their binary under its version number, which makes a poor label.
  if (tokens[0] && /^[\d.]+$/.test(entry.process)) return baseName(tokens[0]);
  if (!tokens[0] || !RUNTIMES.test(baseName(tokens[0]).replace(/\.exe$/i, ''))) return entry.process;

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if ((token === '-m' || token === '-jar') && tokens[i + 1]) return baseName(tokens[i + 1]!);
    if (INLINE_CODE.test(token)) break;
    if (FLAGS_WITH_VALUE.has(token)) i++;
    else if (!token.startsWith('-') && token !== 'run') {
      // Match on the text up to the next flag, because the project path may contain spaces.
      const script = tokens.slice(i).join(' ').split(' -')[0]!;
      const packages = [...script.matchAll(/node_modules[\\/](?:\.bin[\\/])?((?:@[^\\/\s]+[\\/])?[^\\/\s]+)/g)];
      return packages.at(-1)?.[1] ?? baseName(token);
    }
  }
  return entry.process;
}

/** Name of the folder the process was started in, or undefined when it says nothing useful. */
export function projectName(entry: Pick<PortEntry, 'process' | 'cwd'>): string | undefined {
  if (isContainerRuntime(entry)) return 'Docker';
  return entry.cwd && entry.cwd !== '/' ? baseName(entry.cwd) : undefined;
}

const LINUX_SYSTEM = new Set(['sshd', 'systemd', 'systemd-resolve', 'cupsd', 'rpcbind', 'avahi-daemon', 'dnsmasq']);
const WINDOWS_SYSTEM = new Set([
  'system', 'svchost.exe', 'lsass.exe', 'wininit.exe', 'services.exe', 'spoolsv.exe', 'unknown',
]);

export function isSystemProcess(entry: PortEntry, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'darwin') return /^\/(System|usr\/libexec|usr\/sbin)\//.test(entry.command ?? '');
  if (platform === 'win32') return WINDOWS_SYSTEM.has(entry.process.toLowerCase());
  return LINUX_SYSTEM.has(entry.process);
}

export function matchesPattern(name: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    const source = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*');
    return new RegExp(`^${source}$`, 'i').test(name);
  });
}

/** False for servers that never speak HTTP, where opening a browser tab is pointless. */
export function isBrowsable(entry: Pick<PortEntry, 'process'>): boolean {
  return !/^(postgres|redis-server|valkey-server|mysqld|mariadbd|mongod|memcached)(\.exe)?$/i.test(entry.process);
}

export function urlFor(entry: Pick<PortEntry, 'port' | 'addresses'>, httpsPorts: readonly number[]): string {
  const reachable = entry.addresses.some((address) => ['*', '0.0.0.0', '::', '127.0.0.1', '::1'].includes(address));
  const address = entry.addresses[0] ?? 'localhost';
  const host = reachable ? 'localhost' : address.includes(':') ? `[${address}]` : address;
  return `${httpsPorts.includes(entry.port) ? 'https' : 'http'}://${host}:${entry.port}`;
}

export function isInFolder(cwd: string | undefined, folders: readonly string[]): boolean {
  return !!cwd && folders.some((folder) => cwd === folder || cwd.startsWith(folder.replace(/\/?$/, '/')));
}

export function statusText(ports: readonly number[], max: number): string {
  const unique = [...new Set(ports)];
  if (unique.length === 0) return '$(plug) No ports';
  if (max < 1) return `$(plug) ${unique.length}`;
  const rest = unique.length - max;
  return `$(plug) ${unique.slice(0, max).join(', ')}${rest > 0 ? ` +${rest}` : ''}`;
}

/** Escapes text for a trusted Markdown table cell. Process titles are not under our control. */
export function escapeMarkdown(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[\\`*_{}[\]()#+\-.!|<>~$&:]/g, (char) => `&#${char.charCodeAt(0)};`);
}
