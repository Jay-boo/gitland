import * as vscode from 'vscode';
import { Repo } from '../git/repo';
import { streamModel } from '../commitMessage';
import { numberedDiff, parseTour, TourStep } from './prTour.pure';

const MAX_TOUR_DIFF = 40000;

export interface TourResult {
  steps: TourStep[];
  /** Files of the tour (generated ones left out). */
  files: string[];
  /** Generated files, not shown to the AI. */
  skipped: string[];
  /** The merge base: left side of each file's diff. */
  base: string;
  /** Renamed files: new path → old path. */
  renamed: Record<string, string>;
  deleted: string[];
}

/**
 * The order a reviewer should read the pull request in: steps from the AI, each with why it matters
 * and the lines to look at, over the diff `base...head` (what the pull request brings).
 */
export async function prTour(
  repo: Repo,
  o: { base: string; head: string; title: string; description?: string },
  onUpdate: (r: TourResult) => void,
  token: vscode.CancellationToken,
): Promise<TourResult> {
  const mergeBase = (await repo.exec(['merge-base', o.base, o.head])).trim();
  const [patch, commits] = await Promise.all([
    repo.exec(['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '-M', '--no-color', '--no-ext-diff', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', '-U3', `${mergeBase}..${o.head}`]),
    repo.exec(['log', '-n', '50', '--no-merges', '--format=- %s', `${mergeBase}..${o.head}`]).catch(() => ''),
  ]);
  // Files and generated ones: known before the prompt is fitted to the model.
  const d = numberedDiff(patch, MAX_TOUR_DIFF);
  if (!d.files.length) {
    throw new Error(d.skipped.length ? 'The pull request only changes generated files: nothing to tour.' : 'The pull request changes no file.');
  }
  const result = (steps: TourStep[]): TourResult => ({ steps, files: d.files, skipped: d.skipped, base: mergeBase, renamed: d.renamed, deleted: d.deleted });
  const prompt = (maxChars: number) => {
    const intro = [
      'You guide a reviewer through a pull request. Give the order in which to read its changes so that they tell a story:',
      'what the rest depends on first (data model, interfaces, config), then what uses it, then tests and docs.',
      'Answer with 2 to 8 steps, nothing else, each exactly in this form:',
      'STEP <short title>',
      'WHY <one to three sentences: what changes here and what to check>',
      'AT <path>:<start>-<end>, <path>:<start>-<end>',
      'Rules:',
      '- Paths as in the diff below, without a/ or b/. Line numbers are those printed on the left of the diff (the new version).',
      '- Point at the few lines that matter, not whole files; one step may point at several files.',
      '- Every file of the diff should appear in some step.',
      '',
      `Pull request: ${o.title}`,
      o.description?.trim() ? `Description:\n${o.description.trim().slice(0, 3000)}` : '',
      commits.trim() ? `Commits:\n${commits.trim()}` : '',
    ]
      .filter((l) => l !== '')
      .join('\n');
    const diff = numberedDiff(patch, Math.min(MAX_TOUR_DIFF, Math.max(2000, maxChars - intro.length - 100))).text;
    return `${intro}\n\nDiff (=== starts a file):\n${diff}`;
  };
  onUpdate(result([]));
  if (token.isCancellationRequested) {
    return result([]);
  }
  const text = await streamModel(prompt, 'Gitland orders the changes of a pull request for its reviewer.', (t) => onUpdate(result(parseTour(t, d.files))), token);
  return result(parseTour(text, d.files, true));
}
