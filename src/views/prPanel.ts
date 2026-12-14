import * as path from 'path';
import * as vscode from 'vscode';
import { RepoManager } from '../git/repoManager';
import { Repo } from '../git/repo';
import { AvatarService } from '../avatars';
import { getProvider } from '../providers';
import { Provider, PullRequestDetails, ReviewVote } from '../providers/types';
import { checkoutPullRequest } from '../commands/pullRequests';
import { log } from '../log';
import { prTour, TourResult } from '../tour/prTour';
import { tourMarkdown } from '../tour/prTour.pure';
import { errorMessage } from '../util';
import { createPanel, webviewHtml, webviewOptions, pageIcon } from './webviewHtml';
import { ComparePanel } from './comparePanel';
import { TicketPanel } from './ticketPanel';
import { capture } from '../devCapture';
import { closesHostWorkItems, ticketPrefix } from '../providers/ticketPrefix.pure';
import { preReview, PreReviewResult } from '../review/preReview';
import { commentableLines, reviewComments } from '../review/preReview.pure';
import { openReviewFile, ReviewSession } from '../review/reviewSession';

type Message =
  | { type: 'ready' | 'refresh' | 'checkout' | 'open' | 'copy' | 'files' }
  | { type: 'openUrl'; url: string }
  | { type: 'showCommit'; sha: string }
  | { type: 'showTicket'; id: string }
  | { type: 'tour' | 'stopTour' | 'copyTour' }
  | { type: 'tourAt'; path: string; start?: number; end?: number }
  | { type: 'vote'; vote: ReviewVote }
  | { type: 'requestReview' }
  | { type: 'comment'; text: string; threadId?: string }
  | { type: 'resolve'; threadId: string; resolved: boolean }
  | { type: 'publish' | 'abandon' | 'complete' }
  | { type: 'aiReview' | 'stopReview' | 'postReview' }
  | { type: 'openAt'; path: string; line?: number };

/** A pull request in an editor tab: description, reviewers and votes, work items, commits, discussion. */
export class PrPanel {
  private static readonly panels = new Map<string, PrPanel>();
  /** The tour going on (stopped by a new one, Stop, or closing the tab), its run id, its last result. */
  private touring?: vscode.CancellationTokenSource;
  private tourRun = 0;
  private tour?: TourResult & { head: string };
  private details?: PullRequestDetails;
  private readonly reviews = new ReviewSession((m) => this.post(m));
  /** The last review that finished, with the commits it read: what "Post to PR" sends. */
  private lastReview?: { result: PreReviewResult; base: string; head: string; posted?: boolean };

  static show(context: vscode.ExtensionContext, repos: RepoManager, avatars: AvatarService, id: string): void {
    const open = PrPanel.panels.get(id);
    if (open) {
      open.panel.reveal();
      open.load();
      return;
    }
    const panel = createPanel('gitland.pullRequest', `PR ${id}`, vscode.ViewColumn.Active, {
      ...webviewOptions(context.extensionUri),
      retainContextWhenHidden: true,
    });
    panel.iconPath = pageIcon(context.extensionUri, 'pr');
    PrPanel.panels.set(id, new PrPanel(context, repos, avatars, panel, id));
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly repos: RepoManager,
    private readonly avatars: AvatarService,
    private readonly panel: vscode.WebviewPanel,
    private readonly id: string,
  ) {
    panel.webview.html = webviewHtml(panel.webview, context.extensionUri, {
      view: 'pr',
      title: `PR ${id}`,
      body: '<main id="page"></main>',
      script: ['md.js', 'review.js', 'pr.js'],
      styles: ['list.css', 'ticket.css', 'pr.css', 'review.css'],
      bodyClass: 'ticket-page',
      restore: { kind: 'pr', id },
    });
    panel.onDidDispose(() => this.touring?.cancel());
    panel.webview.onDidReceiveMessage((m: Message) => this.onMessage(m));
    panel.onDidDispose(() => {
      this.reviews.stop();
      PrPanel.panels.delete(id);
    });
  }

  private post(m: unknown): void {
    capture('pr', 'message', m);
    this.panel.webview.postMessage(m);
  }

  private async load(): Promise<void> {
    const repo = await this.repos.activeRepo(false);
    const provider = repo && (await getProvider(repo, this.context.secrets));
    if (!repo || !provider?.getPullRequestDetails) {
      return this.post({ type: 'error', message: 'Open a repository with an Azure DevOps, GitHub or GitLab remote.' });
    }
    this.post({ type: 'loading' });
    try {
      const [d, current] = await Promise.all([provider.getPullRequestDetails(this.id), repo.currentBranch()]);
      this.details = d;
      this.panel.title = `${d.pr.label} ${d.pr.title}`;
      this.post({
        type: 'details',
        details: d,
        current,
        prefix: ticketPrefix(provider),
        can: { vote: !!provider.votePullRequest, requestReview: !!provider.requestMyReview, comment: !!provider.commentPullRequest, postReview: !!provider.postReview, resolve: !!provider.resolveThread, update: !!provider.updatePullRequest, kind: provider.kind },
      });
      provider
        .pipelineRuns?.({ prId: this.id, max: 20 })
        .then((runs) => this.post({ type: 'checks', runs }))
        .catch((e) => log.info(`PR ${this.id}: checks unavailable (${errorMessage(e)})`));
    } catch (e) {
      log.error(`Pull request ${this.id} failed to load`, e);
      this.post({ type: 'error', message: errorMessage(e) });
    }
  }

  /**
   * Tour of the pull request: the order to read its changes in, from the AI, over its branch as pushed.
   * Each run has an id on its messages: the page drops those of a run it no longer shows.
   */
  private async startTour(repo: Repo, d: PullRequestDetails): Promise<void> {
    this.touring?.cancel();
    const cts = (this.touring = new vscode.CancellationTokenSource());
    const run = ++this.tourRun;
    this.post({ type: 'tourStart', run });
    try {
      const remote = (await repo.defaultRemote()) ?? 'origin';
      await repo.exec(['fetch', remote, d.pr.sourceBranch, d.pr.targetBranch]).catch(() => undefined);
      const head = `${remote}/${d.pr.sourceBranch}`;
      if (!(await repo.exec(['rev-parse', '--verify', '--quiet', head]).catch(() => '')).trim()) {
        throw new Error(`${d.pr.sourceBranch} is not on ${remote} (a pull request from a fork?): check it out first.`);
      }
      const update = (r: TourResult) => {
        if (run === this.tourRun) {
          this.tour = { ...r, head };
        }
        this.post({ type: 'tourUpdate', run, steps: r.steps, skipped: r.skipped });
      };
      const r = await prTour(repo, { base: `${remote}/${d.pr.targetBranch}`, head, title: d.pr.title, description: d.description }, update, cts.token);
      if (run === this.tourRun) {
        this.tour = { ...r, head };
      }
      this.post({ type: 'tourDone', run, steps: r.steps, skipped: r.skipped, stopped: cts.token.isCancellationRequested });
    } catch (e) {
      const msg = errorMessage(e);
      this.post({ type: 'tourDone', run, error: /consent|permission|not allowed/i.test(msg) ? 'Allow Gitland to use the language model.' : msg });
    } finally {
      if (this.touring === cts) {
        this.touring = undefined;
      }
      cts.dispose();
    }
  }

  /** A step's location: the file's diff (merge base ↔ pull request), beside the page, at the lines. */
  private async openTourAt(repo: Repo, rel: string, start?: number, end?: number): Promise<void> {
    const t = this.tour!;
    if (!t.files.includes(rel)) {
      return;
    }
    const at = (p: string) => vscode.Uri.file(path.join(repo.root, p));
    const from = Math.max(0, (start ?? 1) - 1);
    const to = Math.max(from, (end ?? start ?? 1) - 1);
    // To the start of the line after the range: its last line is selected too.
    const options = { viewColumn: vscode.ViewColumn.Beside, preview: true, selection: new vscode.Range(from, 0, to + 1, 0) };
    if (t.deleted.includes(rel)) {
      // Gone in the pull request: its last version.
      await vscode.window.showTextDocument(this.repos.toGitUri(at(rel), t.base), { ...options, selection: undefined });
      return;
    }
    const old = t.renamed[rel] ?? rel;
    const right = this.repos.toGitUri(at(rel), t.head);
    const existed = await repo.exec(['cat-file', '-e', `${t.base}:${old}`]).then(() => true, () => false);
    if (existed) {
      await vscode.commands.executeCommand('vscode.diff', this.repos.toGitUri(at(old), t.base), right, `${rel} (pull request)`, options);
    } else {
      await vscode.window.showTextDocument(right, options);
    }
  }

  /** Votes, comments and status changes, straight from the page. */
  private async review(provider: Provider, d: PullRequestDetails, m: Message): Promise<void> {
    switch (m.type) {
      case 'vote':
        await provider.votePullRequest!(this.id, m.vote);
        vscode.window.setStatusBarMessage(`Gitland: vote sent on ${d.pr.label}`, 3000);
        return;
      case 'requestReview':
        await provider.requestMyReview!(this.id);
        vscode.window.setStatusBarMessage(`Gitland: you are now a reviewer of ${d.pr.label}`, 3000);
        vscode.commands.executeCommand('gitland.prs.refresh');
        return;
      case 'comment':
        if (m.text.trim()) {
          await provider.commentPullRequest!(this.id, m.text.trim(), m.threadId);
        }
        return;
      case 'resolve':
        await provider.resolveThread!(this.id, m.threadId, m.resolved);
        return;
      case 'publish':
        await provider.updatePullRequest!(this.id, { publish: true });
        return;
      case 'abandon':
        if ((await vscode.window.showWarningMessage(`Abandon ${d.pr.label} "${d.pr.title}"?`, { modal: true }, 'Abandon')) === 'Abandon') {
          await provider.updatePullRequest!(this.id, { abandon: true });
        }
        return;
      case 'complete': {
        if (!d.lastSourceCommit) {
          throw new Error('The last commit of the source branch is unknown: refresh and retry.');
        }
        const strategy = await vscode.window.showQuickPick(
          [
            { label: '$(git-merge) Squash commit', description: 'one commit on the target', value: 'squash' as const },
            { label: '$(git-merge) Merge (no fast-forward)', description: 'keep the commits and a merge commit', value: 'noFastForward' as const },
            ...(provider.kind !== 'gitlab' ? [{ label: '$(git-compare) Rebase and fast-forward', description: 'replay the commits, no merge commit', value: 'rebase' as const }] : []),
            ...(provider.kind === 'azure' ? [{ label: '$(git-compare) Semi-linear merge', description: 'rebase, then a merge commit', value: 'rebaseMerge' as const }] : []),
          ],
          { title: `Complete ${d.pr.label} into ${d.pr.targetBranch}`, placeHolder: 'Merge strategy' },
        );
        if (!strategy) {
          return;
        }
        const del = await vscode.window.showQuickPick(
          [
            { label: `$(trash) Delete ${d.pr.sourceBranch} after merging`, value: true },
            { label: `$(git-branch) Keep ${d.pr.sourceBranch}`, value: false },
          ],
          { title: `Complete ${d.pr.label}`, placeHolder: 'Source branch' },
        );
        if (!del) {
          return;
        }
        // Azure DevOps: close the work items or leave them open (e.g. merged into dev, closed on the
        // release to main). The merge commit lists them like the web UI does, so the next PR (dev → main)
        // finds them in its commits.
        const ids = d.workItems.map((w) => w.id);
        let transition = false;
        // Jira issues are not Azure DevOps work items: nothing to close or list on the host.
        if (closesHostWorkItems(provider) && ids.length) {
          const list = ids.map((id) => `#${id}`).join(', ');
          const close = { label: `$(pass) Complete the linked work items`, description: list, value: true };
          const keep = { label: `$(circle-large-outline) Leave them open`, description: 'close them later, e.g. on the release PR', value: false };
          const release = /^(main|master|prod|production|release(\/.*)?)$/i.test(d.pr.targetBranch);
          const pick = await vscode.window.showQuickPick(release ? [close, keep] : [keep, close], {
            title: `Complete ${d.pr.label}`,
            placeHolder: `Work items: ${list}`,
          });
          if (!pick) {
            return;
          }
          transition = pick.value;
        }
        const related = closesHostWorkItems(provider) && ids.length ? `\n\nRelated work items: ${ids.map((id) => `#${id}`).join(', ')}` : '';
        await provider.updatePullRequest!(this.id, {
          complete: {
            strategy: strategy.value,
            deleteSourceBranch: del.value,
            lastSourceCommit: d.lastSourceCommit,
            message: `Merged PR ${this.id}: ${d.pr.title}${related}`,
            transitionWorkItems: transition,
          },
        });
        vscode.window.showInformationMessage(`Gitland: ${d.pr.label} completed.`);
        vscode.commands.executeCommand('gitland.prs.refresh');
        return;
      }
    }
  }

  /**
   * Pre-review of an open pull request (yours included, which you cannot review on the host): its source
   * branch as pushed against its target, with its first linked ticket's acceptance criteria.
   */
  private aiReview(repo: Repo, d: PullRequestDetails): Promise<void> {
    return this.reviews.start(async (onUpdate, token) => {
      const provider = await getProvider(repo, this.context.secrets);
      if (!provider) {
        throw new Error('No Azure DevOps, GitHub or GitLab remote for this repository.');
      }
      this.lastReview = undefined;
      const remote = (await repo.defaultRemote()) ?? 'origin';
      await repo.exec(['fetch', remote, d.pr.sourceBranch, d.pr.targetBranch]).catch(() => undefined);
      const sha = async (ref: string) => (await repo.exec(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => '')).trim();
      // Commits, not branch names: the comments are posted on what was read, even if the branch moves meanwhile.
      const head = await sha(`${remote}/${d.pr.sourceBranch}`);
      if (!head) {
        throw new Error(`${d.pr.sourceBranch} is not on ${remote} (a pull request from a fork?): check it out to review it.`);
      }
      const base = (await sha(`${remote}/${d.pr.targetBranch}`)) || `${remote}/${d.pr.targetBranch}`;
      const first = d.workItems[0];
      const ticket = first
        ? { id: first.id, title: (await provider.getTicket(first.id).catch(() => undefined))?.title, prefix: ticketPrefix(provider) }
        : undefined;
      const result = await preReview(repo, provider, { base, head, source: d.pr.sourceBranch, target: d.pr.targetBranch, ticket }, onUpdate, token);
      if (!token.isCancellationRequested) {
        this.lastReview = { result, base, head };
      }
      return result;
    });
  }

  /**
   * The last review in the pull request's comments: each finding on its line when the line is in the
   * diff, the rest and the ticket's criteria in one summary comment.
   */
  private async postReview(repo: Repo): Promise<void> {
    const last = this.lastReview;
    if (!last) {
      throw new Error('Run the review first.');
    }
    if (last.posted) {
      throw new Error('This review is already in the pull request.');
    }
    const provider = await getProvider(repo, this.context.secrets);
    if (!provider?.postReview) {
      throw new Error('Posting comments is not available for this host.');
    }
    const patch = await repo.exec(['-c', 'core.quotePath=false', 'diff', '-M', '-D', '--no-color', '--no-ext-diff', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', `${last.base}...${last.head}`]);
    const { comments, summary } = reviewComments(last.result, commentableLines(patch));
    const { inline } = await provider.postReview(this.id, { summary, comments, head: last.head });
    last.posted = true;
    vscode.window.setStatusBarMessage(`Gitland: review posted on ${this.details?.pr.label ?? `PR ${this.id}`}${inline ? ` (${inline} on the lines)` : ''}`, 4000);
  }

  private async onMessage(m: Message): Promise<void> {
    const d = this.details;
    const repo = await this.repos.activeRepo(false);
    try {
      switch (m.type) {
        case 'ready':
        case 'refresh':
          return this.load();
        case 'checkout':
          if (d && repo) {
            await checkoutPullRequest(repo, d.pr);
            await this.load();
          }
          return;
        case 'open':
          if (d) {
            await vscode.env.openExternal(vscode.Uri.parse(d.pr.url));
          }
          return;
        case 'copy':
          if (d) {
            await vscode.env.clipboard.writeText(d.pr.url);
            vscode.window.setStatusBarMessage('Gitland: link copied', 2000);
          }
          return;
        case 'files':
          if (d && repo) {
            // What the PR brings: from where it forked off the target, to the source branch.
            const remote = (await repo.defaultRemote()) ?? 'origin';
            await repo.exec(['fetch', remote, d.pr.sourceBranch, d.pr.targetBranch]).catch(() => undefined);
            const source = `${remote}/${d.pr.sourceBranch}`;
            const base = (await repo.exec(['merge-base', `${remote}/${d.pr.targetBranch}`, source]).catch(() => '')).trim();
            await ComparePanel.show(this.context, this.repos, this.avatars, repo, base || `${remote}/${d.pr.targetBranch}`, source, false, {
              tab: 'files',
              key: `pr:${d.pr.url}`,
              title: `${d.pr.label} · files changed`,
            });
          }
          return;
        case 'aiReview':
          if (d && repo) {
            await this.aiReview(repo, d);
          }
          return;
        case 'stopReview':
          this.reviews.stop();
          return;
        case 'postReview':
          if (repo) {
            try {
              await this.postReview(repo);
              this.post({ type: 'reviewPosted' });
              await this.load();
            } catch (e) {
              this.post({ type: 'reviewPosted', error: errorMessage(e) });
              throw e;
            }
          }
          return;
        case 'openAt':
          if (d && repo) {
            // The branch checked out: its files as they are; else the pull request's version, read-only.
            const onBranch = (await repo.currentBranch()) === d.pr.sourceBranch;
            const remote = (await repo.defaultRemote()) ?? 'origin';
            await openReviewFile(this.repos, repo, m.path, m.line, onBranch ? undefined : `${remote}/${d.pr.sourceBranch}`);
          }
          return;
        case 'openUrl':
          await vscode.commands.executeCommand('gitland.openLink', m.url);
          return;
        case 'showCommit':
          await vscode.commands.executeCommand('gitland.showGraph', { repoRoot: repo?.root, sha: m.sha });
          return;
        case 'showTicket':
          await TicketPanel.show(this.context, this.repos, m.id);
          return;
        case 'tour':
          if (d && repo) {
            await this.startTour(repo, d);
          }
          return;
        case 'stopTour':
          this.touring?.cancel();
          return;
        case 'copyTour':
          if (this.tour?.steps.length) {
            await vscode.env.clipboard.writeText(tourMarkdown(this.tour.steps));
            vscode.window.setStatusBarMessage('Gitland: tour copied as markdown', 2000);
          }
          return;
        case 'tourAt':
          if (repo && this.tour) {
            await this.openTourAt(repo, m.path, m.start, m.end);
          }
          return;
        case 'vote':
        case 'requestReview':
        case 'comment':
        case 'resolve':
        case 'publish':
        case 'abandon':
        case 'complete': {
          const provider = repo && (await getProvider(repo, this.context.secrets));
          if (provider && d) {
            await this.review(provider, d, m);
            await this.load();
          }
          return;
        }
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Gitland: ${errorMessage(e)}`);
    }
  }
}
