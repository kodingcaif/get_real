# Happening

Discover events around you in a scrolling feed, post your own, and mark Interested or Going.

## Run it

Needs Node.js 22.13 or newer.

```bash
npm install
cp .env.example .env     # optional for local use
npm run seed             # optional demo events; prints a demo login
npm start                # http://localhost:3000
```

Demo events are placed around Bengaluru. For another city: `npm run seed -- <lat> <lng>`.

Without `SMTP_URL`, sign-up verification codes print in the terminal.
Without `ANTHROPIC_API_KEY`, events are tagged by keyword rules instead of AI.

## What's in it

- Feed with infinite scroll, search, categories, and "Near me" with a distance filter
- Sign up, log in, email verification by 6-digit code
- Posting with cover image; category picked by AI, or by the poster
- Interested / Going with public counts; names visible to verified members only
- Delete your own event; 3 reports hide an event from others

## Layout

| Path | Contents |
|---|---|
| `server/` | Express API, SQLite database, auth, AI classifier, mail |
| `public/` | Web app (plain HTML, CSS, JS; no build step) |
| `test/` | API tests (`npm test`) |

## Before going public

- Set `NODE_ENV=production`, `JWT_SECRET` and `SMTP_URL`, and serve over HTTPS (login cookies and location require it).
- Back up `data/` and `uploads/`, or move to Postgres and object storage.
- Behind a reverse proxy, set Express `trust proxy`, or all visitors share one rate limit.

## Not built yet

Editing events, password reset, typed address search (location comes from the poster's device),
host verification, an admin moderation screen, notifications, and native mobile apps.
