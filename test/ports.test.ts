import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { stopProcess } from '../src/kill.ts';
import { dropWorkers, listPorts, parseCwd, parseDocker, parseLsof, parsePs, parseSs, parseWindows } from '../src/ports.ts';

test('lsof: merges IPv4 and IPv6 sockets and unescapes names', () => {
  const output = [
    'p796', 'credis-server', 'f6', 'n127.0.0.1:6379', 'f7', 'n[::1]:6379',
    'p900', 'cCode\\x20Helper\\x20(Plugin)', 'f9', 'n*:7000', 'f10', 'n*:7000', 'f11', 'n*:5000', '',
  ].join('\n');
  assert.deepEqual(parseLsof(output), [
    { port: 6379, pid: 796, process: 'redis-server', addresses: ['127.0.0.1', '::1'] },
    { port: 7000, pid: 900, process: 'Code Helper (Plugin)', addresses: ['*'] },
    { port: 5000, pid: 900, process: 'Code Helper (Plugin)', addresses: ['*'] },
  ]);
  assert.deepEqual(parseLsof(''), []);
});

test('ss: reads every process on a socket and skips sockets without one', () => {
  const output = [
    'LISTEN 0 511 *:3000 *:* users:(("node",pid=123,fd=20))',
    'LISTEN 0 128 127.0.0.53%lo:53 0.0.0.0:*',
    'LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=11,fd=6),("nginx",pid=10,fd=6))',
    'LISTEN 0 128 [::1]:631 [::]:* users:(("cupsd",pid=5,fd=7))',
  ].join('\n');
  assert.deepEqual(parseSs(output).map((e) => [e.port, e.pid, e.process, e.addresses]), [
    [3000, 123, 'node', ['*']],
    [80, 11, 'nginx', ['0.0.0.0']],
    [80, 10, 'nginx', ['0.0.0.0']],
    [631, 5, 'cupsd', ['::1']],
  ]);
});

test('windows: finds listeners even when the state column is translated', () => {
  const netstat = [
    'Aktive Verbindungen', '',
    '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
    '  TCP    0.0.0.0:3000           0.0.0.0:0              ABHÖREN          4321',
    '  TCP    [::]:3000              [::]:0                 ABHÖREN          4321',
    '  TCP    127.0.0.1:50000        127.0.0.1:3000         HERGESTELLT      99',
    '  UDP    0.0.0.0:5353           *:*                                     77',
  ].join('\r\n');
  assert.deepEqual(parseWindows(netstat, '"node.exe","4321","Console","1","50,000 K"\r\n'), [
    { port: 3000, pid: 4321, process: 'node.exe', addresses: ['0.0.0.0', '::'] },
  ]);
});

test('docker: maps published ports and ranges, ignoring UDP and unpublished ports', () => {
  const containers = parseDocker([
    'abc\tweb\t0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 9000/tcp',
    'def\tmulti\t0.0.0.0:3000-3002->3000-3002/tcp, 0.0.0.0:5353->5353/udp',
    'ghi\tworker\t',
  ].join('\n'));
  assert.deepEqual([...containers].map(([port, c]) => [port, c.name]), [
    [8080, 'web'], [3000, 'multi'], [3001, 'multi'], [3002, 'multi'],
  ]);
});

test('ps and cwd output', () => {
  assert.deepEqual([...parsePs('  10     1 nginx: master process\n   11 10 nginx: worker process\n')], [
    [10, { ppid: 1, command: 'nginx: master process' }],
    [11, { ppid: 10, command: 'nginx: worker process' }],
  ]);
  assert.deepEqual([...parseCwd('p10\nfcwd\nn/srv/my app\n')], [[10, '/srv/my app']]);
});

test('keeps the parent of a worker group, and unrelated processes sharing a port', () => {
  const entry = (pid: number, port: number) => ({ pid, port, process: 'x', addresses: ['*'] });
  const entries = [entry(10, 80), entry(11, 80), entry(20, 80), entry(11, 9000)];
  const kept = dropWorkers(entries, new Map([[10, 1], [11, 10], [20, 1]]));
  assert.deepEqual(kept.map((e) => [e.pid, e.port]), [[10, 80], [20, 80], [11, 9000]]);
});

function serve(script: string) {
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  return once(child.stdout, 'data').then(([data]) => ({ child, port: Number(String(data)) }));
}
const SERVER = `const s = require('http').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port));`;

test('live: lists a real server, then stops it', async () => {
  const { child, port } = await serve(SERVER);
  const entry = (await listPorts()).find((e) => e.port === port);
  assert.equal(entry?.pid, child.pid);
  assert.deepEqual(entry?.addresses, ['127.0.0.1']);
  if (process.platform !== 'win32') assert.equal(entry?.cwd, process.cwd());
  assert.equal(await stopProcess(child.pid!), true);
  assert.equal((await listPorts()).some((e) => e.port === port), false);
});

test('live: reports a process that ignores SIGTERM, then force kills it', { skip: process.platform === 'win32' }, async () => {
  const { child } = await serve(`process.on('SIGTERM', () => {}); ${SERVER}`);
  assert.equal(await stopProcess(child.pid!, { timeoutMs: 200 }), false);
  assert.equal(await stopProcess(child.pid!, { force: true }), true);
});
