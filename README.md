# Bus Notifier 🚌

avtoticket.uz'da **Toshkent → Denov** yo'nalishiga **10–31 dekabr** kunlari uchun yangi reys qo'yilsa, Telegram bot shu zahoti xabar beradi.
Bot har 10 daqiqada har bir sanani tekshiradi (o'tib ketgan kunlarni tashlab ketadi) va bir reys haqida faqat bir marta yozadi.

```
🚌 Yangi reys chiqdi!

📍 Toshkent → Denov
🗓 Sana: 30-dekabr, Chorshanba
🕔 Jo'nash vaqti: 17:00
💰 Bilet narxi: 230 000 so'm
💺 Bo'sh o'rinlar: 39
🚍 YUTONG 51 · Toshkent - Denov - Uzun

👉 Chipta olish
```

## Buyruqlar

| Buyruq | Nima qiladi |
|---|---|
| `/start` | Xabarlarga obuna bo'lish va hozirgi reyslarni ko'rish |
| `/holat` | Hozir mavjud reyslar ro'yxati |
| `/stop` | Xabarlarni o'chirish |

Botni guruhga qo'shsangiz, u o'zi obuna bo'lib, guruhga yozadi. Guruhdan chiqarilsa, obuna o'chadi.

## Kompyuterda sinash (Node.js 18+)

```bash
npm install
npx playwright install --with-deps chromium   # ko'rinmas Chrome (sudo paroli so'ralishi mumkin)
node bot.js --test                            # Telegram'siz: saytdan nima kelayotganini ko'rsatadi
```

Telegram bilan ishga tushirish:

```bash
cp .env.example .env      # ichiga BOT_TOKEN yozing
node bot.js
```

## GitHub Actions (bepul, server kerak emas)

1. Repoga quyidagilarni yuklang: `bot.js`, `package.json`, `package-lock.json`, `.github/workflows/notifier.yml`.
2. **Settings → Secrets and variables → Actions** bo'limida `BOT_TOKEN` secret'ini qo'shing.
3. **Actions → bus-notifier → Run workflow** ni bosing. Log'da `Tekshirildi: … reys, … 0 xato` chiqsa, ishlayapti.

Cheklovlar:
- GitHub cron ba'zan bir necha daqiqa kechikadi.
- `/start` javobi keyingi tekshiruvda keladi, ya'ni 10 daqiqagacha kutish mumkin.

## Docker (VPS yoki doim yoqiq kompyuter)

```bash
docker build -t bus-notifier .
docker run -d --restart=always --env-file .env -v bus-data:/data --name bus-notifier bus-notifier
```

## Sozlamalar (`.env` yoki workflow ichida)

- `FROM_ID`, `TO_ID`: saytdagi URL'dagi raqamlar (`avtoticket.uz/trips/1726/1722210/...`)
- `DATE_FROM`, `DATE_TO`: sanalar oralig'i
- `CHECK_INTERVAL`: soniyada (600 = 10 daqiqa)

## Qanday ishlaydi

Sayt reyslarni `wapi.avtoticket.uz/api/api-trips` API'sidan oladi, lekin bu API faqat saytning o'z sahifasidan
kelgan so'rovlarga javob beradi. Shuning uchun bot har bir sana sahifasini ko'rinmas Chrome'da (Playwright)
oddiy foydalanuvchi kabi ochadi va sahifa o'zi yuklagan reyslar ro'yxatini o'qiydi.
Yangi reys `id`'si chiqsa, barcha obunachilarga xabar ketadi. Obunachilar va ko'rilgan reyslar `state.json`da saqlanadi.

> Sayt sahifasi yoki API'si o'zgarsa, bot to'xtab qolishi mumkin. Avval `node bot.js --test` bilan tekshiring.
