import * as vscode from 'vscode';
import {
  describeProcess, escapeMarkdown, isBrowsable, isInFolder, isSystemProcess,
  matchesPattern, projectName, statusText, urlFor,
} from './describe.ts';
import { stopContainer, stopProcess } from './kill.ts';
import { isContainerRuntime, listPorts, type PortEntry } from './ports.ts';

type PortRef = Pick<PortEntry, 'pid' | 'port'>;
type PickerAction = 'open' | 'kill';

interface PortItem extends vscode.QuickPickItem {
  entry?: PortEntry;
}

const OPEN_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('globe'), tooltip: 'Open in Browser' };
const KILL_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Kill Process' };
const REFRESH_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('refresh'), tooltip: 'Refresh' };
const SHOW_HIDDEN_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('eye'), tooltip: 'Show Hidden Processes' };
const HIDE_HIDDEN_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('eye-closed'), tooltip: 'Hide System and Tool Processes' };

const config = () => vscode.workspace.getConfiguration('portManager');
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function isPortRef(value: unknown): value is PortRef {
  const ref = value as PortRef | undefined;
  return typeof ref?.pid === 'number' && typeof ref.port === 'number';
}

class PortManager implements vscode.Disposable {
  private readonly status = vscode.window.createStatusBarItem('portManager.status', vscode.StatusBarAlignment.Right, 100);
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [this.status, this.changed];
  private entries: PortEntry[] = [];
  private scan: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private tooltip = '';
  private disposed = false;

  constructor() {
    this.status.name = 'Port Manager';
    this.status.command = 'portManager.show';
    this.status.text = '$(plug) Ports';
    this.status.show();

    this.disposables.push(
      vscode.commands.registerCommand('portManager.show', () => this.showPicker('open')),
      vscode.commands.registerCommand('portManager.open', (ref?: unknown) =>
        isPortRef(ref) ? this.open(ref) : this.showPicker('open')),
      vscode.commands.registerCommand('portManager.kill', (ref?: unknown) =>
        isPortRef(ref) ? this.kill(ref) : this.showPicker('kill')),
      vscode.commands.registerCommand('portManager.refresh', async () => {
        await this.rescan();
        return this.entries;
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) this.poll();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.render()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('portManager')) {
          this.render();
          this.poll();
        }
      }),
    );
    void this.refresh().then(() => this.schedule());
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    vscode.Disposable.from(...this.disposables).dispose();
  }

  /** Scans now if automatic scanning is on, then keeps going at the configured interval. */
  private poll(): void {
    clearTimeout(this.timer);
    if (config().get('refreshInterval', 5) > 0) void this.refresh().then(() => this.schedule());
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const seconds = config().get('refreshInterval', 5);
    // Unfocused windows stop scanning. Regaining focus starts a new poll.
    if (this.disposed || seconds <= 0 || !vscode.window.state.focused) return;
    this.timer = setTimeout(() => this.poll(), Math.max(seconds, 1) * 1000);
  }

  private refresh(): Promise<void> {
    this.scan ??= listPorts()
      .then((entries) => {
        this.entries = entries;
        this.render();
      })
      .catch((error: unknown) => {
        this.entries = [];
        this.render(errorText(error));
      })
      .finally(() => {
        this.scan = undefined;
      });
    return this.scan;
  }

  /** Waits out a scan that may predate a change, then runs a new one. */
  private async rescan(): Promise<void> {
    await this.scan;
    await this.refresh();
  }

  private inWorkspace(entry: PortEntry): boolean {
    return isInFolder(entry.cwd, vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? []);
  }

  /** Entries to show, with those started from the open workspace first. */
  private visible(includeHidden = false): PortEntry[] {
    const hideSystem = config().get('hideSystemProcesses', true);
    const patterns = config().get<string[]>('hiddenProcesses', []);
    const shown = this.entries.filter(
      (entry) => includeHidden || !(
        (hideSystem && isSystemProcess(entry)) ||
        matchesPattern(entry.process, patterns) ||
        matchesPattern(describeProcess(entry), patterns)
      ),
    );
    return [...shown.filter((entry) => this.inWorkspace(entry)), ...shown.filter((entry) => !this.inWorkspace(entry))];
  }

  private render(error?: string): void {
    if (this.disposed) return;
    const entries = this.visible();
    this.status.text = error
      ? '$(warning) Ports'
      : statusText(entries.map((entry) => entry.port), config().get('maxPortsInStatusBar', 3));
    this.status.accessibilityInformation = {
      label: error ? 'Port Manager could not list ports' : `${entries.length} localhost ports in use`,
      role: 'button',
    };

    const tooltip = error ? `Could not list ports: ${escapeMarkdown(error)}` : this.tooltipFor(entries);
    // Reassigning an identical tooltip closes it while the user is reading it.
    if (tooltip !== this.tooltip) {
      this.tooltip = tooltip;
      const markdown = new vscode.MarkdownString(tooltip, true);
      markdown.isTrusted = { enabledCommands: ['portManager.open', 'portManager.kill'] };
      this.status.tooltip = markdown;
    }
    this.changed.fire();
  }

  private tooltipFor(entries: PortEntry[]): string {
    if (entries.length === 0) return 'Nothing is listening on localhost.';
    const rows = entries.map((entry) => {
      const args = encodeURIComponent(JSON.stringify([{ pid: entry.pid, port: entry.port }]));
      const open = isBrowsable(entry) ? `[$(globe) Open](command:portManager.open?${args} "Open ${entry.port} in the browser")` : '';
      const kill = `[$(trash) Kill](command:portManager.kill?${args} "${entry.container ? 'Stop this container' : `Kill process ${entry.pid}`}")`;
      const project = projectName(entry);
      return `| **${entry.port}** | ${escapeMarkdown(describeProcess(entry))} | ${project ? escapeMarkdown(project) : ''} | ${open} | ${kill} |`;
    });
    return ['| Port | Process | Folder | | |', '|:--|:--|:--|:--|:--|', ...rows].join('\n');
  }

  private toItem(entry: PortEntry): PortItem {
    const project = projectName(entry);
    const command = entry.container ? undefined : entry.command;
    return {
      entry,
      label: `${entry.port}`,
      description: [describeProcess(entry), project, entry.container ? undefined : `PID ${entry.pid}`].filter(Boolean).join('  ·  '),
      detail: command && command.length > 140 ? `${command.slice(0, 139)}…` : command,
      buttons: isBrowsable(entry) ? [OPEN_BUTTON, KILL_BUTTON] : [KILL_BUTTON],
    };
  }

  private showPicker(action: PickerAction): void {
    const picker = vscode.window.createQuickPick<PortItem>();
    let includeHidden = false;

    const update = () => {
      const entries = this.visible(includeHidden);
      const active = picker.activeItems[0]?.entry;
      const mine = entries.filter((entry) => this.inWorkspace(entry));
      const others = entries.filter((entry) => !this.inWorkspace(entry));
      const separator = (label: string): PortItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
      picker.items = [
        ...(mine.length ? [separator('This workspace'), ...mine.map((entry) => this.toItem(entry))] : []),
        ...(others.length ? [separator(mine.length ? 'Other' : 'Running'), ...others.map((entry) => this.toItem(entry))] : []),
      ];
      const previous = picker.items.find((item) => item.entry && item.entry.pid === active?.pid && item.entry.port === active.port);
      if (previous) picker.activeItems = [previous];
      picker.placeholder = entries.length === 0
        ? 'Nothing is listening on localhost'
        : action === 'kill' ? 'Select a port to kill its process' : 'Select a port to open it in the browser';
      picker.buttons = [includeHidden ? HIDE_HIDDEN_BUTTON : SHOW_HIDDEN_BUTTON, REFRESH_BUTTON];
    };
    const busy = async (work: Promise<unknown>) => {
      picker.busy = true;
      await work;
      picker.busy = false;
    };

    picker.title = 'Localhost Ports';
    picker.matchOnDescription = true;
    picker.matchOnDetail = true;
    const subscription = this.changed.event(update);
    picker.onDidTriggerButton((button) => {
      if (button === REFRESH_BUTTON) void busy(this.rescan());
      else {
        includeHidden = !includeHidden;
        update();
      }
    });
    picker.onDidTriggerItemButton(({ item, button }) => {
      if (!item.entry) return;
      if (button === KILL_BUTTON) void busy(this.kill(item.entry));
      else void this.open(item.entry);
    });
    picker.onDidAccept(() => {
      const entry = picker.activeItems[0]?.entry;
      if (!entry) return;
      picker.hide();
      void (action === 'kill' ? this.kill(entry) : this.open(entry));
    });
    picker.onDidHide(() => {
      subscription.dispose();
      picker.dispose();
    });
    update();
    picker.show();
    void busy(this.refresh());
  }

  private find(ref: PortRef): PortEntry | undefined {
    return this.entries.find((entry) => entry.pid === ref.pid && entry.port === ref.port);
  }

  private async open(ref: PortRef): Promise<void> {
    const entry = this.find(ref) ?? { ...ref, addresses: ['*'] };
    await vscode.env.openExternal(vscode.Uri.parse(urlFor(entry, config().get<number[]>('httpsPorts', []))));
  }

  /** Resolves true once the port is free. */
  private async kill(ref: PortRef): Promise<boolean> {
    // Look again first: the list may be stale and the PID may now be a different process.
    await this.rescan();
    const entry = this.find(ref);
    if (!entry) {
      vscode.window.setStatusBarMessage(`$(info) Port ${ref.port} is already free`, 4000);
      return true;
    }
    const name = describeProcess(entry);
    if (entry.pid === process.pid || entry.pid === process.ppid) {
      void vscode.window.showWarningMessage(`Port ${entry.port} belongs to this editor window, so it was not killed.`);
      return false;
    }
    if (!(await this.confirmKill(entry, name))) return false;

    try {
      if (entry.container) {
        await stopContainer(entry.container.id);
        vscode.window.setStatusBarMessage(`$(check) Stopped container ${name} on port ${entry.port}`, 4000);
        return true;
      }
      let stopped = await stopProcess(entry.pid);
      if (!stopped) {
        await this.rescan();
        if (this.find(entry)) {
          const choice = await vscode.window.showWarningMessage(
            `${name} on port ${entry.port} is ignoring the request to stop.`, 'Force Kill');
          if (choice !== 'Force Kill') return false;
          stopped = await stopProcess(entry.pid, { force: true });
        } else stopped = true;
      }
      if (!stopped) throw new Error('it is still running');
      vscode.window.setStatusBarMessage(`$(check) Killed ${name} on port ${entry.port}`, 4000);
      return true;
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not kill ${name} on port ${entry.port}: ${errorText(error)}.`);
      return false;
    } finally {
      await this.rescan();
    }
  }

  private async confirmKill(entry: PortEntry, name: string): Promise<boolean> {
    // A runtime port with no known container would take the whole runtime down.
    const wholeRuntime = !entry.container && isContainerRuntime(entry);
    if (!wholeRuntime && !config().get('confirmKill', false)) return true;
    const detail = wholeRuntime
      ? `${entry.process} runs your containers. Killing it stops all of them, not only the one using this port.`
      : entry.container ? 'This stops the container.' : entry.command;
    const choice = await vscode.window.showWarningMessage(
      `Kill ${name} on port ${entry.port}?`, { modal: true, detail }, 'Kill');
    return choice === 'Kill';
  }
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(new PortManager());
}
