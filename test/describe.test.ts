import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeProcess, escapeMarkdown, isInFolder, isSystemProcess, matchesPattern, projectName, statusText, urlFor,
} from '../src/describe.ts';
import { isContainerRuntime } from '../src/ports.ts';

test('names the tool instead of the runtime', () => {
  const cases: [string, string, string][] = [
    ['node', 'node /app/node_modules/.bin/vite --port 3000', 'vite'],
    ['node', 'node /My Projects/app/node_modules/.bin/vite', 'vite'],
    ['node', '/opt/node/bin/node /app/node_modules/.pnpm/next@15.0.0/node_modules/next/dist/bin/next dev', 'next'],
    ['node', 'node /app/node_modules/@nestjs/cli/bin/nest.js start', '@nestjs/cli'],
    ['node', 'node --require /app/node_modules/tsx/dist/preflight.cjs --import file:///x/loader.mjs src/server.ts', 'server.ts'],
    ['node', 'node -e const s = 1', 'node'],
    ['Python', 'python3 -c import http.server', 'Python'],
    ['node', 'node', 'node'],
    ['node', 'next-server (v15.1.0)', 'node'],
    ['Python', '/opt/homebrew/Python.app/Contents/MacOS/Python -m http.server 8000', 'http.server'],
    ['java', 'java -cp /lib/a.jar -jar /srv/build/api.jar', 'api.jar'],
    ['bun', 'bun run dev', 'dev'],
    ['2.1.358', 'claude', 'claude'],
    ['postgres', '/opt/bin/postgres -D /data', 'postgres'],
    ['node.exe', '', 'node.exe'],
  ];
  for (const [process, command, expected] of cases) assert.equal(describeProcess({ process, command }), expected, command);
  assert.equal(describeProcess({ process: 'com.docker.backend', container: { id: 'a', name: 'web' } }), 'web');
});

test('project names', () => {
  assert.equal(projectName({ process: 'node', cwd: '/Users/me/shop' }), 'shop');
  assert.equal(projectName({ process: 'node', cwd: '/' }), undefined);
  assert.equal(projectName({ process: 'com.docker.backend', cwd: '/x/Data' }), 'Docker');
});

test('system processes, hidden patterns and container runtimes', () => {
  const entry = { port: 1, pid: 1, addresses: [], process: 'ControlCenter' };
  assert.equal(isSystemProcess({ ...entry, command: '/System/Library/CoreServices/ControlCenter.app/x' }, 'darwin'), true);
  assert.equal(isSystemProcess({ ...entry, command: '/Users/me/System/app' }, 'darwin'), false);
  assert.equal(isSystemProcess({ ...entry, process: 'svchost.exe' }, 'win32'), true);
  assert.equal(matchesPattern('Code Helper (Plugin)', ['code helper*']), true);
  assert.equal(matchesPattern('node', ['code helper*', 'n.de']), false);
  assert.equal(isContainerRuntime({ process: 'docker-proxy' }), true);
  assert.equal(isContainerRuntime({ process: 'node' }), false);
});

test('urls', () => {
  assert.equal(urlFor({ port: 3000, addresses: ['*'] }, []), 'http://localhost:3000');
  assert.equal(urlFor({ port: 3000, addresses: ['192.168.1.5', '127.0.0.1'] }, []), 'http://localhost:3000');
  assert.equal(urlFor({ port: 3000, addresses: ['192.168.1.5'] }, []), 'http://192.168.1.5:3000');
  assert.equal(urlFor({ port: 3000, addresses: ['fe80::1'] }, []), 'http://[fe80::1]:3000');
  assert.equal(urlFor({ port: 8443, addresses: ['::1'] }, [8443]), 'https://localhost:8443');
});

test('workspace matching does not confuse sibling folders', () => {
  assert.equal(isInFolder('/w/app/api', ['/w/app']), true);
  assert.equal(isInFolder('/w/app', ['/w/app']), true);
  assert.equal(isInFolder('/w/app-old', ['/w/app']), false);
  assert.equal(isInFolder(undefined, ['/w/app']), false);
});

test('status bar text', () => {
  assert.equal(statusText([], 3), '$(plug) No ports');
  assert.equal(statusText([3000, 3000, 5173], 3), '$(plug) 3000, 5173');
  assert.equal(statusText([1, 2, 3, 4, 5], 3), '$(plug) 1, 2, 3 +2');
  assert.equal(statusText([1, 2], 0), '$(plug) 2');
});

test('a hostile process title cannot add links, icons or table cells to the trusted tooltip', () => {
  const escaped = escapeMarkdown('[x](command:portManager.kill?1) | $(trash) <b>\n`y`');
  assert.doesNotMatch(escaped, /[[\]()|<>`$:\n]/);
});
