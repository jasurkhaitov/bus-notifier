#!/usr/bin/env python3
"""
Bus Notifier — avtoticket.uz saytida yangi avtobus reyslari paydo bo'lganda
Telegram orqali xabar beradi.

Ishga tushirish:
    python bot.py            # doimiy rejim (server / kompyuter)
    python bot.py --once     # bitta tekshiruv (GitHub Actions cron uchun)
    python bot.py --test     # Telegram'siz: API'dan nima kelayotganini ko'rsatadi

Faqat Python 3.9+ standart kutubxonasi ishlatiladi, qo'shimcha paket shart emas.
"""
import argparse
import html
import json
import logging
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone


# ---------------------------------------------------------------- sozlamalar
def _load_dotenv(path=".env"):
    """`.env` faylidagi KEY=VALUE qatorlarini o'qiydi (agar bo'lsa)."""
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()

TZ = timezone(timedelta(hours=5), "Asia/Tashkent")  # UTC+5, yozgi vaqt yo'q
API_URL = "https://wapi.avtoticket.uz/api/api-trips"
SITE_URL = "https://avtoticket.uz/trips/{frm}/{to}/{day}"

BOT_TOKEN = os.getenv("BOT_TOKEN", "")
FROM_ID = int(os.getenv("FROM_ID", "1726"))        # Toshkent shahri
TO_ID = int(os.getenv("TO_ID", "1722210"))         # Surxondaryo viloyati, Denov
DATE_FROM = date.fromisoformat(os.getenv("DATE_FROM", "2026-12-10"))
DATE_TO = date.fromisoformat(os.getenv("DATE_TO", "2026-12-31"))
CHECK_INTERVAL = int(os.getenv("CHECK_INTERVAL", "600"))  # soniya (10 daqiqa)
STATE_FILE = os.getenv("STATE_FILE", "state.json")

WEEKDAYS = ["Dushanba", "Seshanba", "Chorshanba", "Payshanba", "Juma", "Shanba", "Yakshanba"]
MONTHS = ["", "yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul",
          "avgust", "sentabr", "oktabr", "noyabr", "dekabr"]

log = logging.getLogger("bus-notifier")


# ---------------------------------------------------------------- HTTP
def http_json(url, payload=None, http_timeout=30):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method="POST" if data is not None else "GET",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (bus-notifier)",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=http_timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        try:
            return json.loads(body)  # Telegram xatolarni ham JSON'da qaytaradi
        except ValueError:
            raise RuntimeError(f"HTTP {e.code}: {body[:200]}") from None


# ---------------------------------------------------------------- Telegram
class TelegramError(Exception):
    def __init__(self, code, description, parameters):
        super().__init__(f"{code}: {description}")
        self.code = code
        self.description = description
        self.parameters = parameters or {}


class Telegram:
    def __init__(self, token):
        self.base = f"https://api.telegram.org/bot{token}/"

    def call(self, method, http_timeout=30, **params):
        res = http_json(self.base + method, params, http_timeout=http_timeout)
        if not res.get("ok"):
            raise TelegramError(res.get("error_code"), res.get("description", ""),
                                res.get("parameters"))
        return res["result"]

    def send(self, chat_id, text):
        """Xabar yuboradi. Natija: 'ok', 'gone' (chat yo'q/bot chiqarilgan) yoki yangi chat_id."""
        for _ in range(3):
            try:
                self.call("sendMessage", chat_id=chat_id, text=text,
                          parse_mode="HTML", disable_web_page_preview=True)
                return "ok"
            except TelegramError as e:
                if e.code == 429:
                    time.sleep(int(e.parameters.get("retry_after", 5)) + 1)
                    continue
                if "migrate_to_chat_id" in e.parameters:
                    new_id = e.parameters["migrate_to_chat_id"]
                    self.send(new_id, text)
                    return new_id
                if e.code == 403 or "chat not found" in e.description.lower():
                    return "gone"
                log.warning("sendMessage %s: %s", chat_id, e)
                return "error"
        return "error"


# ---------------------------------------------------------------- holat (state)
def load_state():
    state = {"offset": 0, "chats": [], "seen": {}, "last_check": None, "current": []}
    if os.path.exists(STATE_FILE):
        try:
            with open(STATE_FILE, encoding="utf-8") as f:
                state.update(json.load(f))
        except (OSError, ValueError) as e:
            log.error("State faylini o'qib bo'lmadi (%s), yangidan boshlanadi", e)
    return state


def save_state(state):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=1)
    os.replace(tmp, STATE_FILE)


def add_chat(state, chat_id):
    if chat_id not in state["chats"]:
        state["chats"].append(chat_id)
        log.info("Obunachi qo'shildi: %s", chat_id)


def remove_chat(state, chat_id):
    if chat_id in state["chats"]:
        state["chats"].remove(chat_id)
        log.info("Obunachi o'chirildi: %s", chat_id)


# ---------------------------------------------------------------- avtoticket API
def today():
    return datetime.now(TZ).date()


def dates_to_check():
    d = max(DATE_FROM, today())
    while d <= DATE_TO:
        yield d
        d += timedelta(days=1)


def fetch_trips(day):
    """Bitta sana uchun reyslar ro'yxati (sayt API'si)."""
    res = http_json(API_URL, {"date": day.isoformat(), "from": FROM_ID, "to": TO_ID, "days": 1})
    if not res.get("success"):
        raise RuntimeError(f"API xatosi: {res.get('errors') or res}")
    for d in res.get("data") or []:
        if d.get("name") == day.isoformat():
            return d.get("trips") or []
    return []


# ---------------------------------------------------------------- matnlar
def range_label():
    if DATE_FROM.month == DATE_TO.month:
        return f"{DATE_FROM.day}–{DATE_TO.day} {MONTHS[DATE_TO.month]}"
    return f"{DATE_FROM.day} {MONTHS[DATE_FROM.month]} – {DATE_TO.day} {MONTHS[DATE_TO.month]}"


def money(n):
    return f"{int(n):,}".replace(",", " ")


def compact(t):
    """Trip'dan faqat kerakli maydonlar."""
    seats, sold = t.get("seats") or 0, t.get("sold_seats") or 0
    return {
        "id": t["id"],
        "departure_at": t.get("departure_at", ""),
        "trip_date": t.get("trip_date") or t.get("departure_at", "")[:10],
        "price": t.get("price") or 0,
        "free": max(0, seats - sold),
        "from": t.get("from_name_uz") or "Toshkent",
        "to": t.get("to_name_uz") or "Denov",
        "bus": t.get("bus_model_name") or "",
        "route": t.get("route_name_uz") or "",
    }


def format_trip(c):
    dep = datetime.strptime(c["departure_at"], "%Y-%m-%d %H:%M:%S")
    e = html.escape
    link = SITE_URL.format(frm=FROM_ID, to=TO_ID, day=c["trip_date"])
    lines = [
        "🚌 <b>Yangi reys chiqdi!</b>",
        "",
        f"📍 <b>{e(c['from'])} → {e(c['to'])}</b>",
        f"🗓 Sana: <b>{dep.day}-{MONTHS[dep.month]}</b>, {WEEKDAYS[dep.weekday()]}",
        f"🕔 Jo'nash vaqti: <b>{dep:%H:%M}</b>",
        f"💰 Bilet narxi: <b>{money(c['price'])} so'm</b>",
        f"💺 Bo'sh o'rinlar: {c['free']}",
    ]
    if c["bus"] or c["route"]:
        lines.append(f"🚍 {e(c['bus'])}{' · ' if c['bus'] and c['route'] else ''}{e(c['route'])}")
    lines += ["", f'<a href="{link}">👉 Chipta olish</a>']
    return "\n".join(lines)


def format_status(state):
    head = f"📋 <b>Toshkent → Denov, {range_label()}</b>\n"
    if not state.get("last_check"):
        return head + "\nBirinchi tekshiruv hali o'tmadi, biroz kuting."
    trips = sorted(state.get("current") or [], key=lambda c: c["departure_at"])
    if not trips:
        body = "\nHozircha bu sanalarga reys qo'yilmagan."
    else:
        rows = []
        for c in trips:
            dep = datetime.strptime(c["departure_at"], "%Y-%m-%d %H:%M:%S")
            rows.append(f"• {dep.day}-{MONTHS[dep.month][:3]} ({WEEKDAYS[dep.weekday()][:3]}) "
                        f"<b>{dep:%H:%M}</b> — {money(c['price'])} so'm, {c['free']} o'rin")
        body = "\n" + "\n".join(rows)
    return head + body + f"\n\n<i>Oxirgi tekshiruv: {state['last_check']}</i>"


def welcome_text():
    return (
        "Assalomu alaykum! 👋\n\n"
        f"Men <b>Toshkent → Denov</b> yo'nalishida <b>{range_label()}</b> kunlariga "
        f"har {CHECK_INTERVAL // 60} daqiqada avtoticket.uz'ni tekshiraman va yangi reys "
        "qo'yilishi bilan shu yerga xabar beraman.\n\n"
        "/holat — hozir mavjud reyslar\n"
        "/stop — xabarlarni o'chirish"
    )


# ---------------------------------------------------------------- tekshiruv
def check(tg, state, dry_run=False):
    found, failed, checked = {}, 0, 0
    for day in dates_to_check():
        checked += 1
        try:
            for t in fetch_trips(day):
                found[str(t["id"])] = compact(t)
        except Exception as e:  # tarmoq / API xatosi — keyingi sanaga o'tamiz
            failed += 1
            log.warning("%s sanani tekshirib bo'lmadi: %s", day, e)
        time.sleep(1)  # saytga ortiqcha yuk bermaslik uchun

    if checked and failed == checked:
        log.error("Barcha sanalar xato berdi — natija saqlanmadi")
        return

    new = sorted((c for k, c in found.items() if k not in state["seen"]),
                 key=lambda c: c["departure_at"])
    log.info("Tekshirildi: %d sana, %d reys, %d yangi, %d xato", checked, len(found), len(new), failed)

    for c in new:
        text = format_trip(c)
        if dry_run:
            print("-" * 40 + "\n" + text)
        else:
            broadcast(tg, state, text)
        state["seen"][str(c["id"])] = c["trip_date"]

    # Xato bergan sanalardagi reyslarni /holat ro'yxatidan yo'qotmaslik uchun
    if failed:
        for c in state.get("current") or []:
            found.setdefault(str(c["id"]), c)
    state["current"] = list(found.values())
    state["last_check"] = datetime.now(TZ).strftime("%d.%m %H:%M")
    # O'tib ketgan reyslarni xotiradan tozalash
    t0 = today().isoformat()
    state["seen"] = {k: v for k, v in state["seen"].items() if v >= t0}


def broadcast(tg, state, text):
    for chat_id in list(state["chats"]):
        result = tg.send(chat_id, text)
        if result == "gone":
            remove_chat(state, chat_id)
        elif isinstance(result, int):  # guruh supergroup'ga aylangan
            remove_chat(state, chat_id)
            add_chat(state, result)
        time.sleep(0.05)


# ---------------------------------------------------------------- Telegram update'lar
def handle_update(tg, state, upd, bot_username):
    mcm = upd.get("my_chat_member")
    if mcm:  # bot guruhga qo'shildi / chiqarildi
        chat_id = mcm["chat"]["id"]
        status = mcm["new_chat_member"]["status"]
        if status in ("member", "administrator"):
            if chat_id not in state["chats"]:
                add_chat(state, chat_id)
                tg.send(chat_id, welcome_text())
                tg.send(chat_id, format_status(state))
        elif status in ("left", "kicked"):
            remove_chat(state, chat_id)
        return

    msg = upd.get("message")
    if not msg:
        return
    chat_id = msg["chat"]["id"]

    if "migrate_to_chat_id" in msg:  # oddiy guruh supergroup'ga aylandi
        if chat_id in state["chats"]:
            remove_chat(state, chat_id)
            add_chat(state, msg["migrate_to_chat_id"])
        return

    text = (msg.get("text") or "").strip()
    if not text.startswith("/"):
        return
    cmd, _, target = text.split()[0].partition("@")
    if target and target.lower() != bot_username.lower():
        return  # boshqa botga yozilgan buyruq
    cmd = cmd.lower()

    if cmd == "/start":
        add_chat(state, chat_id)
        tg.send(chat_id, welcome_text())
        tg.send(chat_id, format_status(state))
    elif cmd in ("/holat", "/status"):
        tg.send(chat_id, format_status(state))
    elif cmd == "/stop":
        remove_chat(state, chat_id)
        tg.send(chat_id, "🔕 Xabarlar o'chirildi. Qayta yoqish uchun /start bosing.")
    elif cmd == "/help":
        tg.send(chat_id, welcome_text())


def poll_updates(tg, state, bot_username, wait):
    updates = tg.call("getUpdates", http_timeout=wait + 15, offset=state["offset"],
                      timeout=wait, allowed_updates=["message", "my_chat_member"])
    for upd in updates:
        state["offset"] = upd["update_id"] + 1
        try:
            handle_update(tg, state, upd, bot_username)
        except Exception:
            log.exception("Update'ni qayta ishlashda xato")
    return bool(updates)


# ---------------------------------------------------------------- rejimlar
def run_forever(tg, state, bot_username):
    next_check = 0.0
    while True:
        try:
            if time.time() >= next_check:
                check(tg, state)
                save_state(state)
                next_check = time.time() + CHECK_INTERVAL
            wait = int(max(1, min(50, next_check - time.time())))
            if poll_updates(tg, state, bot_username, wait):
                save_state(state)
        except KeyboardInterrupt:
            save_state(state)
            raise
        except Exception:
            log.exception("Kutilmagan xato, 10 soniyadan keyin davom etamiz")
            time.sleep(10)


def run_once(tg, state, bot_username):
    poll_updates(tg, state, bot_username, wait=0)
    check(tg, state)
    save_state(state)


def main():
    p = argparse.ArgumentParser(description="avtoticket.uz yangi reyslar Telegram boti")
    p.add_argument("--once", action="store_true", help="bitta tekshiruv va chiqish (cron uchun)")
    p.add_argument("--test", action="store_true", help="Telegram'siz sinov: topilgan reyslarni chiqaradi")
    args = p.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    if args.test:
        state = {"seen": {}, "chats": [], "current": []}
        check(None, state, dry_run=True)
        print("-" * 40)
        print(f"Jami: {len(state['current'])} reys ({DATE_FROM} – {DATE_TO})")
        return

    if not BOT_TOKEN:
        sys.exit("BOT_TOKEN topilmadi: .env fayliga yoki muhit o'zgaruvchisiga yozing.")

    tg = Telegram(BOT_TOKEN)
    me = tg.call("getMe")
    tg.call("deleteWebhook")  # getUpdates ishlashi uchun
    log.info("Bot: @%s | %s → %s | %s … %s | har %ds",
             me["username"], FROM_ID, TO_ID, DATE_FROM, DATE_TO, CHECK_INTERVAL)

    state = load_state()
    if args.once:
        run_once(tg, state, me["username"])
    else:
        run_forever(tg, state, me["username"])


if __name__ == "__main__":
    main()
