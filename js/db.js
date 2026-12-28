/* ============================================================
   db.js — طبقة قاعدة البيانات المحلية (IndexedDB خام، بلا مكتبات)
   Offline-first: كل شيء يُخزَّن على الهاتف.

   الإصدار 2: هوية عالمية للسجلات استعدادًا لمزامنة مستقبلية
   - id  = UUID نصّي يُولَّد في الجهاز (بدل رقم متزايد يتصادم بين الأجهزة)
   - updatedAt = وقت آخر تعديل (أساس «آخر تعديل يفوز»)
   - deletedAt = حذف ناعم (شاهد قبر) كي يعرف جهاز آخر أن السجل حُذف
   - معرّف نسخة اليوم «مُشتقّ» من (قالب + تاريخ) فلا تتضاعف بين الأجهزة
   ============================================================ */

/* تغيير جذري في بنية المفاتيح (أرقام متزايدة → UUID) ⇒ قاعدة جديدة بدل ترقية
   قد تُحجب. القديمة تُحذف تلقائيًا إن لم تكن مفتوحة في تبويب آخر. */
const DB_NAME = 'time-organizer-v2';
const DB_VERSION = 2;   // 2: إضافة مخزن listItems (قوائم التشك)
const LEGACY_DB_NAME = 'time-organizer';

function cleanupLegacyDB() {
  try {
    const req = indexedDB.deleteDatabase(LEGACY_DB_NAME);
    req.onblocked = () => {};   // مفتوحة في مكان آخر — نتجاهل، ستُحذف لاحقًا
  } catch {}
}

const STORES = {
  contexts:          { indexes: [] },
  priorities:        { indexes: [] },
  templates:         { indexes: [] },
  subtaskTemplates:  { indexes: [['templateId', 'templateId']] },
  dayLogs:           { indexes: [['date', 'date']] },
  instances:         { indexes: [['dayLogId', 'dayLogId'], ['date', 'date']] },
  subtaskInstances:  { indexes: [['taskInstanceId', 'taskInstanceId']] },
  inbox:             { indexes: [] },
  pomodoro:          { indexes: [['taskInstanceId', 'taskInstanceId']] },
  listItems:         { indexes: [['contextId', 'contextId']] },  // عناصر قوائم التشك (تسوق، كتب…)
};
const SETTINGS_STORE = 'settings'; // مفاتيح-قيم، خارج منطق الـUUID
/* قيمة queueOrder السحرية التي تعني «لم يُوضَع بعد» — يجب استعمالها في كل مكان
   ينشئ نسخة مهمة جديدة، وإلا فقيمة مختلفة عن غير قصد تُعامَل كـ«مُرتَّبة فعلًا»
   في وضع الترتيب اليدوي فتتكدّس عدة مهام على نفس الموضع (كما حدث فعلًا). */
const UNPLACED_ORDER = 999;

/* ---- توليد المعرّفات ---- */
function uid() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
/* معرّف مُشتقّ لنسخة اليوم: يولّده أي جهاز بنفس القيمة فلا يتكرر السجل */
function derivedInstanceId(templateId, date) { return `inst_${templateId}_${date}`; }

const nowISO = () => new Date().toISOString();

let _db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    if (_db) return resolve(_db);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    // ترقية إضافية فقط — لا تحذف مخزنًا موجودًا (وإلا ضاعت بيانات المستخدم)
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      for (const name of Object.keys(STORES)) {
        if (db.objectStoreNames.contains(name)) continue;
        const store = db.createObjectStore(name, { keyPath: 'id' });
        for (const [idxName, keyPath, opts] of STORES[name].indexes) store.createIndex(idxName, keyPath, opts || {});
      }
      if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
        db.createObjectStore(SETTINGS_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = (e) => {
      _db = e.target.result;
      // لو طلب تبويب آخر ترقية الإصدار، نغلق اتصالنا فورًا حتى لا نعطّله
      _db.onversionchange = () => { try { _db.close(); } catch {} _db = null; };
      resolve(_db);
    };
    req.onerror = (e) => reject(e.target.error);
    // اتصال قديم (تبويب آخر مفتوح) يمنع الترقية
    req.onblocked = () => reject(new Error('التطبيق مفتوح في تبويب آخر — أغلق بقية التبويبات ثم أعد التحميل'));
  });
}

function tx(store, mode = 'readonly') {
  return openDB().then((db) => db.transaction(store, mode).objectStore(store));
}

/* ---- عمليات CRUD عامة ---- */
const DB = {
  async add(store, value) {
    const rec = { ...value };
    if (store !== SETTINGS_STORE) {
      if (!rec.id) rec.id = uid();
      rec.createdAt = rec.createdAt || nowISO();
      rec.updatedAt = nowISO();
      if (rec.deletedAt === undefined) rec.deletedAt = null;
    }
    const s = await tx(store, 'readwrite');
    return new Promise((res, rej) => {
      const r = s.add(rec);
      r.onsuccess = () => res(rec.id ?? r.result);
      r.onerror = () => rej(r.error);
    });
  },
  async put(store, value, { touch = true } = {}) {
    const rec = { ...value };
    if (store !== SETTINGS_STORE) {
      if (!rec.id) rec.id = uid();
      if (!rec.createdAt) rec.createdAt = nowISO();   // سجل جديد بلا createdAt (مثل instanceFromTemplate)
      if (touch) rec.updatedAt = nowISO();
      if (rec.deletedAt === undefined) rec.deletedAt = null;
    }
    const s = await tx(store, 'readwrite');
    return new Promise((res, rej) => {
      const r = s.put(rec);
      r.onsuccess = () => res(rec.id ?? r.result);
      r.onerror = () => rej(r.error);
    });
  },
  async get(store, key) {
    const s = await tx(store);
    return new Promise((res, rej) => {
      const r = s.get(key);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  },
  /* حذف ناعم: يبقى شاهد قبر ليعرف جهاز آخر مستقبلًا أن السجل حُذف */
  async delete(store, key) {
    const row = await DB.get(store, key);
    if (!row) return;
    row.deletedAt = nowISO();
    return DB.put(store, row);
  },
  /* حذف نهائي (للاستيراد/التنظيف فقط) */
  async hardDelete(store, key) {
    const s = await tx(store, 'readwrite');
    return new Promise((res, rej) => {
      const r = s.delete(key);
      r.onsuccess = () => res();
      r.onerror = () => rej(r.error);
    });
  },
  async all(store, { includeDeleted = false } = {}) {
    const s = await tx(store);
    return new Promise((res, rej) => {
      const r = s.getAll();
      r.onsuccess = () => res((r.result || []).filter((x) => includeDeleted || !x.deletedAt));
      r.onerror = () => rej(r.error);
    });
  },
  async byIndex(store, indexName, value, { includeDeleted = false } = {}) {
    const s = await tx(store);
    return new Promise((res, rej) => {
      const r = s.index(indexName).getAll(value);
      r.onsuccess = () => res((r.result || []).filter((x) => includeDeleted || !x.deletedAt));
      r.onerror = () => rej(r.error);
    });
  },
  async clearAll() {
    const db = await openDB();
    const names = Array.from(db.objectStoreNames);
    const t = db.transaction(names, 'readwrite');
    names.forEach((n) => t.objectStore(n).clear());
    return new Promise((res) => { t.oncomplete = res; });
  },
};

/* ---- الإعدادات (مفتاح-قيمة) ---- */
const Settings = {
  async get(key, fallback = null) {
    const row = await DB.get(SETTINGS_STORE, key);
    return row ? row.value : fallback;
  },
  async set(key, value) { return DB.put(SETTINGS_STORE, { key, value }); },
  async all() {
    const rows = await DB.all(SETTINGS_STORE);
    const out = {};
    rows.forEach((r) => (out[r.key] = r.value));
    return out;
  },
};

const DEFAULT_SETTINGS = {
  nextTaskMode: 'auto',
  keepScreenOn: false,
  eveningReminder: false,
  eveningReminderTime: '21:00',
  dayStartHour: 5,
  dayEndHour: 23,
  pomodoroFocus: 25,
  pomodoroBreak: 5,
  pomodoroEnabled: true,
  taskReminders: true,
  countInterruptions: true,
  dayPeriodsEnabled: false,
  groupByContext: false,
  lastBackupAt: null,      // تاريخ آخر نسخة احتياطية
  backupReminderDays: 14,  // يذكّرك بعد كم يوم
};

/* ============================================================
   السياقات: النوع، اللون التلقائي، الاستعمال والحذف
   ============================================================ */

/* نوع السياق:
   'tasks' يدخل الطابور اليومي · 'list' قائمة تشك · 'notes' موضوع تتراكم تحته نقاط
   القائمة والموضوع كلاهما «مساحة» خارج الطابور والدرجة تمامًا. */
const kindOf = (c) => (c && c.kind) || 'tasks';
const isListContext = (c) => kindOf(c) === 'list';
const isNotesContext = (c) => kindOf(c) === 'notes';
const isSpaceContext = (c) => isListContext(c) || isNotesContext(c);
const KIND_META = {
  tasks: { icon: '📋', label: 'مهام',  desc: 'تدخل طابور اليوم وتُحسب في الدرجة' },
  list:  { icon: '🛒', label: 'قائمة', desc: 'عناصر بتشك — خارج الطابور والدرجة' },
  notes: { icon: '📝', label: 'موضوع', desc: 'نقاط تتراكم، لكل نقطة نص طويل وتاريخ' },
};

/* لوحة ألوان متباينة — تُستهلك بالترتيب ثم نولّد ألوانًا جديدة */
const CONTEXT_PALETTE = [
  '#4f46e5', '#0f9d58', '#7c3aed', '#e8710a', '#0891b2',
  '#d93025', '#16a34a', '#db2777', '#65a30d', '#2563eb',
];

/* أول لون غير مستعمل؛ فإن استُهلكت اللوحة نولّد لونًا بالزاوية الذهبية (أقصى تباين) */
function nextContextColor(existingColors = []) {
  const used = new Set(existingColors.map((c) => String(c || '').toLowerCase()));
  const free = CONTEXT_PALETTE.find((c) => !used.has(c.toLowerCase()));
  if (free) return free;
  const hue = Math.round((used.size * 137.508) % 360);   // 137.5° = الزاوية الذهبية
  return `hsl(${hue} 65% 45%)`;
}

/* كم عنصرًا يستعمل هذا السياق؟ (لمنع حذف سياق مستعمل بصمت) */
async function contextUsage(contextId) {
  const templates = (await DB.all('templates')).filter((t) => t.contextId === contextId);
  const instances = (await DB.all('instances')).filter((i) => i.contextId === contextId);
  const items = await DB.byIndex('listItems', 'contextId', contextId);
  return { templates: templates.length, instances: instances.length, items: items.length,
           total: templates.length + instances.length + items.length };
}

/* نقل كل ما يستعمل سياقًا إلى سياق آخر */
async function moveContextContents(fromId, toId) {
  let moved = 0;
  for (const t of (await DB.all('templates')).filter((x) => x.contextId === fromId)) { t.contextId = toId; await DB.put('templates', t); moved++; }
  for (const i of (await DB.all('instances')).filter((x) => x.contextId === fromId)) { i.contextId = toId; await DB.put('instances', i); moved++; }
  for (const it of await DB.byIndex('listItems', 'contextId', fromId)) { it.contextId = toId; await DB.put('listItems', it); moved++; }
  return moved;
}

/* ============================================================
   عناصر القوائم (تسوق، كتب…)
   ============================================================ */

/* تنظيف سطر ملصوق من واتساب: يزيل الشرطات والنقاط والأرقام والعلامات في البداية */
function cleanListLine(raw) {
  let s = String(raw ?? '').replace(/[‎‏]/g, '').trim();
  for (let k = 0; k < 3; k++) {
    s = s.replace(/^\s*(?:[-–—*•·●▪◦‣>]+|\d+\s*[.)\-–:]|\[\s*[xX ]?\s*\]|[✔✅☑️❌])\s*/u, '').trim();
  }
  return s;
}

async function listItemsOf(contextId) {
  const items = await DB.byIndex('listItems', 'contextId', contextId);
  return items.sort((a, b) => a.order - b.order);
}

/* إضافة عناصر دفعة واحدة (لصق من واتساب) — ينظّف ويتجاهل الفارغ والمكرر.
   نفس المخزن يخدم «القائمة» و«الموضوع»: الفرق أن الموضوع يستعمل حقل body الطويل. */
async function addListItems(contextId, text) {
  const existing = await listItemsOf(contextId);
  const seen = new Set(existing.filter((i) => !i.isDone).map((i) => i.title.trim().toLowerCase()));
  let order = existing.length ? Math.max(...existing.map((i) => i.order)) + 1 : 0;
  const added = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const title = cleanListLine(raw);
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    await DB.add('listItems', { contextId, title, body: '', isDone: false, doneAt: null, order: order++ });
    added.push(title);
  }
  return added;
}

/* نقطة في موضوع: عنوان + نص طويل (+ التاريخ يأتي من createdAt/updatedAt تلقائيًا) */
async function addNote(contextId, title, body = '') {
  const existing = await listItemsOf(contextId);
  const order = existing.length ? Math.max(...existing.map((i) => i.order)) + 1 : 0;
  return DB.add('listItems', { contextId, title: title.trim(), body: String(body), isDone: false, doneAt: null, order });
}

async function updateNote(item, { title, body }) {
  if (title !== undefined) item.title = String(title).trim();
  if (body !== undefined) item.body = String(body);
  await DB.put('listItems', item);   // updatedAt يُحدَّث تلقائيًا
  return item;
}

async function toggleListItem(item) {
  item.isDone = !item.isDone;
  item.doneAt = item.isDone ? nowISO() : null;
  await DB.put('listItems', item);
  return item;
}

/* مسح العناصر المشتراة (تبقى مشطوبة حتى يطلب المستخدم مسحها) */
async function clearDoneListItems(contextId) {
  const items = await listItemsOf(contextId);
  const done = items.filter((i) => i.isDone);
  for (const i of done) await DB.delete('listItems', i.id);
  return done.length;
}

/* فترات اليوم */
const PERIODS = [
  { id: 'any',     name: 'بلا فترة', icon: '•',  from: 0,  to: 24 },
  { id: 'morning', name: 'صباح',     icon: '🌅', from: 5,  to: 12 },
  { id: 'noon',    name: 'ظهر',      icon: '☀️', from: 12, to: 17 },
  { id: 'evening', name: 'مساء',     icon: '🌙', from: 17, to: 24 },
];
function currentPeriod() {
  const h = new Date().getHours();
  return PERIODS.find((p) => p.id !== 'any' && h >= p.from && h < p.to)?.id || 'any';
}

/* ---- البذور الأولية (أول تشغيل) ---- */
async function seedIfEmpty() {
  const priorities = await DB.all('priorities');
  if (priorities.length === 0) {
    for (const p of [
      { name: 'حرج',     color: '#d93025', weight: 4, order: 0 },
      { name: 'مهم',     color: '#e8710a', weight: 3, order: 1 },
      { name: 'عادي',    color: '#1a73e8', weight: 2, order: 2 },
      { name: 'اختياري', color: '#9aa0aa', weight: 1, order: 3 },
    ]) await DB.add('priorities', p);
  }
  let contexts = await DB.all('contexts');
  if (contexts.length === 0) {
    for (const c of [
      { name: 'مهام',  color: '#4f46e5', icon: '📋', order: 0, isArchived: false, kind: 'tasks' },
      { name: 'أفكار', color: '#0f9d58', icon: '💡', order: 1, isArchived: false, kind: 'tasks' },
      { name: 'شخصي', color: '#7c3aed', icon: '👤', order: 2, isArchived: false, kind: 'tasks' },
      { name: 'تعلّم', color: '#e8710a', icon: '📖', order: 3, isArchived: false, kind: 'tasks' },
    ]) await DB.add('contexts', c);
    contexts = await DB.all('contexts');
  }

  // سياقات قديمة بلا نوع ⇒ تُعتبر «مهام»
  for (const c of contexts.filter((x) => !x.kind)) {
    c.kind = 'tasks';
    await DB.put('contexts', c, { touch: false });
  }

  // قائمة التسوق: تُنشأ مرة واحدة (حتى لمن لديه بيانات سابقة)
  if (!contexts.some(isListContext)) {
    await DB.add('contexts', {
      name: 'تسوق', color: nextContextColor(contexts.map((c) => c.color)),
      icon: '🛒', order: contexts.length, isArchived: false, kind: 'list',
    });
  }
  const existing = await Settings.all();
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    if (!(k in existing)) await Settings.set(k, v);
  }
}

/* ============================================================
   منطق الأيام: التوليد اليومي، الترحيل، إغلاق اليوم، الحساب
   ============================================================ */

function todayStr(dayStartHour = 5) {
  const now = new Date();
  const shifted = new Date(now.getTime() - dayStartHour * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function weekday(dateStr) { return new Date(dateStr + 'T12:00:00').getDay(); }

function isTemplateDueOn(t, dateStr) {
  if (!t.isActive) return false;
  const rec = t.recurrence || { type: 'daily' };
  if (rec.type === 'daily') return true;
  if (rec.type === 'weekdays') return (rec.days || []).includes(weekday(dateStr));
  return false;
}

async function instanceFromTemplate(t, dayLog) {
  const inst = {
    id: derivedInstanceId(t.id, dayLog.date),   // معرّف مُشتقّ: لا يتضاعف بين الأجهزة
    templateId: t.id,
    dayLogId: dayLog.id,
    date: dayLog.date,
    title: t.title,
    contextId: t.contextId,
    priorityId: t.priorityId,
    estimatedMinutes: t.estimatedMinutes || 0,
    status: 'not_started',
    queueOrder: UNPLACED_ORDER,   // «غير مُرتَّبة بعد» — نفس سنتينل newInstance، لا صفرًا مختلفًا
    startedAt: null,
    completedAt: null,
    actualMinutes: 0,
    overrunMinutes: 0,
    remainingSeconds: (t.estimatedMinutes || 0) * 60,
    origin: 'template',
    rollover: t.rollover || 'carry',
    rolloverFrom: null,
    reminderTime: t.reminderTime || null,
    reminded: false,
    period: t.period || 'any',
    interruptions: 0,
    pomodoroCount: 0,
    missedDays: 0,
  };
  await DB.put('instances', inst); // put لا add: آمن لو وُلّد المعرّف نفسه مسبقًا
  const subs = await DB.byIndex('subtaskTemplates', 'templateId', t.id);
  subs.sort((a, b) => a.order - b.order);
  for (const st of subs) {
    await DB.put('subtaskInstances', {
      id: `sub_${st.id}_${dayLog.date}`,          // مُشتقّ أيضًا
      taskInstanceId: inst.id, title: st.title, isDone: false, order: st.order,
    });
  }
  return inst.id;
}

async function carryInstance(prev, dayLog) {
  const inst = { ...prev };
  inst.id = uid();                       // مهمة مُرحّلة = سجل جديد
  inst.dayLogId = dayLog.id;
  inst.date = dayLog.date;
  inst.status = 'not_started';
  inst.startedAt = null;
  inst.completedAt = null;
  inst.overrunMinutes = 0;
  inst.remainingSeconds = (prev.estimatedMinutes || 0) * 60;
  inst.rolloverFrom = prev.date;
  inst.reminded = false;
  inst.interruptions = 0;
  inst.pomodoroCount = 0;
  inst.missedDays = (prev.missedDays || 0) + 1;
  await DB.add('instances', inst);
  const subs = await DB.byIndex('subtaskInstances', 'taskInstanceId', prev.id);
  for (const st of subs.filter((s) => !s.isDone)) {
    await DB.add('subtaskInstances', { taskInstanceId: inst.id, title: st.title, isDone: false, order: st.order });
  }
  return inst.id;
}

async function computeDayScore(dayLog) {
  const insts = await DB.byIndex('instances', 'dayLogId', dayLog.id);
  const priorities = await DB.all('priorities');
  const wOf = (pid) => (priorities.find((p) => p.id === pid)?.weight) || 1;
  let totalW = 0, doneW = 0;
  for (const i of insts) {
    const w = wOf(i.priorityId) * Math.max(1, i.estimatedMinutes || 1);
    totalW += w;
    if (i.status === 'done') doneW += w;
  }
  return totalW === 0 ? 0 : Math.round((doneW / totalW) * 100);
}

async function closeDayLog(dayLog) {
  if (dayLog.closedAt) return;
  dayLog.dayScore = await computeDayScore(dayLog);
  dayLog.closedAt = nowISO();
  await DB.put('dayLogs', dayLog);
}

async function ensureToday() {
  await seedIfEmpty();
  const dayStartHour = await Settings.get('dayStartHour', 5);
  const date = todayStr(dayStartHour);

  const logs = await DB.all('dayLogs');
  let today = logs.find((l) => l.date === date);
  if (today) return today;

  const past = logs.filter((l) => l.date < date).sort((a, b) => (a.date < b.date ? 1 : -1));
  const prev = past[0] || null;

  const dayLogId = `day_${date}`;   // معرّف مُشتقّ من التاريخ
  await DB.put('dayLogs', {
    id: dayLogId, date, dayScore: 0, totalPlannedMinutes: 0,
    generatedAt: nowISO(), closedAt: null,
  });
  today = await DB.get('dayLogs', dayLogId);

  // 1) توليد المهام المتكررة المستحقة اليوم
  const templates = await DB.all('templates');
  for (const t of templates) {
    if (t.type === 'recurring' && isTemplateDueOn(t, date)) await instanceFromTemplate(t, today);
  }

  // 2) ترحيل غير المكتمل من آخر يوم (حسب سلوك كل مهمة)
  if (prev) {
    const prevInsts = await DB.byIndex('instances', 'dayLogId', prev.id);
    const todayInsts = await DB.byIndex('instances', 'dayLogId', today.id);
    for (const pi of prevInsts) {
      if (pi.status === 'done' || (pi.rollover || 'carry') !== 'carry') continue;
      // مهمة متكررة وُلّدت اليوم أصلًا: نَسِمها بأنها لم تُنجز أمس بدل إنشاء نسخة مكرّرة
      const twin = pi.templateId ? todayInsts.find((t) => t.templateId === pi.templateId) : null;
      if (twin) {
        twin.rolloverFrom = pi.date;
        twin.missedDays = (pi.missedDays || 0) + 1;
        await DB.put('instances', twin);
      } else {
        await carryInstance(pi, today);
      }
    }
    await closeDayLog(prev);
  }

  await recomputeQueueOrder(today.id);
  const insts = await DB.byIndex('instances', 'dayLogId', today.id);
  today.totalPlannedMinutes = insts.reduce((s, i) => s + (i.estimatedMinutes || 0), 0);
  await DB.put('dayLogs', today);
  return today;
}

/* الترتيب التلقائي بالأولوية. إن رتّب المستخدم يدويًا اليوم (dayLog.manualOrder)،
   لا نُعيد ترتيب الموجود — فقط نُلحق أي مهمة جديدة (queueOrder الافتراضي 999) في النهاية،
   وإلا فكل تعديل بسيط (إنجاز، حذف) كان سيمحو ترتيب المستخدم اليدوي. */
async function recomputeQueueOrder(dayLogId) {
  const dayLog = await DB.get('dayLogs', dayLogId);
  const insts = await DB.byIndex('instances', 'dayLogId', dayLogId);

  if (dayLog && dayLog.manualOrder) {
    const placed = insts.filter((i) => i.queueOrder !== UNPLACED_ORDER);
    const unplaced = insts.filter((i) => i.queueOrder === UNPLACED_ORDER)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    let next = placed.length ? Math.max(...placed.map((i) => i.queueOrder)) + 1 : 0;
    for (const i of unplaced) { i.queueOrder = next++; await DB.put('instances', i); }
    return;
  }

  const priorities = await DB.all('priorities');
  const wOf = (pid) => (priorities.find((p) => p.id === pid)?.weight) || 1;
  insts.sort((a, b) => wOf(b.priorityId) - wOf(a.priorityId) || (a.estimatedMinutes - b.estimatedMinutes));
  let order = 0;
  for (const i of insts) {
    if (i.queueOrder !== order) { i.queueOrder = order; await DB.put('instances', i); }
    order++;
  }
}

/* تفعيل/إلغاء الترتيب اليدوي لليوم الحالي */
async function setManualOrder(dayLog, on) {
  dayLog.manualOrder = on;
  await DB.put('dayLogs', dayLog);
  if (!on) await recomputeQueueOrder(dayLog.id);   // إلغاؤه يعيد الترتيب بالأولوية فورًا
  return dayLog;
}

/* ============================================================
   النسخ الاحتياطي: تصدير / استيراد
   ============================================================ */
const BACKUP_FORMAT = 'time-organizer-backup';

async function exportBackup() {
  // نسجّل وقت النسخة أولًا كي تحتويه اللقطة نفسها
  // (وإلا فاستعادةُ نسخة تُرجع الحالة إلى «لم تأخذ نسخة قط»)
  await Settings.set('lastBackupAt', nowISO());
  const data = {};
  for (const name of Object.keys(STORES)) data[name] = await DB.all(name, { includeDeleted: true });
  data[SETTINGS_STORE] = await DB.all(SETTINGS_STORE);
  return {
    format: BACKUP_FORMAT,
    version: DB_VERSION,
    exportedAt: nowISO(),
    counts: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])),
    data,
  };
}

/* mode: 'replace' يمسح كل شيء أولًا · 'merge' يدمج بـ«آخر تعديل يفوز» */
async function importBackup(payload, mode = 'replace') {
  if (!payload || payload.format !== BACKUP_FORMAT) throw new Error('ملف غير صالح — ليس نسخة احتياطية لهذا التطبيق');
  if (!payload.data) throw new Error('الملف لا يحتوي بيانات');

  if (mode === 'replace') await DB.clearAll();

  let written = 0, skipped = 0;
  for (const [name, rows] of Object.entries(payload.data)) {
    const known = name === SETTINGS_STORE || Object.keys(STORES).includes(name);
    if (!known || !Array.isArray(rows)) continue;
    for (const row of rows) {
      if (mode === 'merge' && name !== SETTINGS_STORE) {
        const cur = await DB.get(name, row.id);
        if (cur && (cur.updatedAt || '') > (row.updatedAt || '')) { skipped++; continue; } // آخر تعديل يفوز
      }
      await DB.put(name, row, { touch: false });
      written++;
    }
  }
  return { written, skipped };
}

/* هل حان وقت التذكير بالنسخ الاحتياطي؟ */
async function backupDue() {
  const s = await Settings.all();
  const days = s.backupReminderDays ?? 14;
  const hasData = (await DB.all('templates')).length > 0 || (await DB.all('instances')).length > 0;
  if (!hasData) return false;
  if (!s.lastBackupAt) return true;
  return (Date.now() - new Date(s.lastBackupAt).getTime()) > days * 86400000;
}

/* واجهة عامة للتطبيق */
window.AppDB = {
  DB, Settings, seedIfEmpty, ensureToday, recomputeQueueOrder,
  computeDayScore, closeDayLog, todayStr, DEFAULT_SETTINGS, PERIODS, currentPeriod,
  uid, derivedInstanceId, cleanupLegacyDB, setManualOrder, UNPLACED_ORDER,
  instanceFromTemplate, isTemplateDueOn,
  exportBackup, importBackup, backupDue, DB_VERSION, DB_NAME,
  kindOf, isListContext, isNotesContext, isSpaceContext, KIND_META,
  nextContextColor, CONTEXT_PALETTE,
  contextUsage, moveContextContents,
  cleanListLine, listItemsOf, addListItems, toggleListItem, clearDoneListItems,
  addNote, updateNote,
};
