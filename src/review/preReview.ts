import * as vscode from 'vscode';
import { Repo } from '../git/repo';
import { Provider } from '../providers/types';
import { streamModel } from '../commitMessage';
import { config, errorMessage } from '../util';
import { acceptanceCriteria, budgetDiff, Criterion, matchCriteria, parseReview, QuickFinding, quickChecks, ReviewFinding, splitDiff } from './preReview.pure';

/** Characters of diff sent to the model; the files beyond are listed as not reviewed. */
const MAX_REVIEW_DIFF = 40000;

export interface PreReviewResult {
  /** Local checks on every added line (no AI). */
  quick: QuickFinding[];
  findings: ReviewFinding[];
  criteria: Criterion[];
  /** The branch's ticket and how many acceptance criteria it has (0: none found). */
  ticket?: { id: string; label: string; title?: string; criteria: number };
  reviewed: string[];
  skipped: { path: string; reason: 'generated' | 'too large' | 'partly read' }[];
  /** The AI part failed (no model, cancelled…): the quick checks still stand. */
  aiError?: string;
}

/**
 * Reviews a branch before its pull request: instant local checks on the added lines, then the editor's
 * language model on the diff (bugs, risks, leftovers) and on the ticket's acceptance criteria.
 * `onUpdate` receives the result as it fills in.
 */
export async function preReview(
  repo: Repo,
  provider: Provider,
  o: { base: string; head?: string; source: string; target: string; ticket?: { id: string; title?: string; prefix: string } },
  onUpdate: (r: PreReviewResult) => void,
  token: vscode.CancellationToken,
): Promise<PreReviewResult> {
  const head = o.head ?? 'HEAD';
  const range = `${o.base}...${head}`;
  const [patch, commits, details] = await Promise.all([
    // Unquoted paths (spaces, accents); deleted files without their old content (-D): it costs budget for nothing.
    repo.exec(['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', 'diff', '-M', '-D', '--no-color', '--no-ext-diff', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', range]),
    repo.exec(['log', '--no-merges', '-n', '100', '--format=- %s', `${o.base}..${head}`]).catch(() => ''),
    o.ticket && provider.getTicketDetails ? provider.getTicketDetails(o.ticket.id).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  if (!patch.trim()) {
    throw new Error(`No changes between ${o.target} and ${o.source}.`);
  }
  const files = splitDiff(patch);
  const budget = budgetDiff(files, MAX_REVIEW_DIFF);
  const criteria = details ? acceptanceCriteria(details) : [];
  const result: PreReviewResult = {
    quick: quickChecks(patch),
    findings: [],
    criteria: [],
    ticket: o.ticket ? { id: o.ticket.id, label: `${o.ticket.prefix}${o.ticket.id}`, title: o.ticket.title, criteria: criteria.length } : undefined,
    reviewed: budget.included,
    skipped: budget.skipped,
  };
  onUpdate(result);
  if (!budget.included.length) {
    return { ...result, aiError: 'Nothing left for the AI to read: every changed file is generated or too large.' };
  }

  const extra = config('pr.reviewInstructions', '').trim();
  // What the AI reads: cut to the size the model takes (known once the model is picked, see streamModel).
  let fitted = budget;
  const prompt = (maxChars: number) => {
    const intro = [
      `Review the branch "${o.source}" before its pull request into "${o.target}", like a careful senior reviewer.`,
      'Flag what matters: bugs, unhandled errors and edge cases, security problems, leftover debug code, new logic without tests, code that contradicts the commits. No style or naming nitpicks, nothing a formatter or linter would fix.',
      '- One finding per line, exactly in one of these forms:',
      '  ISSUE path:line — message   (a bug or something that must change)',
      '  WARN path:line — message    (risky, worth a second look)',
      '  NOTE path — message         (a suggestion)',
      '- path is the file path as in the diff, WITHOUT the a/ or b/ prefix (src/app.ts, not b/src/app.ts); line is the line number in the NEW file, from the @@ hunk headers. Leave out :line when no single line applies.',
      '- At most 12 findings, most important first. Each message is one concrete sentence that says why.',
      '- If nothing is worth flagging, write no finding.',
      criteria.length
        ? `- The branch implements ticket ${result.ticket!.label}${o.ticket!.title ? ` "${o.ticket!.title}"` : ''}. After the findings, for EACH acceptance criterion below, one line: CRITERION covered|missing|unclear — <the criterion as written> — <why: where in the diff, or what is missing>.`
        : '',
      extra ? `- ${extra}` : '',
      '- Write nothing else: no introduction, no summary, no code fences.',
      '',
      criteria.length ? `ACCEPTANCE CRITERIA:\n${criteria.map((c) => `- ${c}`).join('\n')}\n` : '',
      `COMMITS:\n${commits.trim() || '(none)'}`,
    ]
      .filter((l) => l !== '')
      .join('\n');
    fitted = budgetDiff(files, Math.min(MAX_REVIEW_DIFF, Math.max(2000, maxChars - intro.length - 50)));
    return `${intro}\n\nDIFF:\n${fitted.diff}`;
  };
  const read = () => ({ reviewed: fitted.included, skipped: fitted.skipped });
  // The AI's verdicts, put back on the ticket's criteria (each one shows, in the ticket's order).
  const final = (t: string) => {
    const r = parseReview(t, true, fitted.included);
    return { ...r, criteria: matchCriteria(criteria, r.criteria) };
  };
  let text = '';
  try {
    if (token.isCancellationRequested) {
      throw new Error('Stopped.');
    }
    text = await streamModel(
      prompt,
      'Gitland reviews your branch before the pull request.',
      (t) => onUpdate({ ...result, ...read(), ...parseReview(t, false, fitted.included) }),
      token,
    );
    return { ...result, ...read(), ...final(text) };
  } catch (e) {
    return { ...result, ...read(), ...(text ? final(text) : {}), aiError: token.isCancellationRequested ? 'Stopped.' : errorMessage(e) };
  }
}
