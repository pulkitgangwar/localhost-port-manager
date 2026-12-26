# Localhost Port Manager

See what is running on every localhost port, right in the VS Code status bar. Open it in the browser or kill it in one click.

![VS Code with the port table open above the status bar, listing five running servers](images/overview.png)

No more `lsof -i :3000` and `kill -9` when a port is already in use.

## Features

### See every port at a glance

The status bar lists the ports in use, with servers from your open workspace first. Hover over it to see what each one is, with links to open or kill it.

![Table of ports with the process name, folder, and Open and Kill links for each](images/tooltip.png)

You see names you recognise: `vite` or `server.js` instead of `node`, along with the folder it was started from.

### Search the full list

Click the status bar item for a searchable list with process IDs and full commands. Press Enter to open a port in the browser, or use the trash icon to kill it.

![Searchable list of ports, grouped into this workspace and other](images/list.png)

System services and editor helpers are hidden to keep the list short. Use the eye icon to show them.

### Kill safely

Kill asks the process to exit cleanly first. If it is still listening after three seconds, you can force it.

![Notification saying worker.js on port 4000 is ignoring the request to stop, with a Force Kill button](images/force-kill.png)

The extension checks that the same process still owns the port before killing it, so an out-of-date list never hits the wrong one.

### Works with Docker

Ports published by a container show the container's name. Kill stops only that container, not Docker itself.

## Commands

Open the Command Palette and type "Port Manager".

| Command | ID | What it does |
|:--|:--|:--|
| Show Running Ports | `portManager.show` | Opens the list |
| Open Port in Browser... | `portManager.open` | Lets you pick a port to open |
| Kill Process on Port... | `portManager.kill` | Lets you pick a port to kill |
| Refresh | `portManager.refresh` | Scans again now |

There are no default shortcuts. To add one, put this in your `keybindings.json`:

```json
{ "key": "ctrl+alt+p", "command": "portManager.show" }
```

## Settings

| Setting | Default | What it does |
|:--|:--|:--|
| `portManager.refreshInterval` | `5` | Seconds between scans while the window is focused. `0` turns automatic scans off. |
| `portManager.maxPortsInStatusBar` | `3` | How many ports to list before showing the rest as a count |
| `portManager.confirmKill` | `false` | Asks before killing |
| `portManager.hideSystemProcesses` | `true` | Hides operating system services |
| `portManager.hiddenProcesses` | Editor helpers and `claude` | Other names to hide. `*` matches anything. |
| `portManager.httpsPorts` | `[443, 8443]` | Ports to open with `https://` |

## Platform support

| Platform | Uses | Status |
|:--|:--|:--|
| macOS | `lsof` | Tested |
| Linux | `lsof`, or `ss` if it is missing | Not yet tested on a real machine |
| Windows | `netstat` and `tasklist` | Not yet tested on a real machine. Does not show folders. |

If you try it on Linux or Windows, please [open an issue](https://github.com/pulkitgangwar/localhost-port-manager/issues) to say how it went.

In a remote, WSL or dev container window, you see the ports on that machine.

## Questions

**Why is a port missing?** It may be hidden, so try the eye icon in the list. Processes that belong to another user may not be listed either, and cannot be killed.

**Why did the process come back?** Something is restarting it, such as a process manager. Stop that instead.

**Does it send any data?** No. It has no telemetry and makes no network requests.

## Development

You need Node.js 24.

```sh
npm install
npm test                    # unit tests
npm run test:integration    # tests inside a real VS Code
npm run package             # builds the .vsix file
```

Press F5 in VS Code to try your changes in a new window. The integration tests download a copy of VS Code. To use one you already have, set `VSCODE_PATH` to its executable.

## License

[MIT](LICENSE)
