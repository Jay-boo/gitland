import * as path from 'path';
import * as vscode from 'vscode';
import { Repo } from '../git/repo';
import { RepoManager } from '../git/repoManager';
import { errorMessage } from '../util';
import { PreReviewResult } from './preReview';

/**
 * One page's pre-reviews (media/review.js on the other side): each run has an id on its messages, so the
 * page drops those of a run it no longer shows; a new run or `stop` cancels the one going on.
 */
export class ReviewSession {
  private cts?: vscode.CancellationTokenSource;
  private run = 0;

  constructor(private readonly post: (m: unknown) => void) {}

  async start(task: (onUpdate: (r: PreReviewResult) => void, token: vscode.CancellationToken) => Promise<PreReviewResult>): Promise<void> {
    this.cts?.cancel();
    const cts = (this.cts = new vscode.CancellationTokenSource());
    const run = ++this.run;
    this.post({ type: 'reviewStart', run });
    try {
      const result = await task((r) => this.post({ type: 'reviewUpdate', run, result: r }), cts.token);
      this.post({ type: 'reviewDone', run, result });
    } catch (e) {
      this.post({ type: 'reviewDone', run, error: errorMessage(e) });
    } finally {
      if (this.cts === cts) {
        this.cts = undefined;
      }
      cts.dispose();
    }
  }

  stop(): void {
    this.cts?.cancel();
  }
}

/**
 * A finding's file at its line, only inside the repository: the working tree's file, or its version at
 * `ref` (read-only) when the reviewed branch is not the one checked out.
 */
export async function openReviewFile(repos: RepoManager, repo: Repo, rel: string, line: number | undefined, ref?: string): Promise<void> {
  const root = path.resolve(repo.root);
  const file = path.resolve(root, rel.replace(/\\/g, '/'));
  if (file !== root && !file.startsWith(root + path.sep)) {
    return;
  }
  const uri = ref ? repos.toGitUri(vscode.Uri.file(file), ref) : vscode.Uri.file(file);
  try {
    const doc = await vscode.workspace.openTextDocument(uri);
    const at = Math.max(0, Math.min((line ?? 1) - 1, doc.lineCount - 1));
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(at, 0, at, 0) });
  } catch {
    vscode.window.showWarningMessage(`Gitland: ${rel} is not in ${ref ?? 'the working tree'} (deleted or renamed).`);
  }
}
