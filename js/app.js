/* ============================================================
   app.js — منظّم اليوم (مساحات فقط)
   مبسّط للعمل بدون سيرفر
   ============================================================ */

// الوصول لـ IndexedDB عبر AppDB
const DB = AppDB.DB;
const loadContexts = () => DB.all('contexts').then((arr) => arr.sort((a, b) => a.order - b.order));
const listItemsOf = (id) => AppDB.listItemsOf(id);
const addListItems = (id, text) => AppDB.addListItems(id, text);
const toggleListItem = (item) => AppDB.toggleListItem(item);
const clearDoneListItems = (id) => AppDB.clearDoneListItems(id);
const isSpaceContext = (c) => AppDB.isSpaceContext(c);
const kindOf = (c) => AppDB.kindOf(c);
const KIND_META = AppDB.KIND_META;
const nextContextColor = (colors) => AppDB.nextContextColor(colors);

let STATE = {
  contexts: [],
  screen: 'spaces',
  listFilter: 'all',
  listSort: 'manual',
  listSearch: '',
  openSpace: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- الإقلاع ---------- */
async function boot() {
  // التحقق من دعم IndexedDB (لا يعمل على file:// في بعض المتصفحات)
  if (!window.indexedDB) {
    $('#view').innerHTML = `
      <div class="card" style="text-align:center;padding:30px">
        <div style="font-size:3rem;margin-bottom:10px">📱</div>
        <strong style="font-size:1.2rem;display:block;margin-bottom:8px">يحتاج التطبيق متصفحًا حديثًا</strong>
        <p class="muted">لعمل التطبيق، افتحه عبر متصفح Chrome أو Firefox على هاتفك،
        أو ارفعه على استضافة مجانية مثل GitHub Pages.</p>
        <p class="muted small" style="margin-top:15px">ℹ️ المتصفحات تمنع IndexedDB على بروتوكول file://</p>
      </div>`;
    return;
  }

  try {
    STATE.contexts = await loadContexts();
    bindNav();
    go('spaces');
  } catch (e) {
    console.error('[boot] فشل الإقلاع:', e);
    $('#view').innerHTML = `<div class="card"><strong>⚠️ تعذّر تشغيل التطبيق</strong>
      <div class="lbl">${esc(e.message || e)}</div>
      <p class="muted small" style="margin-top:10px">حاول تحديث الصفحة (Ctrl+Shift+R)</p></div>`;
  }
}

function bindNav() {
  $$('.nav-btn').forEach((b) => b.addEventListener('click', () => go(b.dataset.screen)));
}

async function go(screen) {
  STATE.screen = screen;
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.screen === screen));
  const view = $('#view');
  view.innerHTML = '';
  if (screen === 'spaces') await renderSpaces(view);
}

/* ---------- المساحات ---------- */
const ctxOf = (id) => STATE.contexts.find((c) => c.id === id);

/* ترتيب القائمة اليدوي: المشتراة تنزل دائمًا لأسفل، ثم ترتيب المستخدم */
const manualCmp = (a, b) => (a.isDone === b.isDone ? a.order - b.order : (a.isDone ? 1 : -1));

/* تحريك عنصر: 'top' | 'up' | 'down' | 'bottom' */
async function moveListItem(item, where, contextId) {
  const arr = (await listItemsOf(contextId)).sort(manualCmp);
  const from = arr.findIndex((x) => x.id === item.id);
  if (from < 0) return;
  const [moved] = arr.splice(from, 1);
  const to = where === 'top' ? 0
    : where === 'bottom' ? arr.length
    : where === 'up' ? Math.max(0, from - 1)
    : Math.min(arr.length, from + 1);
  arr.splice(to, 0, moved);
  for (let k = 0; k < arr.length; k++) {
    if (arr[k].order !== k) { arr[k].order = k; await DB.put('listItems', arr[k]); }
  }
  STATE.listSort = 'manual';
}

/* ========== شاشة المساحات ========== */
async function renderSpaces(view) {
  if (STATE.openSpace) {
    const ctx = STATE.contexts.find((c) => c.id === STATE.openSpace);
    if (!ctx) { STATE.openSpace = null; }
    else return renderListScreen(view, ctx);
  }

  const spaces = STATE.contexts.filter(isSpaceContext);

  // رأس الصفحة مع زر إضافة بارز
  const head = el('div', 'card');
  head.innerHTML = `
    <div class="row between">
      <div>
        <strong style="font-size:1.2rem">🗂️ مساحاتي</strong>
        <div class="muted small">قوائمي وملاحظاتي</div>
      </div>
      <button id="add-space-btn" class="btn" style="padding:10px 18px;font-size:1rem">＋ إضافة مساحة</button>
    </div>`;
  view.appendChild(head);

  // ربط زر الإضافة
  head.querySelector('#add-space-btn').addEventListener('click', () => newContextDialog('list'));

  if (!spaces.length) {
    view.appendChild(emptyState('لا مساحات بعد', 'اضغط "إضافة مساحة" لإنشاء قائمتك الأولى'));
  } else {
    const grid = el('div', 'space-grid');
    for (const c of spaces) {
      const items = await listItemsOf(c.id);
      const pending = items.filter((i) => !i.isDone).length;
      const card = el('button', 'space-card');
      card.style.setProperty('--sc', c.color);
      card.innerHTML = `
        <div class="sc-icon">${esc(c.icon)}</div>
        <div class="sc-name">${esc(c.name)}</div>
        <div class="sc-meta">${pending ? `<span class="sc-badge">${pending}</span> متبقٍّ` : '<span class="muted">فارغة</span>'}</div>
        <div class="sc-kind">${KIND_META[kindOf(c)].icon} ${esc(KIND_META[kindOf(c)].label)}</div>`;
      card.addEventListener('click', () => { STATE.openSpace = c.id; go('spaces'); });
      grid.appendChild(card);
    }
    view.appendChild(grid);
  }
}

/* شريط علوي داخل المساحة: رجوع + الاسم + ملاحظات المساحة */
function spaceHeader(view, ctx, subtitle) {
  const bar = el('div', 'row gap space-bar');
  const back = el('button', 'mini ghost', '‹ مساحاتي');
  back.addEventListener('click', () => { STATE.openSpace = null; go('spaces'); });
  bar.appendChild(back);
  view.appendChild(bar);

  const head = el('div', 'card');
  head.style.borderTop = `4px solid ${ctx.color}`;
  head.innerHTML = `
    <div class="row between">
      <strong>${esc(ctx.icon)} ${esc(ctx.name)}</strong>
      <span class="muted small">${esc(subtitle)}</span>
    </div>`;

  // صندوق ملاحظات المساحة
  const noteWrap = el('div', 'ctx-note');
  const hasNote = !!(ctx.notes || '').trim();
  const toggle = el('button', 'mini ghost', hasNote ? '📝 ملاحظات المساحة' : '📝 أضف ملاحظة');
  const editor = el('div'); editor.style.display = 'none';
  const ta = el('textarea', 'input area'); ta.rows = 5; ta.value = ctx.notes || '';
  ta.placeholder = 'اشرح الفكرة، أو أي شيء يخصّ هذه المساحة…';
  const saveBtn = el('button', 'mini ok', '💾 حفظ');
  saveBtn.addEventListener('click', async () => {
    ctx.notes = ta.value;
    await DB.put('contexts', ctx);
    STATE.contexts = await loadContexts();
    banner('💾 حُفظت الملاحظة');
    go('spaces');
  });
  editor.appendChild(ta); editor.appendChild(saveBtn);
  toggle.addEventListener('click', () => {
    const open = editor.style.display === 'none';
    editor.style.display = open ? '' : 'none';
    toggle.textContent = open ? '▾ إخفاء' : (hasNote ? '📝 ملاحظات' : '📝 أضف ملاحظة');
  });
  noteWrap.appendChild(toggle); noteWrap.appendChild(editor);
  if (hasNote) {
    const preview = el('div', 'ctx-note-preview', esc(ctx.notes));
    noteWrap.insertBefore(preview, editor);
  }
  head.appendChild(noteWrap);
  view.appendChild(head);
}

/* ========== شاشة القائمة (تسوق / كتب / …) ========== */
async function renderListScreen(view, ctx) {
  const items = await listItemsOf(ctx.id);
  const done = items.filter((i) => i.isDone);
  const pending = items.filter((i) => !i.isDone);

  spaceHeader(view, ctx, `${pending.length} متبقٍّ · ${done.length} مكتمل`);

  const head = el('div', 'card');
  head.innerHTML = `
    <div class="bar"><i style="width:${items.length ? (done.length / items.length) * 100 : 0}%;background:${ctx.color}"></i></div>
    <textarea id="li-text" class="input area" rows="2" placeholder="اكتب غرضًا… أو الصق عدة أسطر دفعة واحدة"></textarea>`;
  const addBtn = el('button', 'btn wide', '＋ إضافة');
  addBtn.addEventListener('click', async () => {
    const txt = $('#li-text').value;
    if (!txt.trim()) return;
    const added = await addListItems(ctx.id, txt);
    banner(added.length ? `✅ أُضيف ${added.length} عنصرًا` : 'ℹ️ كلها موجودة مسبقًا');
    go('spaces');
  });
  head.appendChild(addBtn);
  view.appendChild(head);

  // شرائح التصفية
  const bar = el('div', 'card');
  const fRow = el('div', 'chips');
  const FILTERS = [['all', 'الكل'], ['pending', 'المتبقي'], ['done', 'المكتمل']];
  FILTERS.forEach(([k, label]) => {
    const b = el('button', 'fchip' + (STATE.listFilter === k ? ' on' : ''), label);
    b.addEventListener('click', () => { STATE.listFilter = k; go('spaces'); });
    fRow.appendChild(b);
  });
  bar.appendChild(fRow);
  view.appendChild(bar);

  const rows = el('div');
  view.appendChild(rows);

  function renderListRows() {
    rows.innerHTML = '';
    let shown = items.slice();
    if (STATE.listFilter === 'pending') shown = shown.filter((i) => !i.isDone);
    if (STATE.listFilter === 'done') shown = shown.filter((i) => i.isDone);
    const q = (STATE.listSearch || '').trim().toLowerCase();
    if (q) shown = shown.filter((i) => i.title.toLowerCase().includes(q));

    if (STATE.listSort === 'alpha') shown.sort((a, b) => a.title.localeCompare(b.title, 'ar'));
    else if (STATE.listSort === 'newest') shown.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    else shown.sort(manualCmp);

    if (!shown.length) {
      rows.appendChild(emptyState(items.length ? 'لا نتائج' : 'القائمة فارغة',
        items.length ? 'جرّب تصفية أخرى.' : 'أضف أغراضك أعلاه.'));
      return;
    }

    shown.forEach((it, idx) => {
      const row = el('div', 'list-item' + (it.isDone ? ' done' : ''));
      row.style.borderInlineStartColor = ctx.color;
      const lbl = el('label', 'sub big grow');
      lbl.innerHTML = `<input type="checkbox" ${it.isDone ? 'checked' : ''}> <span class="${it.isDone ? 'done' : ''}">${esc(it.title)}</span>`;
      lbl.querySelector('input').addEventListener('change', async () => { await toggleListItem(it); go('spaces'); });
      row.appendChild(lbl);

      // أزرار الترتيب
      const mv = (icon, where, title, disabled) => {
        const b = el('button', 'mini icon' + (disabled ? ' off' : ''), icon);
        b.title = title;
        if (disabled) b.disabled = true;
        else b.addEventListener('click', async () => { await moveListItem(it, where, ctx.id); go('spaces'); });
        return b;
      };
      const grp = el('div', 'row move-grp');
      const first = idx === 0, last = idx === shown.length - 1;
      grp.appendChild(mv('⤒', 'top', 'إلى الأعلى', first));
      grp.appendChild(mv('▲', 'up', 'أعلى خطوة', first));
      grp.appendChild(mv('▼', 'down', 'أسفل خطوة', last));
      grp.appendChild(mv('⤓', 'bottom', 'إلى الأسفل', last));
      row.appendChild(grp);

      const del = el('button', 'mini danger', '🗑');
      del.addEventListener('click', async () => { await DB.delete('listItems', it.id); go('spaces'); });
      row.appendChild(del);
      rows.appendChild(row);
    });
  }
  renderListRows();

  if (done.length) {
    const clr = el('button', 'btn ghost wide', `🧹 امسح المكتمل (${done.length})`);
    clr.addEventListener('click', async () => {
      if (!confirm(`حذف ${done.length} عنصرًا مكتملًا؟`)) return;
      const n = await clearDoneListItems(ctx.id);
      banner(`🧹 حُذف ${n} عنصرًا`);
      go('spaces');
    });
    view.appendChild(clr);
  }
}

/* ========== حوار مساحة جديدة ========== */
async function newContextDialog(defaultKind = 'list') {
  const suggested = nextContextColor(STATE.contexts.map((c) => c.color));
  const body = el('div');
  const kindOpts = Object.entries(KIND_META)
    .filter(([k]) => k !== 'tasks')
    .map(([k, m]) => `<option value="${k}" ${k === defaultKind ? 'selected' : ''}>${m.icon} ${esc(m.label)}</option>`).join('');
  body.innerHTML = `
    <label class="fld">الاسم<input id="c-name" class="input" placeholder="مثال: تسوق"></label>
    <div class="row gap">
      <label class="fld grow">الرمز<input id="c-icon" class="input" value="📌"></label>
      <label class="fld grow">اللون<input id="c-color" class="input" type="color" value="${suggested.startsWith('#') ? suggested : '#607d8b'}"></label>
    </div>
    <label class="fld">النوع<select id="c-kind" class="input">${kindOpts}</select></label>
    <label class="fld">📝 ملاحظات (اختياري)
      <textarea id="c-notes" class="input area" rows="3" placeholder="اشرح الغرض من هذه المساحة…"></textarea></label>`;

  openModal('مساحة جديدة', body, async () => {
    const name = body.querySelector('#c-name').value.trim();
    if (!name) { alert('الاسم مطلوب'); return false; }
    if (STATE.contexts.some((c) => c.name.trim() === name)) { alert('يوجد مساحة بهذا الاسم'); return false; }
    const kind = body.querySelector('#c-kind').value;
    const newId = await DB.add('contexts', {
      name,
      icon: body.querySelector('#c-icon').value.trim() || '📌',
      color: body.querySelector('#c-color').value,
      kind,
      notes: body.querySelector('#c-notes').value,
      order: STATE.contexts.length,
      isArchived: false,
    });
    STATE.contexts = await loadContexts();
    banner('✅ أُضيفت المساحة');
    STATE.openSpace = newId;
    go('spaces');
    return true;
  });
}

/* ========== أدوات عامة ========== */
function banner(text) {
  const old = $('#banner'); if (old) old.remove();
  const b = el('div', 'banner', `<span>${esc(text)}</span>`);
  b.id = 'banner';
  const x = el('button', 'banner-x', '×'); x.addEventListener('click', () => b.remove());
  b.appendChild(x);
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 8000);
}

function emptyState(t, sub) { const d = el('div', 'empty'); d.innerHTML = `<div class="empty-t">${esc(t)}</div><div class="muted small">${esc(sub)}</div>`; return d; }

function openModal(title, bodyEl, onSave, saveLabel = 'حفظ') {
  const back = el('div', 'modal-back');
  const modal = el('div', 'modal');
  modal.appendChild(el('div', 'modal-h', esc(title)));
  const bodyWrap = el('div', 'modal-b'); bodyWrap.appendChild(bodyEl); modal.appendChild(bodyWrap);
  const foot = el('div', 'modal-f');
  const cancel = el('button', 'btn ghost', 'إلغاء'); cancel.addEventListener('click', () => back.remove());
  const save = el('button', 'btn', esc(saveLabel));
  save.addEventListener('click', async () => { const ok = await onSave(); if (ok !== false) back.remove(); });
  foot.appendChild(cancel); foot.appendChild(save); modal.appendChild(foot);
  back.appendChild(modal); back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  document.body.appendChild(back);
}

document.addEventListener('DOMContentLoaded', boot);