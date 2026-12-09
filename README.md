# Bus Notifier 🚌

avtoticket.uz'da **Toshkent → Denov** yo'nalishiga **10–31 dekabr** kunlari uchun yangi reys qo'yilsa, Telegram bot shu zahoti xabar beradi.
Bot har 10 daqiqada har bir sanani tekshiradi. Bir reys haqida faqat bir marta yozadi.

Xabar namunasi:

```
🚌 Yangi reys chiqdi!

📍 Toshkent → Denov
🗓 Sana: 30-dekabr, Chorshanba
🕔 Jo'nash vaqti: 17:00
💰 Bilet narxi: 230 000 so'm
💺 Bo'sh o'rinlar: 39
🚍 YUTONG 51 · Toshkent - Denov - Uzun

👉 Chipta olish   (saytdagi sana sahifasiga havola)
```

## Bot buyruqlari

| Buyruq | Nima qiladi |
|---|---|
| `/start` | Xabarlarga obuna bo'lish va hozirgi reyslarni ko'rish |
| `/holat` | Hozir mavjud reyslar ro'yxati |
| `/stop` | Xabarlarni o'chirish |

**Guruhda ishlatish:** botni guruhga qo'shing. U o'zi obuna bo'ladi va guruhga yozadi, `/start` bosish shart emas.
Botni guruhdan chiqarsangiz, obuna ham o'chadi.

## 1. Bot yaratish

1. Telegram'da **@BotFather**ga `/newbot` yozing, nom bering va **token**ni oling.
2. Kompyuteringizda sinab ko'ring (Python 3.9+ kerak, boshqa paket shart emas):

```bash
python bot.py --test      # Telegram'siz: API'dan hozir nima kelayotganini ko'rsatadi
```

## 2. Ishga tushirish: variantlardan birini tanlang

### A) GitHub Actions: bepul, server kerak emas

1. GitHub'da yangi repo oching va shu papkadagi fayllarni yuklang.
2. **Settings → Secrets and variables → Actions → New repository secret**: nomi `BOT_TOKEN`, qiymati sizning tokeningiz.
3. **Actions** bo'limida workflow'ni yoqing, keyin **bus-notifier → Run workflow** tugmasini bosib qo'lda sinang.
   Log'da `Tekshirildi: … reys` qatori chiqsa, hammasi ishlayapti.

Bilish kerak bo'lgan cheklovlar:
- GitHub cron aniq 10 daqiqada emas, ba'zan 5–15 daqiqa kechikib ishga tushadi.
- Bot doimiy yoniq emas, shuning uchun `/start` yoki `/holat` javobi keyingi tekshiruvda, ya'ni 10 daqiqagacha kechikib keladi.
- Repo **public** bo'lsa Actions daqiqalari bepul. Token Secrets'da, obunachilar ro'yxati cache'da saqlanadi, kodda maxfiy narsa yo'q.
- GitHub serverlari chet elda. Agar sayt chet el IP'larini bloklasa, log'da API xatosi chiqadi. U holda B variantga o'ting.

### B) Doimiy server: VPS yoki doim yoqiq kompyuter

`/start`ga darhol javob beradi va tekshiruv aniq har 10 daqiqada o'tadi.

```bash
cp .env.example .env        # BOT_TOKEN'ni yozing
python bot.py
```

Docker bilan:

```bash
docker build -t bus-notifier .
docker run -d --restart=always --env-file .env -v bus-data:/data --name bus-notifier bus-notifier
```

## Boshqa yo'nalish yoki sanalar

`.env` faylida (GitHub'da esa `notifier.yml` ichida) o'zgartiring:

- `FROM_ID`, `TO_ID`: saytda yo'nalishni tanlang. URL `avtoticket.uz/trips/1726/1722210/...` ko'rinishida bo'ladi, shu ikki raqamni oling.
- `DATE_FROM`, `DATE_TO`: sanalar oralig'i.
- `CHECK_INTERVAL`: soniyada (600 = 10 daqiqa).

## Qanday ishlaydi

Sayt reyslarni `POST https://wapi.avtoticket.uz/api/api-trips` API'sidan oladi
(`{"date": "2026-12-25", "from": 1726, "to": 1722210, "days": 1}`). Bot har bir sana uchun shu so'rovni yuboradi.
Avval ko'rilmagan reys `id`'si chiqsa, barcha obunachilarga xabar ketadi.
Holat (`state.json`) ichida obunachilar va ko'rilgan reyslar saqlanadi. O'tib ketgan reyslar avtomatik tozalanadi.

> Bu API rasmiy emas va sayt uni ogohlantirishsiz o'zgartirishi mumkin. Bot to'xtab qolsa, avval `python bot.py --test` bilan tekshiring.
