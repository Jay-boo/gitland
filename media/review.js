// @ts-check
// Pre-review of a branch (AI + quick checks), shared by the New pull request form and the pull request page:
// window.glReview.create(). The page holds <section id="review"> and a button #btnReview; this module draws
// the results there and handles the run messages (reviewStart / reviewUpdate / reviewDone).
(function (root) {
  const { esc, icon } = /** @type {any} */ (root).gl;

  /**
   * @param {{ vscode: any, request: () => object, canPost?: () => boolean }} o  request: the message that starts a run;
   *   canPost: the page offers "Post to PR" (the pull request page, when the host takes comments)
   */
  function create(o) {
    /** null until run; then its result, while running and once done. */
    /** @type {{ running: boolean, result?: any, error?: string } | null} */
    let review = null;
    /** The run the page shows: messages of any other run (stopped, other target) are dropped. */
    let run = 0;
    /** Posting the shown review to the pull request: null (not yet), 'posting', 'posted'. */
    /** @type {null | 'posting' | 'posted'} */
    let posted = null;

    function toggle() {
      o.vscode.postMessage(review && review.running ? { type: 'stopReview' } : o.request());
    }

    const RULES = { conflict: 'Conflict marker', secret: 'Possible secret', 'focused-test': 'Focused test', debug: 'Debug output', todo: 'TODO' };
    const SEV = { issue: ['error', 'Issue'], warn: ['warning', 'Warning'], note: ['info', 'Note'] };
    const CRIT = { covered: ['pass', 'Covered'], missing: ['close', 'Missing'], unclear: ['question', 'Unclear'] };
    const loc = (/** @type {string} */ p, /** @type {number | undefined} */ l) => `${p}${l ? `:${l}` : ''}`;

      /** The Review section: quick checks, AI findings, the ticket's criteria, what the AI did not read. */
      function render() {
      const box = document.getElementById('review');
      const b = document.getElementById('btnReview');
      if (b) {
        const on = !!(review && review.running);
        b.classList.toggle('on', on);
        b.innerHTML = on ? `${icon('debug-stop')}<span>Stop</span>` : `${icon('checklist')}<span>Review</span>`;
      }
      if (!box) return;
      box.hidden = !review;
      if (!review) return;
      const r = review.result;
      if (!r) {
        box.innerHTML = `<h3>Review</h3>${review.error ? `<div class="rv-err">${icon('warning')}${esc(review.error)}</div>` : `<div class="none">${icon('loading codicon-modifier-spin')} Reading the branch…</div>`}`;
        return;
      }
      const issues = r.findings.filter((f) => f.severity === 'issue').length;
      const warns = r.findings.filter((f) => f.severity === 'warn').length + r.quick.length;
      const summary = review.running ? 'reviewing…' : issues || warns ? [issues && `${issues} issue${issues > 1 ? 's' : ''}`, warns && `${warns} to check`].filter(Boolean).join(', ') : 'nothing to flag';
      const quick = r.quick.length
        ? `<div class="rv-sub">Quick checks <span class="k">on every added line, no AI</span></div>${r.quick
            .map((q) => `<div class="rv-row q" data-path="${esc(q.path)}" data-line="${q.line}" title="Open ${esc(loc(q.path, q.line))}">${icon('warning')}<span class="rv-rule">${RULES[q.rule] || q.rule}</span><span class="rv-loc">${esc(loc(q.path, q.line))}</span><code>${esc(q.text)}</code></div>`)
            .join('')}`
        : '';
      const ai = `<div class="rv-sub">AI review${r.reviewed.length ? ` <span class="k">${r.reviewed.length} file${r.reviewed.length > 1 ? 's' : ''} read</span>` : ''}</div>${
        r.findings
          .map((f) => {
            const [ic, label] = SEV[f.severity] || SEV.note;
                      // A path the AI did not read (made up, mistyped) is shown but cannot be opened.
            return `<div class="rv-row sev-${f.severity}"${f.inDiff ? ` data-path="${esc(f.path)}"${f.line ? ` data-line="${f.line}"` : ''}` : ''} title="${label}${f.inDiff ? ` · open ${esc(loc(f.path, f.line))}` : ''}">${icon(ic)}<span class="rv-msg">${esc(f.message)}</span><span class="rv-loc">${esc(loc(f.path, f.line))}</span></div>`;
          })
          .join('') ||
        (review.running && !r.aiError
          ? `<div class="none">${icon('loading codicon-modifier-spin')} The AI is reading the diff…</div>`
          : r.aiError
            ? ''
            : `<div class="none">${icon('check')} Nothing to flag.</div>`)
      }${r.aiError ? `<div class="rv-err">${icon('warning')}${esc(r.aiError)}</div>` : ''}`;
      const t = r.ticket;
      const covered = r.criteria.filter((c) => c.status === 'covered').length;
      const ticket = !t
        ? ''
        : !t.criteria
          ? `<div class="rv-sub">Ticket ${esc(t.label)}</div><div class="none">No acceptance criteria found in the ticket.</div>`
          : `<div class="rv-sub">Ticket ${esc(t.label)} <span class="k">${!review.running && r.criteria.length ? `${covered}/${r.criteria.length} criteria covered` : `${t.criteria} acceptance criteria`}</span></div>${
              r.criteria
                .map((c) => {
                  const [ic, label] = CRIT[c.status];
                  return `<div class="rv-row crit crit-${c.status}" title="${label}">${icon(ic)}<span class="rv-msg">${esc(c.text)}</span>${c.reason ? `<span class="rv-why">${esc(c.reason)}</span>` : ''}</div>`;
                })
                .join('') || (review.running ? '' : `<div class="none">The AI gave no verdict on the criteria.</div>`)
            }`;
      const skipped = r.skipped.length
        ? `<div class="rv-skip">${icon('eye-closed')}<span>Not read by the AI: ${r.skipped.map((x) => `${esc(x.path)} <em>(${x.reason})</em>`).join(', ')}</span></div>`
        : '';
      const count = r.findings.length + r.quick.length + r.criteria.length;
      const post =
        review.running || !o.canPost || !o.canPost() || !count
          ? ''
          : posted === 'posted'
            ? `<button disabled title="The findings are in the pull request's comments">${icon('check')}Posted</button>`
            : posted === 'posting'
              ? `<button disabled>${icon('loading codicon-modifier-spin')}Posting…</button>`
              : `<button data-rv="post" title="Post the findings as comments of the pull request: each on its line when it is in the diff, the rest and the ticket's criteria in one summary">${icon('comment-discussion')}Post to PR</button>`;
      box.innerHTML = `<h3>Review <span class="n">${summary}</span>${post}${review.running ? '' : `<button data-rv="again" title="Review the branch again">${icon('refresh')}Run again</button>`}</h3>${quick}${ai}${ticket}${skipped}`;
    }

    /** Forget the results (e.g. another target): a run still going is stopped and its messages dropped. */
    function reset() {
      if (review && review.running) o.vscode.postMessage({ type: 'stopReview' });
      review = null;
      run = -1;
      render();
    }

    /** A message from the extension: true when it was a review message. */
    function handle(/** @type {any} */ m) {
      if (m.type === 'reviewStart') {
        run = m.run;
        review = { running: true };
        posted = null;
      } else if (m.type === 'reviewPosted') {
        posted = m.error ? null : 'posted';
      } else if (m.type === 'reviewUpdate' || m.type === 'reviewDone') {
        if (m.run !== run) return true;
        review = m.type === 'reviewUpdate' ? { running: true, result: m.result } : { running: false, result: m.result || (review && review.result), error: m.error };
      } else {
        return false;
      }
      render();
      return true;
    }

    // Clicks: the button, "Run again", a finding (opens the file at its line). The page may redraw both.
    document.addEventListener('click', (e) => {
      const t = /** @type {HTMLElement} */ (e.target);
      if (t.closest('#btnReview') || t.closest('#review [data-rv="again"]')) return toggle();
      if (t.closest('#review [data-rv="post"]')) {
        posted = 'posting';
        render();
        return o.vscode.postMessage({ type: 'postReview' });
      }
      const row = /** @type {HTMLElement | null} */ (t.closest('#review [data-path]'));
      if (row) o.vscode.postMessage({ type: 'openAt', path: row.dataset.path, line: row.dataset.line ? Number(row.dataset.line) : undefined });
    });

    return { render, reset, handle, get shown() { return !!review; } };
  }

  // @ts-ignore
  root.glReview = { create };
})(window);
