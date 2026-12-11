# Deploying the MVP: Vercel (front) + Render (backend) + Neon (database)

The backend runs as **one free Render web service**: the HTTP API and the run loop share a process (`RUN_MODE=standalone`), connected by an in-memory queue and event bus. There is no Redis and no separate worker. Postgres lives in Neon.

```
Browser -> Vercel (Next.js + /api/chat proxy) -> Render (API + worker) -> Neon (Postgres)
                                                        \-> Gemini
```

## What you give up (read this once)

| Limit                        | Effect                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| One instance only            | Do not scale to 2 instances: the queue and event stream are in that process's memory.        |
| Restart or redeploy          | An answer being generated at that moment is lost (the user retries). Conversations are kept. |
| Free plan sleeps (~15 min)   | The first message after idle takes about 30 to 60 s while Render wakes the service.          |
| One shared API key, 1 tenant | MVP only. Do not store real personal data. Per-tenant auth arrives in F2.                    |

Moving to the two-process setup later needs no code change: set `RUN_MODE=api`, add Redis and run `pnpm worker` separately.

## 1. Neon (database)

1. Create a project and copy the **direct** connection string (not the "pooled" one). It ends with `?sslmode=require`.
2. Use it for both `DATABASE_URL` and `DATABASE_MIGRATION_URL`.

## 2. Render (backend)

Create the service from the repo: **New > Blueprint** (reads `render.yaml`), or **New > Web Service** with these values:

| Field         | Value                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------ |
| Runtime       | Node                                                                                       |
| Plan          | Free                                                                                       |
| Build command | `npm install -g pnpm@12.28.0 && pnpm install --frozen-lockfile`                            |
| Start command | `cd apps/api && node_modules/.bin/tsx src/migrate.ts && node_modules/.bin/tsx src/main.ts` |
| Health check  | `/api/v1/health`                                                                           |

Do **not** pick "Background Worker", "Private Service", "Postgres" or "Key Value".

Environment variables:

| Variable                 | Value                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_VERSION`           | `22.16.0`                                                                                                                                                     |
| `NODE_ENV`               | `production`                                                                                                                                                  |
| `RUN_MODE`               | `standalone`                                                                                                                                                  |
| `LLM_PROVIDER`           | `gemini`                                                                                                                                                      |
| `GEMINI_API_KEY`         | your Gemini key                                                                                                                                               |
| `GEMINI_MODEL`           | `gemini-2.5-flash`                                                                                                                                            |
| `DATABASE_URL`           | Neon direct URL                                                                                                                                               |
| `DATABASE_MIGRATION_URL` | the same Neon URL                                                                                                                                             |
| `API_KEY`                | a new secret for production, at least 24 characters (`openssl rand -hex 24`)                                                                                  |
| `SECRETS_KEK`            | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts the companies' provider keys. **Keep a backup**: without it the saved keys cannot be recovered. |
| `EGRESS_ALLOW_LOCAL`     | **Leave it unset.** It is for local development only, and the service refuses to start with it in production.                                                 |
| `CORS_ORIGINS`           | your Vercel origin, for example `https://your-app.vercel.app` (no trailing slash)                                                                             |

`PORT` is set by Render. The start command applies pending migrations on every start.

Check it: `curl https://<your-service>.onrender.com/api/v1/health` returns `{"data":{"status":"ok"},...}`.

## 3. Vercel (front)

Project environment variables, then **redeploy** (variables are read at build and start):

| Variable                   | Value                                                            |
| -------------------------- | ---------------------------------------------------------------- |
| `BACKEND_URL`              | `https://<your-service>.onrender.com` (no trailing slash)        |
| `BACKEND_API_KEY`          | the same `API_KEY` as Render. Server-side: never `NEXT_PUBLIC_`. |
| `NEXT_PUBLIC_CHAT_VIA_BFF` | `1`                                                              |
| Voice keys                 | the ones from your `.env.local` (optional)                       |

Function duration: `/api/chat` can wait up to 120 s for an answer. Check your plan's maximum function duration; the first message after Render sleeps can take about 60 s.

## 4. Smoke test

1. Open the Vercel URL, sign in, send a message. A reply that is not the built-in mock means the chain works.
2. If the first message fails right after idle, send it again: the service was waking up.
3. Backend logs are in the Render dashboard. They never contain message text or keys.

## Troubleshooting

| Symptom                                               | Likely cause                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------- |
| "No pude conectar con el asistente"                   | `BACKEND_URL` wrong or the service is waking up                           |
| 401 from the backend                                  | `BACKEND_API_KEY` in Vercel differs from `API_KEY` in Render              |
| Mock replies in production                            | `NEXT_PUBLIC_CHAT_VIA_BFF` not `1`, or no redeploy after setting it       |
| Run ends `failed` with `LLM_KEY_INVALID`              | wrong or expired `GEMINI_API_KEY`                                         |
| Service crashes on start with "Invalid configuration" | the log lists each missing or invalid variable (values are never printed) |
