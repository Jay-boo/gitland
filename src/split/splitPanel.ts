import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { Repo } from '../git/repo';
import { getProvider } from '../providers';
import { ticketPrefix } from '../providers/ticketPrefix.pure';
import { streamModel } from '../commitMessage';
import { config, errorMessage } from '../util';
import { log } from '../log';
import { createPanel, webviewHtml, webviewOptions, pageIcon } from '../views/webviewHtml';
import { capture } from '../devCapture';
import { applyPlan, parseGroups, SplitError, Unit, unitsFromDiff } from './splitCommits.pure';

type Message =
  | { type: 'ready' | 'refresh' | 'plan' | 'stopPlan' | 'showGraph' }
  | { type: 'create'; version: number; groups: { message: string; ids: string[] }[] };

/** Characters of one unit shown to the AI, and on the page. */
const MAX_UNIT_AI = 1500;
const MAX_UNIT_PAGE = 20000;

/** "Split into commits": the working tree's changes as units (hunks), grouped by the AI, committed one group at a time. */
export class SplitPanel {
  private static current?: SplitPanel;
  private units: Unit[] = [];
  private planning?: vscode.CancellationTokenSource;
  private planRun = 0;
  /** Bumped at each read of the changes: a plan or a Create made for an older read is refused. */
  private version = 0;
  private busy = false;

  static show(context: vscode.ExtensionContext, repo: Repo): void {
    const open = SplitPanel.current;
    if (open && open.repo.root === repo.root) {
      open.panel.reveal();
      open.load();
      return;
    }
    open?.panel.dispose();
    const panel = createPanel('gitland.split', 'Split into commits', vscode.ViewColumn.Active, { ...webviewOptions(context.extensionUri), retainContextWhenHidden: true });
    panel.iconPath = pageIcon(context.extensionUri, 'changes');
    SplitPanel.current = new SplitPanel(context, panel, repo);
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private readonly repo: Repo,
  ) {
    panel.webview.html = webviewHtml(panel.webview, context.extensionUri, {
      view: 'split',
      title: 'Split into commits',
      body: '<main id="page"></main>',
      script: 'split.js',
      styles: ['list.css', 'ticket.css', 'split.css'],
      bodyClass: 'ticket-page',
      restore: { kind: 'split', repoRoot: repo.root },
    });
    panel.webview.onDidReceiveMessage((m: Message) => this.onMessage(m).catch((e) => vscode.window.showErrorMessage(`Gitland: ${errorMessage(e)}`)));
    panel.onDidDispose(() => {
      this.planning?.cancel();
      if (SplitPanel.current === this) {
        SplitPanel.current = undefined;
      }
    });
  }

  private post(m: unknown): void {
    capture('split', 'message', m);
    this.panel.webview.postMessage(m);
  }

  /** Why the split cannot run now, if so. */
  private async blocked(): Promise<string | undefined> {
    const op = await this.repo.operation();
    if (op) {
      return `A ${op.kind} is in progress: finish or abort it first.`;
    }
    if ((await this.repo.exec(['ls-files', '-u'])).trim()) {
      return 'Some files are in conflict: resolve them first.';
    }
    if (!(await this.repo.exec(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '')).trim()) {
      return 'The repository has no commit yet: make a first commit, then split the rest.';
    }
    return undefined;
  }

  /**
   * git with the bytes as they are: read and fed as latin1 (one char per byte), so files in another
   * encoding than UTF-8 are committed unchanged. Text for the page / the AI goes through `utf8()`.
   */
  private git(args: string[], input?: string, env?: Record<string, string>): Promise<string> {
    return new Promise((resolve, reject) => {
      const proc = spawn('git', args, { cwd: this.repo.root, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      proc.stdout.on('data', (d: Buffer) => out.push(d));
      proc.stderr.on('data', (d: Buffer) => err.push(d));
      proc.on('error', reject);
      proc.on('close', (code) =>
        code === 0 ? resolve(Buffer.concat(out).toString('latin1')) : reject(new Error(Buffer.concat(err).toString('utf8').trim() || `git ${args[0]} exited with code ${code}`)),
      );
      proc.stdin.on('error', () => undefined);
      proc.stdin.end(Buffer.from(input ?? '', 'latin1'));
    });
  }

  /**
   * Every change against HEAD, staged or not, untracked files included, as units. They are read with a
   * temporary copy of the index (its sparse-checkout / assume-unchanged flags kept), with the untracked
   * files added there as intent-to-add: the real index is left alone.
   */
  private async readUnits(): Promise<Unit[]> {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gitland-split-'));
    const tmp = path.join(dir, 'index');
    const env = { GIT_INDEX_FILE: tmp };
    try {
      const rel = (await this.git(['rev-parse', '--git-path', 'index'])).trim();
      const real = path.isAbsolute(rel) ? rel : path.join(this.repo.root, rel);
      if (fs.existsSync(real)) {
        await fs.promises.copyFile(real, tmp);
      } else {
        await this.git(['read-tree', 'HEAD'], undefined, env);
      }
      // Untracked files; a folder (ending in "/") is a nested repository: left out.
      const untracked = (await this.git(['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter((p) => p && !p.endsWith('/'));
      for (let i = 0; i < untracked.length; i += 200) {
        await this.git(['add', '-N', '--', ...untracked.slice(i, i + 200)], undefined, env);
      }
      // The diff's shape is fixed whatever the user's git config (prefixes, context lines).
      const patch = await this.git(
        ['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', 'HEAD', '-M', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', '-U3', '--inter-hunk-context=0'],
        undefined,
        env,
      );
      return unitsFromDiff(patch);
    } finally {
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async load(): Promise<void> {
    if (this.busy) {
      return;
    }
    // The units are about to be numbered again: a plan going on would point at other changes.
    this.planning?.cancel();
    const version = ++this.version;
    this.post({ type: 'loading' });
    try {
      const why = await this.blocked();
      if (why) {
        this.units = [];
        return this.post({ type: 'init', version, units: [], blocked: why });
      }
      this.units = await this.readUnits();
      if (version !== this.version) {
        return;
      }
      this.post({
        type: 'init',
        version,
        branch: await this.repo.currentBranch(),
        units: this.units.map((u) => ({ id: u.id, path: utf8(u.path), label: utf8(u.label), added: u.added, deleted: u.deleted, whole: u.whole, text: utf8(shown(u, MAX_UNIT_PAGE)) })),
      });
    } catch (e) {
      log.error('Split into commits: reading the changes failed', e);
      this.post({ type: 'init', version, units: [], blocked: errorMessage(e) });
    }
  }

  private async onMessage(m: Message): Promise<void> {
    switch (m.type) {
      case 'ready':
      case 'refresh':
        return this.load();
      case 'plan':
        return this.plan();
      case 'stopPlan':
        this.planning?.cancel();
        return;
      case 'create':
        return this.create(m.version, m.groups);
      case 'showGraph':
        await vscode.commands.executeCommand('gitland.showGraph', { repoRoot: this.repo.root });
        return;
    }
  }

  /** The AI's grouping, streamed: commits in order, each with its message. */
  private async plan(): Promise<void> {
    this.planning?.cancel();
    const cts = (this.planning = new vscode.CancellationTokenSource());
    const run = ++this.planRun;
    const version = this.version;
    const units = this.units;
    const ids = units.map((u) => u.id);
    this.post({ type: 'planStart', run, version });
    try {
      if (!units.length) {
        throw new Error('No changes to split.');
      }
      const branch = await this.repo.currentBranch();
      const [recent, ticketId, ticketTitle, provider] = await Promise.all([
        this.repo.exec(['log', '-12', '--no-merges', '--format=%s']).catch(() => ''),
        branch ? this.repo.getConfig(`branch.${branch}.gitlandTicket`) : Promise.resolve(undefined),
        branch ? this.repo.getConfig(`branch.${branch}.gitlandTicketTitle`) : Promise.resolve(undefined),
        getProvider(this.repo, this.context.secrets).catch(() => undefined),
      ]);
      const ticket = ticketId ? `${ticketPrefix(provider)}${ticketId}${ticketTitle ? ` "${ticketTitle}"` : ''}` : '';
      const extra = config('changes.commitMessageInstructions', '').trim();
      const heads = units.map((u) => `### ${u.id} ${utf8(u.path)} (${utf8(u.label)}, +${u.added} -${u.deleted})`);
      // The prompt for a size: every unit named, their lines while there is room.
      const prompt = (maxChars: number) => {
        const intro = [
          'Split these uncommitted changes into commits that a reviewer can follow, one purpose each.',
          'The changes are cut into units (U1, U2…): a hunk of a file, or a whole file.',
          'Answer with one line per commit, in the order to commit them, nothing else:',
          'COMMIT U1,U4 :: <commit message first line>',
          'Rules:',
          '- Every unit in exactly one commit. 2 to 8 commits when the changes serve different purposes (a feature, a refactor, a fix, tests, docs, config, formatting): keep them apart. One commit only when everything is one small change.',
          '- Order: what other changes depend on first (models, helpers, config), then what uses them, then tests and docs. Each commit should make sense on its own.',
          '- Hunks of the same file may go to different commits when they serve different purposes.',
          '- Messages: imperative mood, at most 72 characters, in the style of the recent commit messages below (language, prefixes such as "feat:" / "fix:").',
          ticket ? `- The work is for ticket ${ticket}: end each message with ${ticket.split(' ')[0]}.` : '',
          extra ? `- ${extra}` : '',
          '',
          branch ? `Branch: ${branch}` : '',
          recent.trim() ? `Recent commit messages:\n${recent.trim()}` : '',
          '',
          'Units:',
        ]
          .filter((l) => l !== '')
          .join('\n');
        let budget = maxChars - intro.length - heads.join('\n').length - 200;
        const per = Math.max(300, Math.min(MAX_UNIT_AI, Math.floor(budget / units.length)));
        const listing = units.map((u, i) => {
          const body = utf8(shown(u, per));
          if (budget - body.length < 0) {
            return heads[i];
          }
          budget -= body.length;
          return `${heads[i]}\n${body}`;
        });
        // The format again at the end: small models follow the last thing they read.
        const outro = [
          '',
          `Now answer: one line per commit, each starting with COMMIT and the unit ids (${ids.slice(0, 3).join(', ')}…), then " :: " and the message. Every unit from ${ids[0]} to ${ids[ids.length - 1]} in exactly one line. For example:`,
          `COMMIT ${ids.slice(0, 2).join(',')} :: feat: add the export job`,
          'Nothing else: no intro, no explanation.',
        ].join('\n');
        return `${intro}\n${listing.join('\n')}\n${outro}`;
      };
      const ask = (p: (maxChars: number) => string) =>
        streamModel(p, 'Gitland splits your changes into commits.', (t) => this.post({ type: 'plan', run, groups: parseGroups(t, ids) }), cts.token);
      let text = await ask(prompt);
      let groups = parseGroups(text, ids, !cts.token.isCancellationRequested);
      if (!groups.length && !cts.token.isCancellationRequested) {
        // Not in the format (messages without unit ids, often): once more, saying what was wrong.
        log.info(`Split into commits: answer not in the format, asking again (${text.slice(0, 200)})`);
        text = await ask((n) => `${prompt(n - 400)}\n\nYour previous answer listed messages without the unit ids, so it could not be used. Every line must start with COMMIT and the unit ids.`);
        groups = parseGroups(text, ids, !cts.token.isCancellationRequested);
      }
      if (!groups.length && !cts.token.isCancellationRequested) {
        throw new Error(`The AI gave no plan${text.trim() ? `: "${text.trim().slice(0, 160)}"` : ''}. Plan again, or start from one commit per file.`);
      }
      this.post({ type: 'plan', run, groups, done: true });
    } catch (e) {
      const msg = errorMessage(e);
      this.post({ type: 'plan', run, done: true, error: cts.token.isCancellationRequested ? undefined : /consent|permission|not allowed/i.test(msg) ? 'Allow Gitland to use the language model.' : msg });
    } finally {
      if (this.planning === cts) {
        this.planning = undefined;
      }
      cts.dispose();
    }
  }

  /** Makes the commits, after checking the changes did not move since they were read. */
  private async create(version: number, groups: { message: string; ids: string[] }[]): Promise<void> {
    if (this.busy) {
      return;
    }
    if (version !== this.version) {
      this.post({ type: 'created', done: 0, error: 'The changes were read again since this plan was made: plan again.' });
      return;
    }
    this.planning?.cancel();
    this.busy = true;
    this.post({ type: 'creating' });
    let done = 0;
    let error: string | undefined;
    try {
      const why = await this.blocked();
      if (why) {
        throw new Error(why);
      }
      const now = new Map((await this.readUnits()).map((u) => [u.id, u]));
      const byId = new Map(this.units.map((u) => [u.id, u]));
      const plan = groups
        .map((g) => ({ message: g.message, units: g.ids.map((id) => byId.get(id)).filter((u): u is Unit => !!u) }))
        .filter((g) => g.units.length);
      const moved = plan.some((g) => g.units.some((u) => now.get(u.id)?.text !== u.text || now.get(u.id)?.path !== u.path));
      if (moved || now.size !== byId.size) {
        throw new Error('The changes moved since they were read: refresh, then plan again.');
      }
      done = await applyPlan((args, input) => this.git(args, input), plan);
    } catch (e) {
      done = e instanceof SplitError ? e.done : done;
      error = errorMessage(e);
      log.error('Split into commits failed', e);
    } finally {
      this.busy = false;
      this.repo.invalidate();
    }
    this.post({ type: 'created', done, error });
    await this.load();
  }
}

/** Text read as latin1 (bytes), shown as UTF-8. */
function utf8(s: string): string {
  return Buffer.from(s, 'latin1').toString('utf8');
}

/** A unit's lines for the AI or the page: binary data left out, long ones cut. */
function shown(u: Unit, max: number): string {
  const text = u.text.includes('GIT binary patch') ? `${u.header}\n(binary file)` : u.text;
  return text.length > max ? `${text.slice(0, max)}\n[… ${text.length - max} more characters]` : text;
}
