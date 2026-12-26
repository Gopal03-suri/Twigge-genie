# Twiggy Genie

Food ordering app: commerce API + Streamable HTTP MCP server + web agent.

## Stack
- Next.js App Router (TypeScript strict)
- PostgreSQL (Neon or local) + Drizzle ORM
- Zod 4
- `mcp-handler` 2.x + `@modelcontextprotocol/server` 2.x
- Vitest

## Environment Variables
Copy `.env.example` to `.env` and fill in your values:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string (Neon or local Postgres) |
| `EVAL_TOKEN_RATE_LIMIT_MAX` | No | `120` | Max `POST /api/eval/token` requests per IP per window |
| `EVAL_TOKEN_RATE_LIMIT_WINDOW_MS` | No | `60000` | Sliding window duration in ms for eval token rate limit |

## Local Setup

```bash
npm install
cp .env.example .env   # then set DATABASE_URL
npm run db:migrate
npm run db:seed        # safe to run twice (120 restaurants, 3,000 dishes)
npm run dev
```

On Windows PowerShell, use `npm.cmd` if script execution policy blocks `npm.ps1`.

### Checks & Tests
```bash
npm run typecheck
npm test
npm run build
```

## How to Get a Bearer Token

### Option A: Eval Token Endpoint (fastest)
Creates a fresh user + profile with default city coordinates and returns a 24-hour bearer token:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":300}'
```

Windows PowerShell:
```powershell
curl.exe -X POST http://localhost:3000/api/eval/token `
  -H "Content-Type: application/json" `
  -d '{\"diet\":\"veg\",\"allergens\":[\"peanut\"],\"city\":\"Bengaluru\",\"budget\":300}'
```

Response:
```json
{ "token": "tg_..." }
```

### Option B: Web UI (`/signup` → `/profile`)
1. Open `http://localhost:3000/signup` and create an account.
2. Go to `/profile`, set your address/city/diet/allergens/budget, and click **Create token** under **API tokens**.
3. Copy the token immediately (only its SHA-256 hash is stored in Postgres).

## Connect MCP Inspector

The MCP server is mounted at exactly `/mcp` using Streamable HTTP (`mcp-handler` 2.x + `@modelcontextprotocol/server` 2.x) with mandatory bearer token auth (`401` when missing, invalid, or expired).

1. Launch MCP Inspector:
   ```bash
   npx @modelcontextprotocol/inspector
   ```
2. In the Inspector UI:
   - **Transport Type**: `Streamable HTTP`
   - **URL**: `http://localhost:3000/mcp` (or `https://<your-app>.vercel.app/mcp` when deployed)
   - **Authentication / Custom Headers**: add header
     - Name: `Authorization`
     - Value: `Bearer <your-token>`
3. Click **Connect**.
4. Open **Tools** → **List Tools** — verify all 8 tools are listed:
   `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
5. Run **`view_cart`** or **`search_restaurants`** to verify auth and profile filtering (matching the token's user profile).
6. To verify auth enforcement, remove/modify the header and reconnect — `/mcp` returns HTTP `401`.

## Deploy on Vercel with Neon

1. **Create a Neon Postgres database**
   - Sign in at https://console.neon.tech and create a new project (e.g. `twiggy-genie`).
   - Copy the **pooled** connection string (`postgresql://...?sslmode=require`) for Vercel runtime and the **direct** (non-pooled) connection string for running migrations if desired.
2. **Apply migrations and seed Neon from your machine**
   - Temporarily set `DATABASE_URL` in your terminal (do not commit it):
     ```powershell
     $env:DATABASE_URL="postgresql://<user>:<pass>@<neon-host>/<db>?sslmode=require"
     npm.cmd run db:migrate
     npm.cmd run db:seed
     ```
   - Confirm output shows `seededRestaurants: 120` and `seededDishes: 3000`.
3. **Push repository to GitHub** (verify `.env` is ignored and not committed).
4. **Import project into Vercel**
   - Go to https://vercel.com/new and import your repository.
   - Set **Root Directory** to the folder containing `package.json` (if this repo sits in a subfolder).
   - Add Environment Variables:
     - `DATABASE_URL` = your Neon connection string (`?sslmode=require`)
     - (Optional) `EVAL_TOKEN_RATE_LIMIT_MAX=120`, `EVAL_TOKEN_RATE_LIMIT_WINDOW_MS=60000`
   - Ensure Node.js version is **20.x** or **22.x** in **Settings → General**.
   - Click **Deploy**.
5. **Verify the live deployment**
   - Health check: `GET https://<your-app>.vercel.app/api/health` → `{"status":"ok"}`.
   - Auth check (must return `401`): `POST https://<your-app>.vercel.app/mcp` with no `Authorization` header.
   - Get a live token:
     ```bash
     curl -X POST https://<your-app>.vercel.app/api/eval/token \
       -H "Content-Type: application/json" \
       -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":300}'
     ```
   - Connect MCP Inspector to `https://<your-app>.vercel.app/mcp` with `Authorization: Bearer <token>` and call `view_cart` or `search_restaurants`.
