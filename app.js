'use strict';
const $ = id => document.getElementById(id);
const views = ['setup', 'lock', 'main', 'view', 'edit', 'set', 'ocr'];
let viewing = null, vault = null, dk = null, items = [], folders = [], queue = [], cur = null, needSave = false, editing = null, idleT = null, clipT = null;
const DEF_FOLDERS = ['חשבונות דואר אלקטרוני', 'כרטיסי אשראי', 'בנקים', 'אתרים'];
// טעינת נתונים. תומך גם בפורמט הישן (מערך רשומות בלבד)
function load(d) {
  if (Array.isArray(d)) d = { folders: null, items: d };
  d = d || { folders: null, items: [] };
  items = (d.items || []).map(i => ({ ...i, folder: i.folder || null }));
  queue = d.queue || [];
  if (d.folders) folders = d.folders;
  else { folders = DEF_FOLDERS.map(n => ({ id: crypto.randomUUID(), name: n, parent: null })); needSave = true; }
  cur = null;
}
function pathOf(id) {
  const p = [];
  while (id) { const f = folders.find(x => x.id === id); if (!f) break; p.unshift(f.name); id = f.parent; }
  return p.join(' › ');
}
function inside(id) {
  const ids = [id];
  for (let k = 0; k < ids.length; k++) folders.filter(f => f.parent === ids[k]).forEach(f => ids.push(f.id));
  return ids;
}
const IDLE_MS = 60000, CLIP_MS = 30000, BACKUP_DAYS = 30;

// ---- אחסון (IndexedDB) ----
const db = new Promise((res, rej) => {
  const r = indexedDB.open('vault', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const kv = {
  async get(k) { const d = await db; return new Promise((res, rej) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); },
  async set(k, v) { const d = await db; return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
  async del(k) { const d = await db; return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
  async keys() { const d = await db; return new Promise((res, rej) => { const q = d.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
};
let imgUrls = [];
function clearImgs() { imgUrls.forEach(u => URL.revokeObjectURL(u)); imgUrls = []; const b = $('v-imgs'); if (b) b.textContent = ''; }

function show(v) { views.forEach(n => $('v-' + n).hidden = n !== v); }
// חלון דו-שיח פנימי (prompt/confirm של הדפדפן נחסמים באפליקציה מותקנת באייפון)
function dialog(msg, { input = false, value = '', ok = 'אישור', no = 'ביטול', danger = false } = {}) {
  return new Promise(res => {
    $('d-msg').textContent = msg; $('d-ok').textContent = ok; $('d-ok').className = danger ? 'danger' : 'primary'; $('d-no').textContent = no;
    const i = $('d-in'); i.hidden = !input; i.value = value; $('dlg').hidden = false;
    if (input) setTimeout(() => i.focus(), 50);
    const done = v => { $('dlg').hidden = true; $('d-ok').onclick = $('d-no').onclick = null; res(v); };
    $('d-ok').onclick = () => done(input ? i.value.trim() : true);
    $('d-no').onclick = () => done(input ? '' : false);
  });
}
function toast(t) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => e.hidden = true, 6000); }

// ---- נעילה ----
function lock() {
  closePick(); if (window.ocrReset) ocrReset(); onlyReview = false; $('v-flag').hidden = $('v-ok').hidden = true; $('v-extra').textContent = $('e-extra').textContent = '';
  dk = null; items = []; folders = []; queue = []; cur = null; editing = null; $('dlg').hidden = true; $('d-in').value = ''; $('v-pw').textContent = ''; $('v-user').textContent = ''; viewing = null; clearImgs(); pending = []; addTo = null;
  $('m-q').value = ''; $('e-pw').value = ''; $('l-pw').value = '';
  $('m-list').textContent = '';
  show(vault ? 'lock' : 'setup');
}
function touch() { clearTimeout(idleT); if (dk) idleT = setTimeout(lock, IDLE_MS); }
['click', 'keydown', 'touchstart'].forEach(e => document.addEventListener(e, touch, { passive: true }));
document.addEventListener('visibilitychange', () => {
  if (document.hidden && dk && !picking) lock();
  else if (!document.hidden && !dk && vault && !$('v-lock').hidden) initLock();
  else if (!document.hidden && picking) setTimeout(() => { picking = false; touch(); }, 8000);
});
window.addEventListener('pagehide', () => { if (dk && !picking) lock(); });

async function persistVault() { await kv.set('vault', vault); }
async function saveItems() { await VC.writeItems(vault, dk, { folders, items, queue }); await persistVault(); }

// ---- בחירת תיקייה מרשימה. מחזיר מזהה, null (ללא תיקייה) או undefined (ביטול) ----
let pickDone = null;
function closePick(v) { const d = pickDone; pickDone = null; $('pick').hidden = true; $('k-list').textContent = ''; if (d) d(v); }
const COLORS = [["", "רגיל"], ["g", "ירוק"], ["y", "צהוב"], ["o", "כתום"], ["r", "אדום"], ["p", "סגול"], ["k", "ורוד"]];
function colorBtn(k, label, on) {
  const b = document.createElement("button"); b.type = "button"; b.className = "sw" + (k ? " c-" + k : "") + (on ? " on" : "");
  b.textContent = (on ? "✓ " : "") + label; return b;
}
function pickColor(msg, current) {
  closePick();
  return new Promise(res => {
    pickDone = res; $("k-msg").textContent = msg;
    for (const [k, n] of COLORS) { const b = colorBtn(k, n, k === (current || "")); b.onclick = () => closePick(k); $("k-list").append(b); }
    $("pick").hidden = false;
  });
}
let eColor = "";
function drawColors() {
  const box = $("e-color"); box.textContent = "";
  for (const [k, n] of COLORS) { const b = colorBtn(k, n, k === eColor); b.onclick = () => { eColor = k; drawColors(); }; box.append(b); }
}
function pickFolder(msg, current) {
  closePick();
  return new Promise(res => {
    pickDone = res; $('k-msg').textContent = msg;
    const nb = document.createElement('button'); nb.className = 'newf'; nb.textContent = '➕ תיקייה חדשה';
    nb.onclick = async () => {
      const done = pickDone; pickDone = null; $('pick').hidden = true; $('k-list').textContent = '';
      const name = await dialog('שם התיקייה החדשה', { input: true });
      if (!name || !dk) return done(undefined);
      const f = { id: crypto.randomUUID(), name, parent: null }; folders.push(f); await saveItems();
      done(f.id);
    };
    $('k-list').append(nb);
    const list = [{ id: null, p: 'ללא תיקייה' }].concat(folders.map(f => ({ id: f.id, p: pathOf(f.id) })).sort((a, b) => a.p.localeCompare(b.p)));
    for (const f of list) {
      const b = document.createElement('button');
      b.textContent = (f.id === (current || null) ? '✓ ' : '') + '📁 ' + f.p;
      b.onclick = () => closePick(f.id);
      $('k-list').append(b);
    }
    $('pick').hidden = false;
  });
}
$('k-no').onclick = () => closePick();
function fillFolders(sel, value) {
  sel.textContent = '';
  const none = document.createElement('option'); none.value = ''; none.textContent = 'ללא תיקייה'; sel.append(none);
  folders.map(f => ({ id: f.id, p: pathOf(f.id) })).sort((a, b) => a.p.localeCompare(b.p)).forEach(f => {
    const o = document.createElement('option'); o.value = f.id; o.textContent = f.p; sel.append(o);
  });
  sel.value = value || ''; if (sel.selectedIndex < 0) sel.value = '';
}

// ---- הקמה ----
$('s-go').onclick = async () => {
  const a = $('s-pw1').value, b = $('s-pw2').value;
  if (a.length < 10) return $('s-err').textContent = 'הסיסמה קצרה מדי (לפחות 10 תווים)';
  if (a !== b) return $('s-err').textContent = 'הסיסמאות לא זהות';
  $('s-err').textContent = 'יוצר...';
  const r = await VC.create(a);
  vault = r.vault; dk = r.dk; load(null);
  await saveItems();
  $('s-pw1').value = $('s-pw2').value = ''; $('s-err').textContent = '';
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  enter();
};
$('s-file').onchange = e => importFile(e.target.files[0], true);

// ---- פתיחה ----
async function tryUnlockPw() {
  const pw = $('l-pw').value; if (!pw) return;
  $('l-err').textContent = 'פותח...';
  try {
    dk = await VC.unlockPw(vault, pw);
    load(await VC.readItems(vault, dk));
    $('l-pw').value = ''; $('l-err').textContent = '';
    enter();
  } catch (_) {
    dk = null; $('l-err').textContent = 'סיסמה שגויה';
  }
}
$('l-go').onclick = tryUnlockPw;
$('l-pw').onkeydown = e => { if (e.key === 'Enter') tryUnlockPw(); };

let faceBusy = false;
async function tryFace(auto) {
  if (faceBusy || dk) return; faceBusy = true; $('l-err').textContent = '';
  try {
    const credId = await kv.get('credId');
    const salt = await kv.get('prfSalt');
    const cred = await navigator.credentials.get({ publicKey: {
      challenge: VC.rnd(32), rpId: location.hostname, userVerification: 'required', timeout: 60000,
      allowCredentials: [{ type: 'public-key', id: credId }],
      extensions: { prf: { eval: { first: salt } } }
    } });
    const r = cred.getClientExtensionResults().prf;
    if (!r || !r.results || !r.results.first) throw new Error('no prf');
    dk = await VC.unlockPrf(vault, r.results.first);
    load(await VC.readItems(vault, dk));
    enter();
  } catch (_) {
    dk = null;
    $('l-err').textContent = auto ? 'נגיעה בכל מקום במסך פותחת עם Face ID' : 'Face ID לא הצליח. אפשר עם סיסמה.';
  } finally { faceBusy = false; }
}
$('l-face').onclick = () => tryFace(false);
// נגיעה בכל מקום במסך הנעילה (חוץ משדה הסיסמה וכפתור הפתיחה בסיסמה) מפעילה Face ID
$('v-lock').addEventListener('click', e => { if (!$('l-face').hidden && !e.target.closest('#l-pw, #l-go, #l-face')) tryFace(false); });

// ---- מסך ראשי ----
function enter() { cur = null; show('main'); renderList(); backupWarn(); touch(); if (needSave) { needSave = false; saveItems(); } }
$('m-q').oninput = renderList;
let onlyReview = false;
$('m-review').onclick = () => { onlyReview = !onlyReview; cur = null; $('m-q').value = ''; renderList(); };
$('v-ok').onclick = async () => {
  const it = viewing; if (!it) return;
  delete it.review; await saveItems(); if (!dk) return;
  const following = onlyReview && items.filter(i => i.review).sort((a, b) => a.site.localeCompare(b.site))[0];
  if (following) openView(following); else goBack();
  toast('אומת ונשמר');
};
// סדר ידני: מה שסודר (ord) קודם, השאר לפי א"ב
let sorting = false;
const byOrd = name => (a, b) => ((a.ord ?? 1e9) - (b.ord ?? 1e9)) || name(a).localeCompare(name(b));
// גרירה: מחזיקים את ☰ וגוררים למעלה/למטה. הקבוצה (תיקיות או רשומות) נשמרת לפי הסדר החדש
let drag = null;
// מעקב אחרי האצבע גם כשהיא יוצאת מהידית (פעם אחת לכל האפליקציה)
document.addEventListener('touchmove', e => { if (drag) { e.preventDefault(); drag.y = e.touches[0].clientY; follow(); } }, { passive: false });
document.addEventListener('touchend', () => { if (drag) dropIt(); });
document.addEventListener('touchcancel', () => { if (drag) dropIt(); });
function grip(li, list, obj, g) {
  li.dataset.g = g; li._obj = obj; li._list = list;
  if (picked === obj) li.classList.add('picked');
  li.addEventListener('click', e => { if (!e.target.closest('.grip')) pickOrPlace(li); });
  const h = document.createElement('div'); h.className = 'grip'; h.textContent = '☰'; h.setAttribute('aria-label', 'גרירה');
  // באייפון: אירועי מגע עם preventDefault, אחרת הספארי פותח גרירה משלו ומבטל את שלנו
  const start = y => { drag = { li, y, start: y + scrollY, base: li.offsetTop }; li.classList.add('drag'); tick(); };
  const move = y => { if (drag && drag.li === li) { drag.y = y; follow(); } };
  const end = () => { if (drag && drag.li === li) dropIt(); };
  h.addEventListener('touchstart', e => { e.preventDefault(); start(e.touches[0].clientY); }, { passive: false });
  h.addEventListener('touchmove', e => { e.preventDefault(); move(e.touches[0].clientY); }, { passive: false });
  h.addEventListener('touchend', end); h.addEventListener('touchcancel', end);
  // עכבר (מחשב)
  h.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') return; e.preventDefault(); h.setPointerCapture(e.pointerId); start(e.clientY); });
  h.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') move(e.clientY); });
  h.addEventListener('pointerup', e => { if (e.pointerType === 'mouse') end(); });
  li.append(h);
}
function follow() {
  const { li } = drag, y = drag.y + scrollY;
  for (;;) {
    let p = li.previousElementSibling, n = li.nextElementSibling;
    if (p && p.dataset.g !== li.dataset.g) p = null;
    if (n && n.dataset.g !== li.dataset.g) n = null;
    const mid = el => { const r = el.getBoundingClientRect(); return r.top + scrollY + r.height / 2; };
    if (p && y < mid(p)) li.parentNode.insertBefore(p, li.nextSibling); // מזיזים את השכן, לא את הנגרר (שומר על האחיזה)
    else if (n && y > mid(n)) li.parentNode.insertBefore(n, li);
    else break;
  }
  li.style.transform = 'translateY(' + (y - drag.start - (li.offsetTop - drag.base)) + 'px)';
}
function tick() {
  if (!drag) return;
  const v = innerHeight, d = drag.y < 90 ? -10 : drag.y > v - 90 ? 10 : 0;
  if (d) { scrollBy(0, d); follow(); }
  requestAnimationFrame(tick);
}
async function dropIt() {
  const { li } = drag; drag = null;
  li.classList.remove('drag'); li.style.transform = '';
  const order = [...li.parentNode.children].filter(x => x.dataset.g === li.dataset.g).map(x => x._obj);
  order.forEach((o, k) => { o.pos = k; });
  await saveItems(); renderList();
}
let picked = null;
function pickOrPlace(li) {
  if (!picked) { picked = li._obj; li.classList.add('picked'); toast('עכשיו לחץ על המקום שאליו להעביר'); return; }
  const g = li.dataset.g, list = li._list;
  if (picked === li._obj || !list.includes(picked)) { picked = null; renderList(); return; }
  const from = list.indexOf(picked), to = list.indexOf(li._obj);
  list.splice(from, 1); list.splice(to, 0, picked); picked = null;
  list.forEach((o, k) => { o.pos = k; });
  saveItems().then(renderList);
}
$('m-sort').onclick = () => { sorting = !sorting; picked = null; renderList(); };
function renderList() {
  const q = $('m-q').value.trim().toLowerCase();
  if (q || onlyReview) sorting = false;
  $('m-sort').hidden = !!q || onlyReview;
  $('m-sort').textContent = sorting ? '✅ סיום סידור' : '↕️ סידור';
  $('m-sort').classList.toggle('primary', sorting);
  $('m-list').classList.toggle('sorting', sorting);
  const ul = $('m-list'); ul.textContent = '';
  const crumb = $('m-crumb'); crumb.textContent = '';
  const inF = !q && !!cur;
  $('m-renf').hidden = $('m-delf').hidden = $('m-colf').hidden = !inF;
  $('m-newf').hidden = !!q;
  $('m-resume').hidden = !queue.length;
  $('m-resume').textContent = '▶ המשך קריאת תמונות (נשארו ' + queue.length + ')';
  const waiting = items.filter(i => i.review).length;
  if (!waiting || q) onlyReview = false;
  $('m-review').hidden = !waiting || !!q;
  $('m-review').textContent = onlyReview ? '→ חזרה לכל התיקיות' : '🤖 לאימות (' + waiting + ')';
  const photos = window.ocrPhotos && !q && !onlyReview ? ocrPhotos().reduce((s, p) => s + (p.imgs || []).length, 0) : 0;
  $('m-auto').hidden = !photos;
  $('m-auto').textContent = '⚡ קריאה אוטומטית של ' + photos + ' תמונות ' + (cur ? 'בתיקייה' : 'בכספת');
  if (onlyReview) $('m-newf').hidden = $('m-renf').hidden = $('m-delf').hidden = $('m-colf').hidden = true;
  if (inF && !onlyReview) {
    const b = document.createElement('button'); b.className = 'crumbbtn';
    b.textContent = '→ ' + pathOf(cur) + ' (חזרה)';
    b.onclick = () => { const f = folders.find(x => x.id === cur); cur = f ? f.parent : null; renderList(); };
    crumb.append(b);
  }
  // תיקיות ורשומות ברשימה אחת: סדר ידני (pos) קודם; בלי סדר ידני: תיקיות ואז רשומות, כמו פעם
  const isF = o => !('site' in o), nm = o => isF(o) ? o.name : o.site;
  let list;
  if (!q && !onlyReview) {
    list = [...folders.filter(f => f.parent === cur), ...items.filter(i => i.folder === cur)].sort((a, b) =>
      ((a.pos ?? 1e9) - (b.pos ?? 1e9)) || (isF(b) - isF(a)) || ((a.ord ?? 1e9) - (b.ord ?? 1e9)) || nm(a).localeCompare(nm(b)));
  } else {
    list = items.filter(i => onlyReview ? i.review : (i.site.toLowerCase().includes(q) || (i.sub || '').toLowerCase().includes(q) || i.user.toLowerCase().includes(q)))
      .sort((a, b) => a.site.localeCompare(b.site));
  }
  if (!list.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = items.length ? (q ? 'לא נמצא' : 'התיקייה ריקה. לחץ על ＋') : 'עדיין אין סיסמאות. לחץ על ＋'; ul.append(li); return; }
  for (const o of list) {
    const li = document.createElement('li');
    if (o.color) li.classList.add('c-' + o.color);
    const info = document.createElement('div'); info.className = 'info';
    if (isF(o)) {
      li.classList.add('folder');
      const n = items.filter(i => inside(o.id).includes(i.folder)).length;
      const s = document.createElement('b'); s.textContent = '📁 ' + o.name;
      const u = document.createElement('span'); u.textContent = n + ' רשומות';
      info.append(s, u); li.append(info);
      if (sorting) grip(li, list, o, 'x'); else li.onclick = () => { cur = o.id; renderList(); };
      ul.append(li); continue;
    }
    const it = o;
    const s = document.createElement('b'); s.textContent = (it.review ? '🤖 ' : it.kind === 'photo' ? '📷 ' : '') + it.site; s.dir = 'auto';
    const u = document.createElement('span'); u.textContent = (it.kind === 'photo' ? (it.imgs || []).length + ' תמונות מוצפנות' : it.user) + ((q || onlyReview) && it.folder ? '  ·  ' + pathOf(it.folder) : '');
    info.append(s);
    if (it.sub) { const d = document.createElement('i'); d.className = 'sub'; d.dir = 'auto'; d.textContent = it.sub; info.append(d); }
    info.append(u);
    if (sorting) { li.append(info); grip(li, list, it, 'x'); ul.append(li); continue; }
    info.onclick = () => openView(it);
    const cp = document.createElement('button'); cp.textContent = 'העתק'; cp.onclick = () => copyPw(it);
    li.append(info, cp); ul.append(li);
  }
}
async function copyPw(it) {
  try {
    await navigator.clipboard.writeText(it.pw);
    toast('הועתק. יימחק בעוד 30 שניות');
    clearTimeout(clipT);
    clipT = setTimeout(() => { navigator.clipboard.writeText(' ').catch(() => {}); }, CLIP_MS);
  } catch (_) { toast('ההעתקה נחסמה'); }
}
$('m-lock').onclick = lock;
$('m-set').onclick = () => { $('t-msg').textContent = ''; show('set'); };
$('t-back').onclick = () => show('main');
async function backupWarn() {
  const last = await kv.get('lastBackup');
  const w = $('m-warn');
  if (!items.length) { w.hidden = true; return; }
  const days = last ? (Date.now() - last) / 864e5 : Infinity;
  w.hidden = days < BACKUP_DAYS;
  w.textContent = last ? `הגיבוי האחרון לפני ${Math.floor(days)} ימים. הגיע הזמן לייצא.` : 'עוד לא בוצע גיבוי. הגדרות ← ייצוא גיבוי.';
}

// ---- צפייה (בלי אפשרות לשנות או למחוק) ----
const folderLine = f => f ? '📁 בתיקייה: ' + pathOf(f) : '📁 ללא תיקייה';
async function openView(it) {
  viewing = it; clearImgs(); window.scrollTo(0, 0);
  const photo = it.kind === 'photo';
  $('v-site').textContent = it.site; $('v-sub').textContent = it.sub || ''; $('v-sub').hidden = !it.sub; $('v-user').textContent = it.user || '—';
  $('v-folder').textContent = folderLine(it.folder); $('v-moved').hidden = true;
  $('v-pw').textContent = '••••••••'; $('v-show').textContent = '👁 הצג סיסמה';
  $('v-textpart').hidden = photo;
  $('v-ocrbtn').hidden = !photo;
  show('view');
  // ברשומה מוקלדת התמונה המקורית מוצגת רק לפי בקשה, כדי שהסיסמה שבה לא תיחשף
  $('v-showimg').hidden = photo || !(it.imgs || []).length;
  showExtra(it);
  $('v-flag').hidden = $('v-ok').hidden = !it.review;
  // ברשומה שמחכה לאימות התמונה מוצגת מיד, להשוואה
  if (it.review) $('v-showimg').hidden = true;
  if (photo || it.review) await showImgs(it);
}
async function showImgs(it) {
  clearImgs();
  for (const id of it.imgs || []) {
    try {
      const rec = await kv.get('img:' + id); if (!rec || viewing !== it) continue;
      const url = URL.createObjectURL(new Blob([await VC.decBytes(dk, rec)], { type: 'image/jpeg' }));
      imgUrls.push(url);
      const im = document.createElement('img'); im.src = url; im.alt = it.site; $('v-imgs').append(im);
    } catch (_) { toast('לא ניתן לפתוח את התמונה'); }
  }
}
$('v-showimg').onclick = () => { $('v-showimg').hidden = true; showImgs(viewing); };
$('v-move').onclick = async () => {
  const it = viewing; if (!it) return;
  const folder = await pickFolder('לאיזו תיקייה להעביר?', it.folder);
  if (folder === undefined || !dk || folder === (it.folder || null)) return;
  it.folder = folder; cur = folder; await saveItems();
  $('v-folder').textContent = folderLine(folder);
  const m = $('v-moved'); m.textContent = folder ? '✅ הועבר לתיקייה "' + pathOf(folder) + '"' : '✅ הוצא מהתיקייה';
  m.hidden = false; m.classList.remove('flash'); void m.offsetWidth; m.classList.add('flash');
  window.scrollTo({ top: 0, behavior: 'smooth' });
};
// ---- צילום דף ושמירה כתמונה מוצפנת ----
// בזמן שהמצלמה או הגלריה פתוחות האפליקציה יוצאת לרקע: לא נועלים אז, ומחדשים את הטיימר בחזרה
let picking = false;
$('m-photo').onclick = () => { picking = true; clearTimeout(idleT); $('p-file').click(); };
window.addEventListener('focus', () => { if (picking) setTimeout(() => { picking = false; touch(); }, 1500); });
async function shrink(file, max = 1800) {
  // טעינה דרך אלמנט תמונה: מטפל בכיוון (EXIF) ובפורמטים של האייפון בצורה הכי תואמת
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('decode')); i.src = url; });
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    if (!w0 || !h0) throw new Error('empty');
    const sc = Math.min(1, max / Math.max(w0, h0));
    const c = document.createElement('canvas'); c.width = Math.round(w0 * sc); c.height = Math.round(h0 * sc);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
    if (!blob) throw new Error('toBlob');
    return new Uint8Array(await blob.arrayBuffer());
  } finally { URL.revokeObjectURL(url); }
}
// כמה תמונות ברצף תחת שם אחד: אוספים (בזיכרון בלבד, מוקטנות) ואז שומרים הכול יחד
let pending = [], addTo = null;
function startPick() { picking = true; clearTimeout(idleT); $('p-file').click(); }
$('m-photo').onclick = () => { addTo = null; pending = []; startPick(); };
$('e-addimg').onclick = () => { addTo = editing; pending = []; startPick(); };
$('p-file').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) { if (!pending.length) addTo = null; return; }
  if (!dk) { pending = []; addTo = null; return toast('הכספת ננעלה בזמן הצילום. פתח אותה ונסה שוב'); }
  try {
    for (let i = 0; i < files.length; i++) { toast('מעבד תמונה ' + (i + 1) + ' מתוך ' + files.length + '...'); pending.push(await shrink(files[i])); }
  } catch (err) {
    toast('קריאת התמונה נכשלה: ' + (err && err.name) + ' ' + (err && err.message ? err.message.slice(0, 60) : ''));
    if (!pending.length) { addTo = null; return; }
  }
  afterPick();
};
async function afterPick() {
  const save = await dialog('נבחרו ' + pending.length + ' תמונות. לשמור, או להוסיף עוד?', { ok: 'שמירה', no: 'הוספת תמונות' });
  if (!save) return startPick();
  let title = null;
  if (!addTo) {
    title = await dialog('שם לתמונות (למשל: סיסמאות Gmail)', { input: true, value: 'תמונות ' + new Date().toLocaleDateString('he-IL') });
    if (!title) { pending = []; return toast('בוטל, לא נשמר כלום'); }
  }
  try {
    toast('מצפין ושומר...');
    const ids = [];
    for (const bytes of pending) { const id = crypto.randomUUID(); await kv.set('img:' + id, await VC.encBytes(dk, bytes)); ids.push(id); }
    const target = addTo;
    if (target) target.imgs = (target.imgs || []).concat(ids);
    else items.push({ id: crypto.randomUUID(), site: title, user: '', pw: '', kind: 'photo', imgs: ids, folder: cur });
    await saveItems(); pending = []; addTo = null;
    if (target) openView(target); else { $('m-q').value = ''; renderList(); }
    toast('נשמר בכספת. מחק את התמונות המקוריות מהגלריה ואת הדף מהשולחן');
  } catch (err) { toast('שמירת התמונה נכשלה: ' + (err && err.name) + ' ' + (err && err.message ? err.message.slice(0, 60) : '')); }
}
$('v-show').onclick = () => {
  const hidden = $('v-pw').textContent === '••••••••';
  $('v-pw').textContent = hidden ? viewing.pw : '••••••••';
  $('v-show').textContent = hidden ? '🙈 הסתר סיסמה' : '👁 הצג סיסמה';
};
$('v-copy').onclick = () => copyPw(viewing);
$('v-copyu').onclick = async () => { try { await navigator.clipboard.writeText(viewing.user); toast('שם המשתמש הועתק'); } catch (_) { toast('ההעתקה נחסמה'); } };
const goEdit = () => { $('v-pw').textContent = ''; clearImgs(); openEdit(viewing); };
$('v-editbtn').onclick = goEdit; $('v-edit2').onclick = goEdit;
const goBack = () => { $('v-pw').textContent = ''; viewing = null; clearImgs(); show('main'); renderList(); window.scrollTo(0, 0); };
$('v-back').onclick = goBack; $('v-back2').onclick = goBack;

// ---- שדות נוספים (שם חופשי וערך, למשל הערה או קוד) ----
function extraRow(x = { name: '', value: '' }) {
  const row = document.createElement('div'); row.className = 'xrow';
  const n = document.createElement('input'); n.placeholder = 'שם השדה (למשל: הערה, קוד, מספר חשבון)'; n.value = x.name; n.autocomplete = 'off';
  const v = document.createElement('textarea'); v.placeholder = 'תוכן'; v.rows = 2; v.value = x.value; v.dir = 'auto'; v.autocomplete = 'off'; v.setAttribute('autocorrect', 'off'); v.spellcheck = false;
  const d = document.createElement('button'); d.textContent = 'הסרת השדה'; d.onclick = () => row.remove();
  row.append(n, v, d); $('e-extra').append(row);
  return n;
}
const readExtra = () => [...$('e-extra').children].map(r => ({ name: r.querySelector('input').value.trim(), value: r.querySelector('textarea').value.trim() })).filter(x => x.value);
function showExtra(it) {
  const box = $('v-extra'); box.textContent = '';
  for (const x of it.extra || []) {
    const f = document.createElement('div'); f.className = 'field';
    const n = document.createElement('small'); n.textContent = x.name || 'הערה';
    const v = document.createElement('div'); v.className = 'val'; v.dir = 'auto'; v.textContent = x.value;
    const c = document.createElement('button'); c.textContent = 'העתק';
    c.onclick = () => copyPw({ pw: x.value });
    f.append(n, v, c); box.append(f);
  }
}
$('e-addfield').onclick = () => extraRow().focus();

// ---- עריכה ----
function openEdit(it) {
  $('e-extra').textContent = ''; ((it && it.extra) || []).forEach(x => extraRow(x));
  editing = it || null;
  $('e-title').textContent = it ? 'עריכה' : 'רשומה חדשה';
  $('e-site').value = it ? it.site : ''; $('e-sub').value = (it && it.sub) || ''; $('e-user').value = it ? it.user : ''; $('e-pw').value = it ? it.pw : '';
  $('e-pw').type = 'password'; $('e-del').hidden = !it;
  $('e-textpart').hidden = !!(it && it.kind === 'photo');
  $('e-addimg').hidden = !(it && it.kind === 'photo');
  $('e-site').placeholder = (it && it.kind === 'photo') ? 'שם התמונות' : 'למשל: כניסת אינסטגרם';
  window.scrollTo(0, 0);
  eColor = (it && it.color) || ''; drawColors();
  fillFolders($('e-folder'), it ? it.folder : cur);
  show('edit');
}
// ---- תיקיות ----
$('m-newf').onclick = async () => {
  const name = await dialog('שם התיקייה החדשה', { input: true }); if (!name) return;
  folders.push({ id: crypto.randomUUID(), name, parent: cur });
  await saveItems(); renderList();
};
$('m-renf').onclick = async () => {
  const f = folders.find(x => x.id === cur); if (!f) return;
  const name = await dialog('שם חדש לתיקייה', { input: true, value: f.name }); if (!name) return;
  f.name = name; await saveItems(); renderList();
};
$('m-colf').onclick = async () => {
  const f = folders.find(x => x.id === cur); if (!f) return;
  const k = await pickColor('צבע לתיקייה "' + f.name + '"', f.color); if (k === undefined) return;
  if (k) f.color = k; else delete f.color;
  await saveItems(); renderList();
};
$('m-delf').onclick = async () => {
  const f = folders.find(x => x.id === cur); if (!f) return;
  const ids = inside(f.id);
  if (ids.length > 1 || items.some(i => ids.includes(i.folder))) return toast('אי אפשר למחוק תיקייה שאינה ריקה. העבר או מחק קודם את התוכן');
  if (!(await dialog('למחוק את התיקייה "' + f.name + '"?'))) return;
  folders = folders.filter(x => x.id !== f.id); cur = f.parent; await saveItems(); renderList();
};
$('m-add').onclick = () => openEdit(null);
$('e-show').onclick = () => { const p = $('e-pw'); p.type = p.type === 'password' ? 'text' : 'password'; };
$('e-gen').onclick = () => { $('e-pw').value = VC.gen(20); $('e-pw').type = 'text'; };
$('e-cancel').onclick = () => { $('e-pw').value = ''; if (editing) openView(editing); else show('main'); };
$('e-save').onclick = async () => {
  const site = $('e-site').value.trim(), sub = $('e-sub').value.trim(), user = $('e-user').value.trim(), pw = $('e-pw').value;
  const isPhoto = !!(editing && editing.kind === 'photo'), extra = readExtra();
  if (!site || (!isPhoto && !pw && !extra.length)) return toast(isPhoto ? 'חסר שם' : 'חסר תיאור או סיסמה');
  const folder = $('e-folder').value || null, color = eColor;
  if (editing && isPhoto) Object.assign(editing, { site, sub, folder, extra, color });
  else if (editing) { Object.assign(editing, { site, sub, user, pw, folder, extra, color }); delete editing.review; }
  else items.push({ id: crypto.randomUUID(), site, sub, user, pw, folder, extra, color });
  cur = folder;
  await saveItems(); $('e-pw').value = ''; $('e-extra').textContent = ''; show('main'); $('m-q').value = ''; renderList(); touch();
};
async function delRecord(gone) {
  if (!gone || !(await dialog('למחוק את "' + gone.site + '"? אי אפשר לבטל את המחיקה.', { ok: 'כן, למחוק', no: 'לא', danger: true }))) return;
  items = items.filter(i => i !== gone);
  // תמונה יכולה להיות משותפת לכמה רשומות או להמתין בתור: מוחקים רק אם אין לה שימוש אחר
  for (const id of gone.imgs || []) if (!items.some(i => (i.imgs || []).includes(id)) && !queue.some(q => q.imgId === id)) await kv.del('img:' + id);
  editing = null; viewing = null; $('e-pw').value = ''; $('v-pw').textContent = ''; clearImgs();
  await saveItems(); show('main'); renderList(); toast('נמחק');
}
$('e-del').onclick = () => delRecord(editing);
$('v-del').onclick = () => delRecord(viewing);

// ---- הגדרות: גיבוי ו-Face ID ----
$('t-exp').onclick = async () => {
  const imgs = {};
  for (const k of await kv.keys()) if (String(k).startsWith('img:')) imgs[String(k).slice(4)] = await kv.get(k);
  const blob = new Blob([JSON.stringify({ v: vault.v, salt: vault.salt, iter: vault.iter, wrapPw: vault.wrapPw, data: vault.data, imgs })], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'vault-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.append(a); a.click(); a.remove();
  await kv.set('lastBackup', Date.now()); $('t-msg').textContent = 'הגיבוי נוצר. שמור אותו בענן הפרטי שלך.';
};
$('t-imp').onchange = e => importFile(e.target.files[0], false);
async function importFile(file, fromSetup) {
  if (!file) return;
  try {
    const v = JSON.parse(await file.text());
    if (v.v !== 1 || !v.salt || !v.wrapPw || !v.data) throw new Error('bad');
    if (!fromSetup && !(await dialog('הייבוא יחליף את כל הכספת הקיימת. להמשיך?'))) return;
    for (const k of await kv.keys()) if (String(k).startsWith('img:')) await kv.del(k);
    for (const [id, rec] of Object.entries(v.imgs || {})) if (rec && rec.iv && rec.ct) await kv.set('img:' + id, rec);
    vault = { v: v.v, salt: v.salt, iter: v.iter, wrapPw: v.wrapPw, data: v.data };
    await persistVault();
    await kv.set('credId', null);
    toast('יובא. פתח עם הסיסמה הראשית'); lock(); initLock();
  } catch (_) { toast('הקובץ לא תקין'); }
}
$('t-face').onclick = async () => {
  const pw = $('t-pw').value;
  if (!pw) { $('t-msg').textContent = 'הקלד קודם את הסיסמה הראשית בשדה שמעל הכפתור.'; return; }
  let step = 'start';
  try {
    // קודם מבקשים Face ID (חייב להיות מיד אחרי הלחיצה), ורק אחר כך בודקים סיסמה
    const salt = VC.rnd(32);
    step = 'create';
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: VC.rnd(32), rp: { name: 'כספת', id: location.hostname },
      user: { id: VC.rnd(16), name: 'vault', displayName: 'כספת' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      extensions: { prf: { eval: { first: salt } } }
    } });
    let res = cred.getClientExtensionResults().prf;
    let secret = res && res.results && res.results.first;
    if (!secret) {
      step = 'get';
      const a = await navigator.credentials.get({ publicKey: { challenge: VC.rnd(32), rpId: location.hostname, userVerification: 'required',
        allowCredentials: [{ type: 'public-key', id: cred.rawId }], extensions: { prf: { eval: { first: salt } } } } });
      res = a.getClientExtensionResults().prf; secret = res && res.results && res.results.first;
    }
    if (!secret) { $('t-msg').textContent = 'המכשיר לא תומך ב-Face ID לכספת. נשארים עם סיסמה.'; return; }
    step = 'wrap';
    await VC.addPrf(vault, pw, secret);
    await kv.set('credId', new Uint8Array(cred.rawId)); await kv.set('prfSalt', salt); await persistVault();
    $('t-pw').value = '';
    $('t-msg').textContent = 'Face ID הופעל.';
  } catch (e) {
    $('t-msg').textContent = step === 'wrap' ? 'הסיסמה הראשית שגויה.' : 'נכשל בשלב ' + step + ': ' + (e && e.name) + ' - ' + (e && e.message ? e.message.slice(0, 80) : '');
  }
};

// ---- הפעלה ----
const APP_V = 26;
$('t-ver').textContent = 'גרסה ' + APP_V;
async function initLock() {
  const hasFace = !!(vault && vault.wrapPrf && await kv.get('credId'));
  $('l-face').hidden = !hasFace;
  if (hasFace && !document.hidden) setTimeout(() => tryFace(true), 300);
}
(async () => {
  vault = (await kv.get('vault')) || null;
  show(vault ? 'lock' : 'setup');
  if (vault) initLock();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
