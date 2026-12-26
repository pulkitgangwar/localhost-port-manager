const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const vscode = require('vscode');

exports.run = async () => {
  const id = `${require('../../package.json').publisher}.localhost-port-manager`;
  await vscode.extensions.getExtension(id).activate();
  const commands = await vscode.commands.getCommands(true);
  for (const name of ['show', 'open', 'kill', 'refresh']) assert.ok(commands.includes(`portManager.${name}`), name);

  const script = `const s = require('http').createServer().listen(0, () => console.log(s.address().port));`;
  const child = spawn('node', ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = Number(String((await once(child.stdout, 'data'))[0]));
  const exited = once(child, 'exit');

  try {
    const find = async () => (await vscode.commands.executeCommand('portManager.refresh')).find((e) => e.port === port);
    assert.equal((await find())?.pid, child.pid, 'lists the server');

    // A stale PID must not be killed, even though the port matches.
    await vscode.commands.executeCommand('portManager.kill', { pid: process.pid, port });
    assert.equal((await find())?.pid, child.pid, 'survives a stale reference');

    assert.equal(await vscode.commands.executeCommand('portManager.kill', { pid: child.pid, port }), true);
    await exited;
    assert.equal(await find(), undefined, 'port is free');
  } finally {
    child.kill('SIGKILL');
  }

  await vscode.commands.executeCommand('portManager.show');
  await vscode.commands.executeCommand('workbench.action.closeQuickOpen');

  if (process.env.TEST_CONTAINER_PORT) {
    const containerPort = Number(process.env.TEST_CONTAINER_PORT);
    const list = () => vscode.commands.executeCommand('portManager.refresh');
    const entry = (await list()).find((e) => e.port === containerPort);
    assert.ok(entry?.container, 'finds the container');
    assert.equal(await vscode.commands.executeCommand('portManager.kill', { pid: entry.pid, port: containerPort }), true);
    assert.equal((await list()).some((e) => e.port === containerPort), false, 'container port is free');
    console.log(`stopped container ${entry.container.name}`);
  }
  console.log('integration suite passed');
};
