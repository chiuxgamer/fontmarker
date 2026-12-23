import { readProject, toCsv } from './parser.js';
import { count, counting, watchActivity } from './metrics.js';
const $ = id => document.getElementById(id);
let result = null, installed = null, fileName = '';

const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function render() {
  const n = result.fonts.length;
  $('summary').textContent = `${n} ${n === 1 ? 'font' : 'fonts'} in ${fileName}`;
  $('fonts').replaceChildren(...result.fonts.map(f => {
    const d = el('details'), s = el('summary', [f.name, f.style].filter(Boolean).join(' '));
    s.append(el('small', `${f.places.length} ${f.places.length === 1 ? 'use' : 'uses'}, ${f.kinds.join(' and ')}`));
    if (installed) {
      const ok = installed.has(norm(f.name));
      s.append(el('small', ok ? 'installed here' : 'not found here', ok ? 'installed' : 'missing'));
    }
    const ul = el('ul'); ul.tabIndex = 0; ul.setAttribute('aria-label', `Where ${f.name} is used`);
    ul.append(...f.places.map(p => {
      const li = el('li');
      li.append(el('time', p.at ?? '--:--:--'), el('span', [p.sequence ?? 'not on any timeline', p.clip, f.kinds.length > 1 ? p.kind : null].filter(Boolean).join(', ')));
      return li;
    }));
    d.open = n <= 3;
    d.append(s, ul);
    return d;
  }));
  $('results').hidden = !n;
}

async function open(file, isExample = false) {
  if (!file) return;
  $('results').hidden = true;
  $('status').textContent = `Reading ${file.name}…`;
  try {
    result = await readProject(new Uint8Array(await file.arrayBuffer()));
    fileName = file.name;
    installed = null;
    render();
    count(isExample ? 'example' : result.fonts.length ? 'read' : 'read-empty');
    const skipped = result.unread ? ` ${result.unread} text items could not be read.` : '';
    $('status').textContent = (result.fonts.length ? 'Done.' : 'No fonts found in titles, graphics or captions.') + skipped;
  } catch (e) {
    const isProject = /\.prproj$/i.test(file.name);
    // Solo se cuenta de qué clase fue el fallo; ni el nombre ni el mensaje salen del equipo.
    if (!isExample) { count('read-error'); count(isProject ? 'error-project' : 'error-other-file'); }
    $('status').textContent = isProject
      ? `Could not read ${file.name}. ${e.message} If it opens fine in Premiere, please report it (see below) without attaching the file.`
      : `Could not read ${file.name}. Choose the Premiere Pro project file itself, ending in .prproj.`;
  }
}

$('file').addEventListener('change', e => open(e.target.files[0]));
const drop = $('drop');
for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, e => { e.preventDefault(); drop.classList.add('over'); });
for (const type of ['dragleave', 'drop']) drop.addEventListener(type, () => drop.classList.remove('over'));
drop.addEventListener('drop', e => { e.preventDefault(); open(e.dataTransfer.files[0]); });

$('csv').addEventListener('click', () => {
  count(fileName === 'example.prproj' ? 'csv-example' : 'csv');
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([toCsv(result)], { type: 'text/csv' }));
  a.download = fileName.replace(/\.prproj$/i, '') + '-fonts.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// Solo navegadores con la API de fuentes locales (Chrome y Edge); pide permiso al usuario.
if ('queryLocalFonts' in window) {
  $('check').hidden = false;
  $('check').addEventListener('click', async () => {
    try {
      const list = await window.queryLocalFonts();
      if (!list.length) throw new Error();
      installed = new Set(list.flatMap(f => [norm(f.family), norm(f.postscriptName)]));
      render();
    } catch {
      $('status').textContent = 'The browser did not share the installed fonts, so they could not be checked.';
    }
  });
}

$('example').addEventListener('click', async () => {
  const response = await fetch('example.prproj');
  await open(new File([await response.arrayBuffer()], 'example.prproj'), true);
});
$('interest').addEventListener('click', () => {
  count('interest');
  $('interest').disabled = true;
  $('thanks').textContent = counting ? 'Counted. Thank you.' : 'Noted on this page only: counting is off in your browser.';
});
count('visit');
watchActivity();
