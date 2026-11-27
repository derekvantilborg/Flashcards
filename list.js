// Word list: every card you've answered, the ones you get wrong most at the top.
// Tap a row to hear the French. Cards answered before right/wrong counting existed
// have no accuracy yet; they're listed after the rest, lowest level first.

const listSheet = $('list-sheet');
const listOpen = () => listSheet.classList.contains('open');

function cardStats(w) {
  const p = prog(w);
  const n = (p.r || 0) + (p.w || 0);
  return { p, n, acc: n ? (p.r || 0) / n : null };
}

function listEntries() {
  return words
    .filter((w) => prog(w))
    .map((w) => ({ w, ...cardStats(w) }))
    .sort((a, b) => {
      if ((a.acc === null) !== (b.acc === null)) return a.acc === null ? 1 : -1;
      if (a.acc !== null && a.acc !== b.acc) return a.acc - b.acc;     // worst first
      if (a.acc !== null && a.n !== b.n) return b.n - a.n;              // more misses first
      return a.p.b - b.p.b;                                              // then lowest level
    });
}

function renderList() {
  const q = $('list-search').value.trim().toLowerCase();
  const all = listEntries();
  const rows = q
    ? all.filter(({ w }) => `${w.fr} ${w.en} ${w.nl}`.toLowerCase().includes(q))
    : all;
  const counted = all.filter((e) => e.acc !== null);
  const avg = counted.length ? Math.round((100 * counted.reduce((s, e) => s + e.acc, 0)) / counted.length) : null;
  $('list-summary').textContent = all.length
    ? `${all.length} cards seen${avg !== null ? ` · average ${avg}% right` : ''} · tap a word to hear it`
    : 'No cards yet. Words show up here once you have answered them.';

  const list = $('word-list');
  const frag = document.createDocumentFragment();
  for (const { w, p, n, acc } of rows.slice(0, 600)) {
    const li = document.createElement('li');
    li.dataset.say = w.say;

    const main = document.createElement('div');
    main.className = 'w-main';
    const fr = document.createElement('div');
    fr.className = 'w-fr';
    fr.textContent = w.fr;
    const front = document.createElement('div');
    front.className = 'w-front';
    front.textContent = `${w.en} · ${w.nl}`;
    main.append(fr, front);
    if (w.tag) {
      const tag = document.createElement('div');
      tag.className = 'w-tag';
      tag.textContent = w.tag;
      main.append(tag);
    }

    const score = document.createElement('div');
    score.className = 'w-score';
    const pct = document.createElement('div');
    const small = document.createElement('div');
    small.className = 'w-n';
    if (acc === null) {
      pct.className = 'w-pct none';
      pct.textContent = `level ${p.b}`;
    } else {
      pct.className = `w-pct ${acc < 0.6 ? 'bad' : acc < 0.85 ? 'mid' : 'good'}`;
      pct.textContent = `${Math.round(acc * 100)}%`;
      small.textContent = `${p.r || 0}/${n} right`;
    }
    score.append(pct, small);
    li.append(main, score);
    frag.append(li);
  }
  list.replaceChildren(frag);
  if (rows.length > 600) {
    const more = document.createElement('li');
    more.className = 'w-n';
    more.textContent = `…and ${rows.length - 600} more. Search to find a word.`;
    list.append(more);
  }
}

function openList() {
  $('list-search').value = '';
  renderList();
  listSheet.hidden = false;
  void listSheet.offsetWidth;
  listSheet.classList.add('open');
  $('word-list').scrollTop = 0;
}

function closeList() {
  listSheet.classList.remove('open');
  setTimeout(() => { listSheet.hidden = true; }, 250);
}

$('list-btn').addEventListener('click', openList);
$('list-done').addEventListener('click', closeList);
listSheet.querySelector('.sheet-backdrop').addEventListener('click', closeList);
$('list-search').addEventListener('input', renderList);
$('word-list').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-say]');
  if (li) speak(li.dataset.say);
});
