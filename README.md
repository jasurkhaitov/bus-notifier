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

## Commands

| Command | What it does |
|---|---|
| `/start` | Subscribe to notifications and get the current list of trips (grouped by date, with a link to each date's page) |
| `/stop` | Unsubscribe |
| `/stats` | Number of subscribed users and groups, with group names. Admins only (`ADMIN_IDS`); the bot ignores it from anyone else |

If you add the bot to a group, it subscribes the group automatically and posts there. Removing it from the group unsubscribes the group.

## GitHub Actions (free, no server needed)

1. Upload these files to the repo: `bot.js`, `package.json`, `package-lock.json`, `.github/workflows/notifier.yml`.
2. Under **Settings → Secrets and variables → Actions**, add these secrets:
   - `BOT_TOKEN`: the token from @BotFather
   - `ADMIN_IDS`: Telegram IDs allowed to use `/stats`, separated by commas. To find yours, message @userinfobot, or send `/stats` to the bot before this secret is set and it will reply with your ID.
3. Go to **Actions → bus-notifier → Run workflow**. If the log shows `Tekshirildi: … reys, … 0 xato` ("checked: … trips, … 0 errors"), it's working.

### Reliable 10-minute schedule (cron-job.org)

GitHub's own `schedule` trigger often runs late or skips runs, so a free cron-job.org job starts the workflow instead:

1. Create a GitHub **fine-grained token**:
   - Repository access: only this repo
   - Permission: **Actions: Read and write**
2. Create a cron job on cron-job.org with these settings:

   **URL**
   ```
   https://api.github.com/repos/<user>/bus-notifier/actions/workflows/notifier.yml/dispatches
   ```

   **Schedule:** every 10 minutes

   **Method:** `POST`

   **Headers**

   | Key | Value |
   |---|---|
   | `Accept` | `application/vnd.github+json` |
   | `Authorization` | `Bearer <token>` |
   | `X-GitHub-Api-Version` | `2022-11-28` |
   | `Content-Type` | `application/json` |

   **Body**
   ```
   {"ref":"main"}
   ```
3. Run **Test run**. A `204 No Content` response means it works.
