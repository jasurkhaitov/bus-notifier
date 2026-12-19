#!/usr/bin/env node
/**
 * Bus Notifier: avtoticket.uz saytida yangi avtobus reyslari paydo bo'lganda
 * Telegram orqali xabar beradi.
 *
 * Ishga tushirish:
 *   node bot.js            doimiy rejim (server / kompyuter)
 *   node bot.js --once     bitta tekshiruv (GitHub Actions cron uchun)
 *   node bot.js --test     Telegram'siz: saytdan nima kelayotganini ko'rsatadi
 *
 * Sayt o'z API'siga faqat o'z sahifasidan kelgan so'rovlarni qo'yadi, shuning uchun
 * bot saytni ko'rinmas Chrome'da (Playwright) oddiy foydalanuvchi kabi ochadi va
 * sahifa o'zi yuklagan reyslar ro'yxatini o'qiydi.
 *
 * O'rnatish (Node.js 18+):
 *   npm install
 *   npx playwright install --with-deps chromium
 */
'use strict';

const fs = require('fs');
const path = require('path');

// ------------------------------------------------------------------ sozlamalar
function loadDotenv(file = path.join(__dirname, '.env')) {
  if (!fs.existsSync(file)) return;
  for (let line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const i = line.indexOf('=');
    const key = line.slice(0, i).trim();
    const value = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadDotenv();

const env = (k, d) => process.env[k] || d;

const BOT_TOKEN = env('BOT_TOKEN', '');
const FROM_ID = Number(env('FROM_ID', '1726'));        // Toshkent shahri
const TO_ID = Number(env('TO_ID', '1722210'));         // Surxondaryo viloyati, Denov
const DATE_FROM = env('DATE_FROM', '2026-12-19');
const DATE_TO = env('DATE_TO', '2026-12-22');
const CHECK_INTERVAL = Number(env('CHECK_INTERVAL', '600'));   // soniya (10 daqiqa)
const STATE_FILE = env('STATE_FILE', path.join(__dirname, 'state.json'));
const SITE_BASE = env('SITE_BASE', 'https://avtoticket.uz').replace(/\/+$/, '');
const TELEGRAM_API = env('TELEGRAM_API', 'https://api.telegram.org').replace(/\/+$/, '');
const PAGE_TIMEOUT = Number(env('PAGE_TIMEOUT', '45')) * 1000; // ms
const PARALLEL = Math.max(1, Number(env('PARALLEL', '4')));          // bir vaqtda ochiladigan sahifalar
const BROWSER_CHANNEL = env('BROWSER_CHANNEL', '');                  // 'chrome' = tizimdagi Chrome
const ADMIN_IDS = env('ADMIN_IDS', '').split(',').map((x) => Number(x.trim())).filter(Boolean);
const FROM_NAME = env('FROM_NAME', 'Toshkent');
const TO_NAME = env('TO_NAME', 'Denov');

const siteUrl = (day) => `${SITE_BASE}/trips/${FROM_ID}/${TO_ID}/${day}`;

const WEEKDAYS = ['Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba', 'Yakshanba'];
const MONTHS = ['', 'yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul',
  'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];

// ------------------------------------------------------------------ yordamchilar
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stamp() {
  return new Date(Date.now() + 5 * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
}
const log = {
  info: (...a) => console.log(stamp(), 'INFO', ...a),
  warn: (...a) => console.warn(stamp(), 'WARNING', ...a),
  error: (...a) => console.error(stamp(), 'ERROR', ...a),
};

// Toshkent vaqti: UTC+5, yozgi vaqt yo'q
const tashkentNow = () => new Date(Date.now() + 5 * 3600e3);
const todayIso = () => tashkentNow().toISOString().slice(0, 10);

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function datesToCheck() {
  const out = [];
  let d = DATE_FROM > todayIso() ? DATE_FROM : todayIso();
  while (d <= DATE_TO) {
    out.push(d);
    d = addDays(d, 1);
  }
  return out;
}

/** "2026-12-30 17:00:00" -> { day, month, hm, weekday } */
function parseDeparture(s) {
  const [d, t = '00:00'] = String(s).split(' ');
  const [Y, M, D] = d.split('-').map(Number);
  const jsDay = new Date(Date.UTC(Y, M - 1, D)).getUTCDay(); // 0 = yakshanba
  return { day: D, month: M, hm: t.slice(0, 5), weekday: WEEKDAYS[(jsDay + 6) % 7] };
}

const money = (n) => String(Math.trunc(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ------------------------------------------------------------------ Telegram
class TelegramError extends Error {
  constructor(code, description, parameters) {
    super(`${code}: ${description}`);
    this.code = code;
    this.description = description || '';
    this.parameters = parameters || {};
  }
}

class Telegram {
  constructor(token) {
    this.base = `${TELEGRAM_API}/bot${token}/`;
  }

  async call(method, params = {}, httpTimeoutSec = 30) {
    // Tarmoq bir lahza uzilsa (fetch failed, timeout), 3 martagacha qayta urinamiz
    for (let attempt = 1; ; attempt++) {
      let data;
      try {
        const res = await fetch(this.base + method, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(httpTimeoutSec * 1000),
        });
        data = await res.json();
      } catch (e) {
        if (attempt >= 4) throw e;
        log.warn(`Telegram'ga ulanib bo'lmadi (${method}, ${e.message}), ${attempt * 5}s dan keyin qayta urinamiz`);
        await sleep(attempt * 5000);
        continue;
      }
      if (!data.ok) throw new TelegramError(data.error_code, data.description, data.parameters);
      return data.result;
    }
  }

  /** Natija: 'ok', 'gone' (chat yo'q / bot chiqarilgan), 'error' yoki yangi chat_id (raqam). */
  async send(chatId, text) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.call('sendMessage', {
          chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true,
        });
        return 'ok';
      } catch (e) {
        if (!(e instanceof TelegramError)) {
          log.warn(`sendMessage ${chatId}: ${e.message}`);
          return 'error';
        }
        if (e.code === 429) {
          await sleep(((e.parameters.retry_after || 5) + 1) * 1000);
          continue;
        }
        if (e.parameters.migrate_to_chat_id) {
          const newId = e.parameters.migrate_to_chat_id;
          await this.send(newId, text);
          return newId;
        }
        if (e.code === 403 || e.description.toLowerCase().includes('chat not found')) return 'gone';
        log.warn(`sendMessage ${chatId}: ${e.message}`);
        return 'error';
      }
    }
    return 'error';
  }
}

// ------------------------------------------------------------------ holat (state)
function loadState() {
  const state = { offset: 0, chats: [], titles: {}, seen: {}, last_check: null, current: [] };
  if (fs.existsSync(STATE_FILE)) {
    try {
      Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')));
    } catch (e) {
      log.error(`State faylini o'qib bo'lmadi (${e.message}), yangidan boshlanadi`);
    }
  }
  return state;
}

function saveState(state) {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_FILE);
}

function addChat(state, id) {
  if (!state.chats.includes(id)) {
    state.chats.push(id);
    log.info(`Obunachi qo'shildi: ${id}`);
  }
}

/** Guruh nomini eslab qolamiz (statistika uchun) */
function rememberTitle(state, chat) {
  if (!state.titles) state.titles = {};
  if (chat && chat.type !== 'private' && chat.title) state.titles[chat.id] = chat.title;
}

function countSubscribers(state) {
  const users = state.chats.filter((id) => id > 0).length;
  return { users, groups: state.chats.length - users };
}

async function formatStats(tg, state) {
  // Eski guruhlarning nomi saqlanmagan bo'lsa, Telegram'dan so'rab olamiz
  if (!state.titles) state.titles = {};
  for (const id of state.chats.filter((x) => x < 0 && !state.titles[x])) {
    try {
      const chat = await tg.call('getChat', { chat_id: id });
      if (chat.title) state.titles[id] = chat.title;
    } catch { /* nomini ololmasak, raqam bilan ko'rsatamiz */ }
  }
  const { users, groups } = countSubscribers(state);
  const lines = [
    '📊 <b>Statistika</b>',
    '',
    `👤 Foydalanuvchilar: <b>${users}</b>`,
    `👥 Guruhlar: <b>${groups}</b>`,
  ];
  const groupIds = state.chats.filter((id) => id < 0);
  for (const id of groupIds) lines.push(`   • ${esc((state.titles || {})[id] || `guruh ${id}`)}`);
  lines.push('', `📦 Jami obunachilar: <b>${state.chats.length}</b>`);
  if (state.last_check) lines.push(`🕐 Oxirgi tekshiruv: ${state.last_check}`);
  return lines.join('\n');
}

function removeChat(state, id) {
  const i = state.chats.indexOf(id);
  if (i !== -1) {
    state.chats.splice(i, 1);
    log.info(`Obunachi o'chirildi: ${id}`);
  }
}

// ------------------------------------------------------------------ sayt (Playwright)
class Site {
  async open() {
    const { chromium } = require('playwright');
    try {
      // GitHub serverida Chrome oldindan o'rnatilgan: uni ishlatsak, yuklab olish shart emas
      this.browser = await chromium.launch({ headless: true, ...(BROWSER_CHANNEL ? { channel: BROWSER_CHANNEL } : {}) });
    } catch (e) {
      if (!BROWSER_CHANNEL) throw e;
      log.warn(`${BROWSER_CHANNEL} topilmadi, Playwright Chromium ishlatiladi`);
      this.browser = await chromium.launch({ headless: true });
    }
    this.ctx = await this.browser.newContext({ locale: 'uz-UZ', timezoneId: 'Asia/Tashkent' });
    // Rasmlar va shriftlar kerak emas: tezroq yuklanadi
    await this.ctx.route('**/*', (route) => {
      const type = route.request().resourceType();
      return ['image', 'font', 'media'].includes(type) ? route.abort() : route.continue();
    });
    this.pages = [];
    return this;
  }

  async getPage() {
    return this.pages.pop() || this.ctx.newPage();
  }

  async close() {
    if (this.browser) await this.browser.close();
  }

  /** Bitta sana sahifasini ochadi va shu sana uchun reyslar ro'yxatini qaytaradi. */
  async trips(day) {
    const isTripsResponse = (r) => {
      if (!r.url().includes('/api/api-trips') || r.request().method() !== 'POST') return false;
      try {
        return JSON.parse(r.request().postData() || '{}').date === day;
      } catch {
        return false;
      }
    };
    const page = await this.getPage();
    let res;
    try {
      const [resp] = await Promise.all([
        page.waitForResponse(isTripsResponse, { timeout: PAGE_TIMEOUT }),
        page.goto(siteUrl(day), { waitUntil: 'commit', timeout: PAGE_TIMEOUT }),
      ]);
      res = await resp.json();
    } finally {
      this.pages.push(page);
    }
    if (!res.success) throw new Error(`Sayt xatosi: ${JSON.stringify(res.errors || res)}`);
    const d = (res.data || []).find((x) => x.name === day);
    return (d && d.trips) || [];
  }
}

// ------------------------------------------------------------------ matnlar
function rangeLabel() {
  const [, m1, d1] = DATE_FROM.split('-').map(Number);
  const [, m2, d2] = DATE_TO.split('-').map(Number);
  return m1 === m2 ? `${d1}–${d2} ${MONTHS[m2]}` : `${d1} ${MONTHS[m1]} – ${d2} ${MONTHS[m2]}`;
}

/** Trip'dan faqat kerakli maydonlar. */
function compact(t) {
  const seats = t.seats || 0;
  const sold = t.sold_seats || 0;
  return {
    id: t.id,
    departure_at: t.departure_at || '',
    trip_date: t.trip_date || String(t.departure_at || '').slice(0, 10),
    price: t.price || 0,
    free: Math.max(0, seats - sold),
    from: t.from_name_uz || 'Toshkent',
    to: t.to_name_uz || 'Denov',
    bus: t.bus_model_name || '',
    route: t.route_name_uz || '',
  };
}

/** Bo'sh joylar holati: 🟢 ko'p, 🟡 kam qoldi, 🔴 sotilgan */
function seatIcon(free) {
  if (free <= 0) return '🔴';
  if (free <= 10) return '🟡';
  return '🟢';
}

function seatText(free) {
  if (free <= 0) return 'Joy qolmagan';
  if (free <= 10) return `${free} ta joy qoldi`;
  return `${free} ta bo'sh joy`;
}

const routeTitle = () => `${esc(FROM_NAME)} ➜ ${esc(TO_NAME)}`;

function formatTrip(c) {
  const dep = parseDeparture(c.departure_at);
  const lines = [
    '🆕 <b>Yangi reys qo\'yildi!</b>',
    '',
    `🚏 <b>${esc(c.from)} ➜ ${esc(c.to)}</b>`,
    '',
    `📅 Sana: <b>${dep.day}-${MONTHS[dep.month]}, ${dep.weekday}</b>`,
    `🕔 Jo'nash: <b>${dep.hm}</b>`,
    `💵 Narx: <b>${money(c.price)} so'm</b>`,
    `💺 Joylar: ${seatIcon(c.free)} <b>${seatText(c.free)}</b>`,
  ];
  if (c.bus) lines.push(`🚌 Avtobus: ${esc(c.bus)}`);
  if (c.route) lines.push(`🛣 Reys: ${esc(c.route)}`);
  lines.push('', `🎫 <a href="${siteUrl(c.trip_date)}"><b>Chipta olish →</b></a>`);
  return lines.join('\n');
}

function formatStatus(state) {
  const trips = [...(state.current || [])].sort((a, b) => a.departure_at.localeCompare(b.departure_at));
  const head = [`🚌 <b>${routeTitle()}</b>`, `📆 ${rangeLabel()}`];

  if (!state.last_check) {
    return [...head, '', "⏳ Birinchi tekshiruv hali o'tmadi, biroz kuting."].join('\n');
  }
  if (!trips.length) {
    return [...head, '', "📭 Hozircha bu sanalarga reys qo'yilmagan.", '',
      `🕐 <i>Oxirgi tekshiruv: ${state.last_check}</i>`].join('\n');
  }

  const lines = [`${head[0]}`, `${head[1]} · <b>${trips.length} ta reys</b>`];
  let lastDay = '';
  for (const c of trips) {
    const dep = parseDeparture(c.departure_at);
    if (c.trip_date !== lastDay) {
      lastDay = c.trip_date;
      const url = siteUrl(c.trip_date);
      lines.push('', `📅 <b>${dep.day}-${MONTHS[dep.month]}, ${dep.weekday}</b>`,
        `🔗 <a href="${url}">${url.replace(/^https?:\/\//, '')}</a>`);
    }
    const seats = c.free > 0 ? `${c.free} joy` : 'sotilgan';
    lines.push(`${seatIcon(c.free)} ${dep.hm} · ${money(c.price)} so'm · ${seats}`);
  }
  lines.push('', '🟢 joy bor   🟡 kam qoldi   🔴 sotilgan',
    `🕐 <i>Oxirgi tekshiruv: ${state.last_check}</i>`);

  let text = lines.join('\n');
  if (text.length > 4000) text = text.slice(0, 3990) + '\n…'; // Telegram limiti 4096
  return text;
}

function welcomeText() {
  return [
    '👋 <b>Assalomu alaykum!</b>',
    '',
    "Men yangi avtobus reyslarini kuzatib turaman va ular qo'yilishi bilan shu yerga xabar beraman 🔔",
    '',
    `🚏 Yo'nalish: <b>${routeTitle()}</b>`,
    `📆 Sanalar: <b>${rangeLabel()}</b>`,
    `⏱ Tekshiruv: <b>har ${Math.round(CHECK_INTERVAL / 60)} daqiqada</b>`,
    '🌐 Manba: avtoticket.uz',
    '',
    "🔕 /stop — xabarlarni o'chirish",
  ].join('\n');
}

// ------------------------------------------------------------------ tekshiruv
async function check(tg, state, dryRun = false) {
  const found = new Map();
  let failed = 0;
  let checked = 0;
  const days = datesToCheck();

  if (days.length) {
    const site = new Site();
    try {
      await site.open();
      // Bir nechta sanani bir vaqtda tekshiramiz (PARALLEL ta sahifa)
      const queue = [...days];
      const worker = async () => {
        for (let day = queue.shift(); day; day = queue.shift()) {
          checked++;
          try {
            for (const t of await site.trips(day)) found.set(String(t.id), compact(t));
          } catch (e) { // tarmoq / sayt xatosi: keyingi sanaga o'tamiz
            failed++;
            log.warn(`${day} sanani tekshirib bo'lmadi: ${String(e.message).split('\n')[0].slice(0, 200)}`);
          }
        }
      };
      const t0 = Date.now();
      await Promise.all(Array.from({ length: Math.min(PARALLEL, days.length) }, worker));
      log.info(`${days.length} sana ${((Date.now() - t0) / 1000).toFixed(1)} soniyada tekshirildi`);
    } catch (e) {
      log.error(`Brauzerni ishga tushirib bo'lmadi: ${e.message}`);
      return;
    } finally {
      await site.close().catch(() => {});
    }
  }

  if (checked && failed === checked) {
    log.error("Barcha sanalar xato berdi — natija saqlanmadi");
    return;
  }

  const fresh = [...found.entries()]
    .filter(([id]) => !(id in state.seen))
    .map(([, c]) => c)
    .sort((a, b) => a.departure_at.localeCompare(b.departure_at));
  log.info(`Tekshirildi: ${checked} sana, ${found.size} reys, ${fresh.length} yangi, ${failed} xato`);
  const subs = countSubscribers(state);
  log.info(`Obunachilar: ${subs.users} ta foydalanuvchi, ${subs.groups} ta guruh`);

  // Birinchi tekshiruvda hozir bor reyslar "yangi" emas: ular haqida alohida
  // xabar yubormaymiz, oxirida bitta umumiy ro'yxat yuboramiz.
  const firstRun = !state.last_check;
  for (const c of fresh) {
    const text = formatTrip(c);
    if (dryRun) console.log('-'.repeat(40) + '\n' + text);
    else if (!firstRun) await broadcast(tg, state, text);
    state.seen[String(c.id)] = c.trip_date;
  }

  // Xato bergan sanalardagi reyslarni /start ro'yxatidan yo'qotmaslik uchun
  if (failed) {
    for (const c of state.current || []) if (!found.has(String(c.id))) found.set(String(c.id), c);
  }
  state.current = [...found.values()];
  const now = tashkentNow().toISOString();
  state.last_check = `${now.slice(8, 10)}.${now.slice(5, 7)} ${now.slice(11, 16)}`;
  if (firstRun && !dryRun) {
    log.info("Birinchi tekshiruv: mavjud reyslar ro'yxati yuborildi");
    await broadcast(tg, state, formatStatus(state));
  }
  // O'tib ketgan reyslarni xotiradan tozalash
  const t0 = todayIso();
  for (const [id, d] of Object.entries(state.seen)) if (d < t0) delete state.seen[id];
}

async function broadcast(tg, state, text) {
  for (const chatId of [...state.chats]) {
    const result = await tg.send(chatId, text);
    if (result === 'gone') {
      removeChat(state, chatId);
    } else if (typeof result === 'number') { // guruh supergroup'ga aylangan
      removeChat(state, chatId);
      addChat(state, result);
    }
    await sleep(50);
  }
}

// ------------------------------------------------------------------ Telegram update'lar
/** Salomlashuv va reyslar ro'yxati. Bitta run ichida har chatga faqat bir marta. */
async function greet(tg, state, chatId, greeted) {
  if (greeted.has(chatId)) return;
  greeted.add(chatId);
  await tg.send(chatId, welcomeText());
  await tg.send(chatId, formatStatus(state));
}

async function handleUpdate(tg, state, upd, botUsername, greeted) {
  const mcm = upd.my_chat_member;
  if (mcm) { // bot guruhga qo'shildi / chiqarildi
    const chatId = mcm.chat.id;
    rememberTitle(state, mcm.chat);
    const status = mcm.new_chat_member.status;
    if (status === 'member' || status === 'administrator') {
      addChat(state, chatId);
      // Shaxsiy chatda bu signal bilan birga /start xabari ham keladi,
      // shuning uchun salomlashuvni faqat guruhlarga shu yerda yuboramiz.
      if (mcm.chat.type !== 'private') await greet(tg, state, chatId, greeted);
    } else if (status === 'left' || status === 'kicked') {
      removeChat(state, chatId);
    }
    return;
  }

  const msg = upd.message;
  if (!msg) return;
  const chatId = msg.chat.id;
  rememberTitle(state, msg.chat);

  if (msg.migrate_to_chat_id) { // oddiy guruh supergroup'ga aylandi
    if (state.chats.includes(chatId)) {
      removeChat(state, chatId);
      addChat(state, msg.migrate_to_chat_id);
      if (state.titles && state.titles[chatId]) state.titles[msg.migrate_to_chat_id] = state.titles[chatId];
    }
    return;
  }

  const text = (msg.text || '').trim();
  if (!text.startsWith('/')) return;
  const [cmdRaw, target] = text.split(/\s+/)[0].split('@');
  if (target && target.toLowerCase() !== botUsername.toLowerCase()) return; // boshqa botga
  const cmd = cmdRaw.toLowerCase();

  if (cmd === '/start') {
    addChat(state, chatId);
    await greet(tg, state, chatId, greeted);
  } else if (cmd === '/stop') {
    removeChat(state, chatId);
    greeted.delete(chatId);
    await tg.send(chatId, "🔕 <b>Xabarlar o'chirildi.</b>\n\nQayta yoqish uchun /start bosing.");
  } else if (cmd === '/stats') {
    const userId = (msg.from && msg.from.id) || chatId;
    if (!ADMIN_IDS.length) {
      await tg.send(chatId, `ℹ️ Admin hali sozlanmagan.\n\nSizning ID: <code>${userId}</code>\n` +
        "Uni GitHub'da <b>ADMIN_IDS</b> secret'iga yozing.");
    } else if (ADMIN_IDS.includes(userId)) {
      await tg.send(chatId, await formatStats(tg, state));
    } // boshqalarga javob bermaymiz
  } else if (cmd === '/help') {
    await tg.send(chatId, welcomeText());
  }
}

async function pollUpdates(tg, state, botUsername, wait) {
  const updates = await tg.call('getUpdates', {
    offset: state.offset, timeout: wait, allowed_updates: ['message', 'my_chat_member'],
  }, wait + 15);
  const greeted = new Set();
  for (const upd of updates) {
    state.offset = upd.update_id + 1;
    try {
      await handleUpdate(tg, state, upd, botUsername, greeted);
    } catch (e) {
      log.error(`Update'ni qayta ishlashda xato: ${e.stack || e}`);
    }
  }
  return updates.length > 0;
}

// ------------------------------------------------------------------ rejimlar
async function runForever(tg, state, botUsername) {
  let nextCheck = 0;
  for (;;) {
    try {
      if (Date.now() >= nextCheck) {
        await check(tg, state);
        saveState(state);
        nextCheck = Date.now() + CHECK_INTERVAL * 1000;
      }
      const wait = Math.max(1, Math.min(50, Math.floor((nextCheck - Date.now()) / 1000)));
      if (await pollUpdates(tg, state, botUsername, wait)) saveState(state);
    } catch (e) {
      log.error(`Kutilmagan xato, 10 soniyadan keyin davom etamiz: ${e.stack || e}`);
      await sleep(10000);
    }
  }
}

async function runOnce(tg, state, botUsername) {
  if (await pollUpdates(tg, state, botUsername, 0)) {
    saveState(state);
    // Telegram'ga "bu xabarlar o'qildi" deb darhol bildiramiz: holat fayli
    // saqlanmay qolsa ham, keyingi run ularni qayta bajarmaydi.
    await tg.call('getUpdates', { offset: state.offset, timeout: 0, limit: 1 })
      .catch((e) => log.warn(`Update'larni tasdiqlab bo'lmadi: ${e.message}`));
  }
  await check(tg, state);
  saveState(state);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--test')) {
    const state = { seen: {}, chats: [], current: [] };
    await check(null, state, true);
    console.log('-'.repeat(40));
    console.log(`Jami: ${state.current.length} reys (${DATE_FROM} – ${DATE_TO})`);
    return;
  }

  if (!BOT_TOKEN) {
    console.error("BOT_TOKEN topilmadi: .env fayliga yoki muhit o'zgaruvchisiga yozing.");
    process.exit(1);
  }

  const tg = new Telegram(BOT_TOKEN);
  const me = await tg.call('getMe');
  await tg.call('deleteWebhook'); // getUpdates ishlashi uchun
  log.info(`Bot: @${me.username} | ${FROM_ID} → ${TO_ID} | ${DATE_FROM} … ${DATE_TO} | har ${CHECK_INTERVAL}s`);

  const state = loadState();
  process.on('SIGINT', () => { saveState(state); process.exit(0); });
  process.on('SIGTERM', () => { saveState(state); process.exit(0); });

  if (args.includes('--once')) await runOnce(tg, state, me.username);
  else await runForever(tg, state, me.username);
}

if (require.main === module) {
  main().catch((e) => {
    log.error(e.stack || e);
    process.exit(1);
  });
}

module.exports = { formatTrip, formatStatus, welcomeText };
