// @ts-check
// "Split into commits": the changes as units (hunks), grouped into commits by the AI or by hand.
(function () {
  const { esc, icon, loadingHtml } = /** @type {any} */ (window).gl;
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  const page = /** @type {HTMLElement} */ (document.getElementById('page'));

  /** @type {{ id: string, path: string, label: string, added: number, deleted: number, whole: boolean, text: string }[]} */
  let units = [];
  /** @type {{ message: string, ids: string[] }[]} */
  let groups = [];
  let branch = '';
  let blocked = '';
  /** 'idle' | 'planning' | 'creating' */
  let state = 'idle';
  let planRun = 0;
  /** The read of the changes the page shows: a plan for another read is dropped. */
  let version = 0;
  let notice = /** @type {{ kind: 'ok' | 'err', text: string } | null} */ (null);
  let planned = false;
  const open = new Set();

  const unit = (id) => units.find((u) => u.id === id);
  const left = () => units.filter((u) => !groups.some((g) => g.ids.includes(u.id))).map((u) => u.id);
  const ready = () => groups.filter((g) => g.ids.length);

  function unitLines(u) {
    const lines = u.text.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ |similarity index|new file mode|deleted file mode)/.test(l));
    return lines
      .slice(0, 400)
      .map((l) => `<span class="${l.startsWith('+') ? 'ad' : l.startsWith('-') ? 'de' : l.startsWith('@@') ? 'hk' : ''}">${esc(l) || ' '}</span>`)
      .join('\n');
  }

  function unitHtml(id, gi) {
    const u = unit(id);
    if (!u) return '';
    const name = u.path.split('/').pop();
    const dir = u.path.slice(0, u.path.length - name.length);
    const opts = groups.map((g, i) => `<option value="${i}"${i === gi ? ' selected' : ''}>Commit ${i + 1}</option>`).join('') + `<option value="-1"${gi < 0 ? ' selected' : ''}>Not committed</option><option value="new">New commit</option>`;
    const busy = state !== 'idle' ? ' disabled' : '';
    return `<div class="sp-unit${open.has(id) ? ' open' : ''}" data-u="${esc(id)}">
  <div class="sp-row" title="${esc(u.path)}">
    <span class="tw">${icon(open.has(id) ? 'chevron-down' : 'chevron-right')}</span>
    <span class="nm">${esc(name)}</span><span class="dir">${esc(dir)}</span>
    <span class="lb">${esc(u.label)}</span>
    <span class="delta">${u.added ? `<span class="ad">+${u.added}</span>` : ''}${u.deleted ? `<span class="de">−${u.deleted}</span>` : ''}</span>
    <select data-move="${esc(id)}" title="Move to another commit"${busy}>${opts}</select>
  </div>
  ${open.has(id) ? `<pre class="sp-lines">${unitLines(u)}</pre>` : ''}
</div>`;
  }

  function render() {
    if (blocked) {
      page.innerHTML = `<div class="gl-empty">${icon('info')}<b>Cannot split now</b><span>${esc(blocked)}</span><button data-act="refresh">${icon('refresh')}Retry</button></div>`;
      return;
    }
    const files = new Set(units.map((u) => u.path)).size;
    const busy = state !== 'idle';
    const head = `<header class="t-head"><div class="t-title">
  <div class="t-kind"><span class="id">Split into commits</span>${branch ? `<span class="br">${icon('git-branch')} ${esc(branch)}</span>` : ''}</div>
  <h1>${units.length ? `${units.length} change${units.length > 1 ? 's' : ''} in ${files} file${files > 1 ? 's' : ''}` : 'Nothing to split'}</h1>
</div></header>
<div class="t-actions">
  ${state === 'planning'
    ? `<button data-act="stopPlan">${icon('debug-stop')}Stop</button>`
    : `<button class="${planned ? '' : 'primary'}" data-act="plan"${busy || !units.length ? ' disabled' : ''} title="Let the AI group the changes into commits, with their messages">${icon('sparkle')}${planned ? 'Plan again' : 'Plan with AI'}</button>`}
  <button data-act="perFile"${busy || !units.length ? ' disabled' : ''} title="Start from one commit per file">${icon('files')}One commit per file</button>
  <span class="grow"></span>
  <button class="icon" data-act="refresh"${busy ? ' disabled' : ''} title="Read the changes again">${icon('refresh')}</button>
</div>`;
    if (!units.length) {
      page.innerHTML = `${head}${noticeHtml()}<div class="gl-empty">${icon('check')}<b>No changes</b><span>Everything is committed.</span>${notice && notice.kind === 'ok' ? `<button data-act="showGraph">${icon('git-commit')}Show in the Commit Graph</button>` : ''}</div>`;
      return;
    }
    const cards = groups
      .map((g, i) => `<section class="sp-commit${g.ids.length ? '' : ' empty'}" data-g="${i}">
  <div class="sp-head">
    <span class="sp-n">${i + 1}</span>
    <textarea class="sp-msg" data-msg="${i}" rows="1" placeholder="Commit message"${busy ? ' disabled' : ''}>${esc(g.message)}</textarea>
    <span class="sp-acts">
      <button class="icon" data-up="${i}" title="Commit earlier"${busy || i === 0 ? ' disabled' : ''}>${icon('arrow-up')}</button>
      <button class="icon" data-down="${i}" title="Commit later"${busy || i === groups.length - 1 ? ' disabled' : ''}>${icon('arrow-down')}</button>
      <button class="icon" data-drop="${i}" title="Remove this commit (its changes go to Not committed)"${busy ? ' disabled' : ''}>${icon('close')}</button>
    </span>
  </div>
  <div class="sp-units">${g.ids.map((id) => unitHtml(id, i)).join('') || '<div class="none">No changes: move some here, or remove this commit.</div>'}</div>
</section>`)
      .join('');
    const rest = left();
    const restHtml = rest.length
      ? `<section class="sp-commit rest"><div class="sp-head"><span class="sp-n">${icon('circle-slash')}</span><b>Not committed</b><span class="k">stays as changes in your files</span></div><div class="sp-units">${rest.map((id) => unitHtml(id, -1)).join('')}</div></section>`
      : '';
    const n = ready().length;
    const missing = ready().some((g) => !g.message.trim());
    const empty = !groups.length && state !== 'planning'
      ? `<div class="none sp-hint">Plan with the AI, or start from one commit per file, then move the changes between commits.</div>`
      : '';
    const planning = state === 'planning' ? `<div class="none">${icon('loading codicon-modifier-spin')} Grouping the changes…</div>` : '';
    page.innerHTML = `${head}${noticeHtml()}${empty}<div class="sp-list">${cards}</div>${planning}${restHtml}
<div class="sp-foot">
  <button data-act="addGroup"${busy ? ' disabled' : ''}>${icon('add')}New commit</button>
  <span class="grow"></span>
  <span class="k">Your files are not touched: the commits are made from these changes; the staging area is cleared.</span>
  <button class="primary" data-act="create"${busy || !n || missing ? ' disabled' : ''}${missing ? ' title="Every commit needs a message"' : ''}>${state === 'creating' ? icon('loading codicon-modifier-spin') : icon('git-commit')}Create ${n} commit${n === 1 ? '' : 's'}</button>
</div>`;
    page.querySelectorAll('textarea.sp-msg').forEach((t) => fit(/** @type {HTMLTextAreaElement} */ (t)));
  }

  function noticeHtml() {
    return notice ? `<div class="sp-notice ${notice.kind}">${icon(notice.kind === 'ok' ? 'pass' : 'warning')}<span>${esc(notice.text)}</span></div>` : '';
  }

  function fit(t) {
    t.style.height = 'auto';
    t.style.height = `${t.scrollHeight}px`;
  }

  function move(id, to) {
    groups.forEach((g) => (g.ids = g.ids.filter((x) => x !== id)));
    if (to === 'new') groups.push({ message: '', ids: [id] });
    else if (Number(to) >= 0) groups[Number(to)].ids.push(id);
    const order = units.map((u) => u.id);
    groups.forEach((g) => g.ids.sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    render();
  }

  page.addEventListener('change', (e) => {
    const s = /** @type {HTMLSelectElement} */ (e.target);
    if (s.dataset.move) move(s.dataset.move, s.value);
  });

  page.addEventListener('input', (e) => {
    const t = /** @type {HTMLTextAreaElement} */ (e.target);
    if (t.dataset.msg === undefined) return;
    groups[Number(t.dataset.msg)].message = t.value;
    fit(t);
    const btn = /** @type {HTMLButtonElement | null} */ (page.querySelector('[data-act="create"]'));
    if (btn && state === 'idle') btn.disabled = !ready().length || ready().some((g) => !g.message.trim());
  });

  page.addEventListener('click', (e) => {
    const t = /** @type {HTMLElement} */ (e.target);
    if (t.closest('select, textarea')) return;
    const b = /** @type {HTMLElement | null} */ (t.closest('[data-up],[data-down],[data-drop]'));
    if (b) {
      const i = Number(b.dataset.up ?? b.dataset.down ?? b.dataset.drop);
      if (b.dataset.drop !== undefined) groups.splice(i, 1);
      else {
        const j = b.dataset.up !== undefined ? i - 1 : i + 1;
        [groups[i], groups[j]] = [groups[j], groups[i]];
      }
      return render();
    }
    const row = /** @type {HTMLElement | null} */ (t.closest('.sp-row'));
    if (row) {
      const id = /** @type {HTMLElement} */ (row.closest('[data-u]')).dataset.u;
      open.has(id) ? open.delete(id) : open.add(id);
      return render();
    }
    const act = /** @type {HTMLElement | null} */ (t.closest('[data-act]'));
    if (!act) return;
    const a = act.dataset.act;
    if (a === 'perFile') {
      const byFile = new Map();
      units.forEach((u) => byFile.set(u.path, [...(byFile.get(u.path) || []), u.id]));
      groups = [...byFile].map(([p, ids]) => ({ message: `Update ${p.split('/').pop()}`, ids }));
      notice = null;
      return render();
    }
    if (a === 'addGroup') {
      groups.push({ message: '', ids: [] });
      return render();
    }
    if (a === 'create') {
      return vscode.postMessage({ type: 'create', version, groups: ready().map((g) => ({ message: g.message, ids: g.ids })) });
    }
    if (a === 'plan') notice = null;
    vscode.postMessage({ type: a });
  });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'loading') {
      if (!page.firstChild) page.innerHTML = loadingHtml('Reading the changes…');
    } else if (m.type === 'init') {
      const same = m.units.length === units.length && m.units.every((u, i) => units[i] && units[i].id === u.id && units[i].text === u.text);
      units = m.units;
      version = m.version;
      branch = m.branch || '';
      blocked = m.blocked || '';
      if (!same) {
        groups = [];
        planned = false;
        planRun = -1; // a plan still streaming was made for the old changes
      }
      if (state === 'planning') state = 'idle';
      render();
      // Opened to split: plan right away, once.
      if (!planned && !blocked && units.length && state === 'idle' && !groups.length && !notice) {
        planned = true;
        vscode.postMessage({ type: 'plan' });
      }
    } else if (m.type === 'planStart') {
      if (m.version !== version) return;
      planRun = m.run;
      planned = true;
      state = 'planning';
      groups = [];
      render();
    } else if (m.type === 'plan') {
      if (m.run !== planRun) return;
      if (m.groups) groups = m.groups.map((g) => ({ message: g.message, ids: g.ids.filter((id) => unit(id)) }));
      if (m.done) {
        state = 'idle';
        if (m.error) notice = { kind: 'err', text: m.error };
      }
      render();
    } else if (m.type === 'creating') {
      state = 'creating';
      notice = null;
      render();
    } else if (m.type === 'created') {
      state = 'idle';
      groups = [];
      notice = m.error
        ? { kind: 'err', text: `${m.done ? `${m.done} commit${m.done > 1 ? 's' : ''} made, then it stopped: ` : 'No commit made: '}${m.error} Your files are untouched.` }
        : { kind: 'ok', text: `${m.done} commit${m.done > 1 ? 's' : ''} created.` };
      render();
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
