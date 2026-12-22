# Bus Notifier 🚌

A Telegram bot that watches avtoticket.uz and sends a message as soon as a new **Tashkent → Denov** bus trip is posted for **December 20–31**.
Every 10 minutes the bot checks each date in the range. It skips dates that have already passed and reports each trip only once.

Bot messages are in Uzbek. Example notification:

```
🆕 Yangi reys qo'yildi!

🚏 Toshkent ➜ Denov

📅 Sana: 30-dekabr, Chorshanba
🕔 Jo'nash: 17:00
💵 Narx: 230 000 so'm
💺 Joylar: 🟢 39 ta bo'sh joy
🚌 Avtobus: YUTONG 51
🛣 Reys: Toshkent - Denov - Uzun

🎫 Chipta olish →
```

The message gives the route, date, departure time, ticket price, free seats and bus, and ends with a link to the booking page.
Seat icons: 🟢 more than 10 seats free, 🟡 10 or fewer left, 🔴 sold out.
