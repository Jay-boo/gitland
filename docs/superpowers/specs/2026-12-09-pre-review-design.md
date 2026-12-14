# Pre-review: the AI reads the branch before the pull request

## Why
Catch what a reviewer would flag (leftover debug code, bugs, missing pieces of the ticket) before opening the pull request. The user asked to go straight to building; the choices below are Claude's, stated to the user.

## Where
New pull request form: a **Review** button next to *Generate*. Results show under the description editor, in a "Review" section, and stay until the target changes or the review runs again.

## What
1. **Quick checks** (local, instant, no AI) on the lines the branch adds (`git diff base...HEAD`): debug output (`console.log`, `print(`, `debugger`, `breakpoint()`, `System.out.println`), focused tests (`.only(`), TODO / FIXME / XXX, merge conflict markers, likely secrets (private key blocks, AWS key ids, `password = "…"`). Each: file, line, rule, the line.
2. **AI review** (language model of VS Code, like Generate): findings as `ISSUE|WARN|NOTE path:line — message`, at most ~12, most important first; no style nitpicks.
3. **Ticket coverage**: when the branch's ticket has acceptance criteria (Azure DevOps section, or `- [ ]` items / an "Acceptance criteria" heading in the description), the AI marks each `covered`, `missing` or `unclear`, with a short reason.
4. Findings with a file and line open the file at that line.

## Big branches
Lockfiles, minified and generated files (`dist/`, `out/`, `build/`, `*.min.js`, `*.map`, lockfiles) are left out. Files go into the prompt in diff order until the budget (40 000 characters); the rest are listed as **not reviewed**. The quick checks always cover every file.

## Settings
`gitland.pr.reviewInstructions`: extra rules for the AI review (e.g. "We use pytest, every function needs a test").

## Code
- `src/review/preReview.pure.ts`: diff parsing, quick checks, diff budget, acceptance criteria extraction, parsing of the model's answer. Unit-tested.
- `src/review/preReview.ts`: runs git, the model and the ticket lookup.
- `src/views/newPrPanel.ts`, `media/newpr.js`, `media/newpr.css`: button, section, open-at-line.

## Follow-up: review of an open pull request
The user cannot be a reviewer of their own pull request on the host, and wants the AI review there too (e.g. their draft PR). The pull request page gets the same **Review** button: it fetches the source and target branches and reviews `remote/target...remote/source` (what is pushed), with the first linked work item as the ticket. A pull request from a fork (source branch not on the remote) asks to check it out first. Findings open the working-tree file when the branch is checked out, else the pushed version (read-only).
The page side is shared (`media/review.js`, `media/review.css`), as is the host side (`src/review/reviewSession.ts`: run ids, stop, open at line).

## Follow-up: post the review to the pull request
On the pull request page, once a review is done, **Post to PR** sends it to the host in one click. The review pins the commits it read (`rev-parse` of the remote branches), and the comments go on those.
- A finding (AI or quick check) whose line is inside the diff's hunks becomes an inline comment on that line. Findings with no line, or with a line outside the hunks, go in a summary comment. GitHub and GitLab refuse comments outside the hunks.
- The summary also gives the counts and the ticket's criteria (covered, missing or unclear).
- GitHub: one review with event `COMMENT`, which is allowed on your own pull request, carrying the inline comments. GitLab: one diff discussion per comment on the MR's `diff_refs`, then a note. Azure DevOps: one thread per comment with `threadContext` (right side), then a thread.
- If the host refuses an inline comment, it goes into the summary, so nothing is lost. Once posted, the button shows *Posted* until the next run, so the same review cannot be posted twice.
- Code: `commentableLines`, `reviewComments` and `foldComments` in `preReview.pure.ts` (unit-tested); `Provider.postReview`; `PrPanel.postReview`.
