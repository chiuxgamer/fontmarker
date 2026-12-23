// Lee un .prproj (XML comprimido con gzip) y devuelve las fuentes usadas y dónde. Sin red ni dependencias.
const TICKS_PER_SECOND = 254016000000;
const GZIP_LIMIT = 600 * 1024 * 1024;

async function inflate(bytes, format) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
  const reader = stream.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > GZIP_LIMIT) throw new Error('The project is too large to read.');
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

const decodeEntities = s => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
  if (e[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
  const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

export function parseXml(text) {
  const root = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  let m, last = 0;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m.index > last) top.text += text.slice(last, m.index);
    last = re.lastIndex;
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    const attrs = {};
    for (const a of m[3].matchAll(/([\w.:-]+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
    const el = { tag: m[2], attrs, children: [], text: '' };
    top.children.push(el);
    if (!m[4]) stack.push(el);
  }
  return root;
}

function* walk(el) { yield el; for (const c of el.children) yield* walk(c); }
const find = (el, tag) => { for (const e of walk(el)) if (e.tag === tag) return e; return null; };
const nameOf = o => {
  for (const tag of ['Name', 'Title']) {
    const e = find(o, tag);
    if (e && e.text.trim()) return decodeEntities(e.text.trim());
  }
  return null;
};
const fromBase64 = s => Uint8Array.from(atob(s.replace(/\s+/g, '')), c => c.charCodeAt(0));

// El texto escrito por el usuario vive siempre en la ruta raíz > campo 0 > campo 0 > [tramos] > campo 0
// del bloque (FlatBuffer con la raíz en el byte 12). Devuelve dónde empiezan esas cadenas.
function textOffsets(view) {
  const out = new Set();
  const u32 = p => view.getUint32(p, true);
  const field0 = table => {
    const vt = table - view.getInt32(table, true);
    if (view.getUint16(vt, true) < 6) return null;
    const off = view.getUint16(vt + 4, true);
    return off ? table + off + u32(table + off) : null;
  };
  try {
    const a = field0(12 + u32(12));
    const vector = a && field0(a);
    if (vector) for (let i = 0, n = Math.min(u32(vector), 1000); i < n; i++) {
      const slot = vector + 4 + 4 * i;
      const text = field0(slot + u32(slot));
      if (text) out.add(text);
    }
  } catch { /* bloque con otra forma: no se excluye nada */ }
  return out;
}

const hasTextSignature = b => b.length > 12 && b[8] === 0x44 && b[9] === 0x33 && b[10] === 0x22 && b[11] === 0x11;

// Texto moderno y subtítulos: cadenas precedidas de su longitud; los nombres PostScript no llevan espacios.
export function fontsInSourceText(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const typed = textOffsets(view);
  const found = new Set();
  for (let i = 0; i + 8 <= bytes.length; i++) {
    const n = view.getUint32(i, true);
    if (typed.has(i) || n < 3 || n > 63 || i + 4 + n >= bytes.length || bytes[i + 4 + n] !== 0) continue;
    const s = String.fromCharCode(...bytes.subarray(i + 4, i + 4 + n));
    if (s !== 'AnimationType' && /^[A-Za-z][A-Za-z0-9_-]+$/.test(s)) found.add(s);
  }
  return [...found];
}

// Títulos antiguos: ImporterPrefs contiene un XML UTF-16 comprimido con zlib a partir del byte 32.
export async function fontsInLegacyTitle(bytes) {
  if (String.fromCharCode(...bytes.subarray(16, 24)) !== 'Compress') return [];
  const xml = new TextDecoder('utf-16').decode(await inflate(bytes.subarray(32), 'deflate'));
  const found = new Map();
  let family = null;
  for (const m of xml.matchAll(/<fifontFamilyName>([^<]*)<|<fifontStyle>([^<]*)</g)) {
    if (m[1] !== undefined) { family = decodeEntities(m[1]); found.set(family + '|', { family, style: '' }); }
    else if (family) { found.delete(family + '|'); found.set(family + '|' + m[2], { family, style: decodeEntities(m[2]) }); }
  }
  return [...found.values()];
}

export function timecode(ticks) {
  const s = Math.floor(ticks / TICKS_PER_SECOND);
  return [s / 3600, (s / 60) % 60, s % 60].map(n => String(Math.floor(n)).padStart(2, '0')).join(':');
}

export async function readProject(bytes) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await inflate(bytes, 'gzip');
  const root = parseXml(new TextDecoder().decode(bytes));
  const project = root.children.find(c => c.tag === 'PremiereData');
  if (!project) throw new Error('This is not a Premiere Pro project file.');

  const objects = new Map(), parents = new Map();
  for (const o of project.children) {
    const id = o.attrs.ObjectID ?? o.attrs.ObjectUID;
    if (id !== undefined) objects.set(id, o);
  }
  for (const [id, o] of objects) for (const e of walk(o)) {
    const ref = e.attrs.ObjectRef ?? e.attrs.ObjectURef;
    if (ref !== undefined) (parents.get(ref) ?? parents.set(ref, []).get(ref)).push(id);
  }

  // Premiere guarda cada bloque binario una vez; las copias quedan vacías y lo citan por BinaryHash.
  const binaries = new Map();
  for (const o of objects.values()) for (const e of walk(o)) if (e.attrs.BinaryHash && e.text.trim()) binaries.set(e.attrs.BinaryHash, e.text);
  const data = e => (e && (e.text.trim() || binaries.get(e.attrs.BinaryHash))) || '';

  // Sube desde un objeto hasta las secuencias que lo contienen, recordando el clip de la línea de tiempo.
  const usages = start => {
    const out = [], seen = new Set([start]), queue = [{ id: start, item: null }];
    while (queue.length) {
      const { id, item } = queue.shift();
      for (const p of parents.get(id) ?? []) {
        if (seen.has(p)) continue;
        seen.add(p);
        const o = objects.get(p);
        if (o.tag === 'Sequence') {
          const startEl = item && find(item, 'Start');
          out.push({ sequence: nameOf(o) ?? '(unnamed sequence)', at: item ? timecode(Number(startEl?.text || 0)) : null });
        } else queue.push({ id: p, item: /^(VideoClipTrackItem|CaptionDataClipTrackItem)$/.test(o.tag) ? o : item });
      }
    }
    return out;
  };

  const fonts = new Map();
  let texts = 0, unread = 0;
  const add = (name, style, kind, clip, id) => {
    const key = name + '|' + style;
    if (!fonts.has(key)) fonts.set(key, { name, style, kinds: [], places: [] });
    const font = fonts.get(key);
    if (!font.kinds.includes(kind)) font.kinds.push(kind);
    const where = usages(id);
    if (!where.length) font.places.push({ kind, clip, sequence: null, at: null });
    for (const u of where) font.places.push({ kind, clip, ...u });
  };

  for (const [id, o] of objects) {
    for (const v of walk(o)) {
      if (v.tag !== 'FormattedTextData' || !data(v)) continue;
      // Sin referencias en línea de tiempo es la copia de la transcripción: no es un uso aparte.
      if (!usages(id).length) continue;
      texts++;
      const names = fontsInSourceText(fromBase64(data(v)));
      if (!names.length) unread++;
      for (const n of names) add(n, '', 'caption', null, id);
    }
    if (o.tag === 'ArbVideoComponentParam') {
      const v = find(o, 'StartKeyframeValue');
      if (!data(v)) continue;
      // Se reconoce por la firma del bloque además del nombre, que podría venir traducido.
      const bytes = fromBase64(data(v)), named = nameOf(o) === 'Source Text';
      if (!named && !hasTextSignature(bytes)) continue;
      const names = fontsInSourceText(bytes);
      if (!named && !names.length) continue;
      texts++;
      if (!names.length) unread++;
      for (const n of names) add(n, '', 'graphic', null, id);
    } else if (o.tag === 'Media') {
      const prefs = find(o, 'ImporterPrefs');
      if (!data(prefs)) continue;
      let list = [];
      try { list = await fontsInLegacyTitle(fromBase64(data(prefs))); } catch { unread++; continue; }
      if (!list.length) continue;
      texts++;
      for (const f of list) add(f.family, f.style, 'legacy title', nameOf(o), id);
    }
  }
  return { fonts: [...fonts.values()].sort((a, b) => a.name.localeCompare(b.name)), texts, unread };
}

export function toCsv(result) {
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replaceAll('"', '""') + '"'; };
  const rows = [['font', 'style', 'type', 'title', 'sequence', 'starts_at']];
  for (const f of result.fonts) for (const p of f.places) rows.push([f.name, f.style, p.kind, p.clip, p.sequence, p.at]);
  return rows.map(r => r.map(cell).join(',')).join('\n') + '\n';
}
