# ELEVATE backup rate limiter (Docker + Cloudflare Tunnel)

ELEVATE limits login, uploads, downloads and similar actions with Upstash Redis (free plan: 500,000 commands a month).
When Upstash is over its quota, ELEVATE switches by itself:

1. **Upstash** (normal)
2. **This stack** (`FALLBACK_REDIS_REST_URL` / `FALLBACK_REDIS_REST_TOKEN`), only if set
3. **Postgres counters** (always there; used if this computer is off or the tunnel is down)

Nobody is locked out at any step, and limiting stays on. This computer must be on and online for step 2; step 3 covers the rest.

## Set up

1. Install Docker Desktop and let it start with Windows.
2. In Cloudflare Zero Trust, create a **named tunnel** (Networks > Tunnels). Add a public hostname, for example
   `redis-fallback.<your domain>`, service type **HTTP**, URL `srh:80`. Copy the tunnel token.
3. `copy .env.example .env`, fill in `SRH_TOKEN` (long random) and `TUNNEL_TOKEN`.
4. Start it: `docker compose up -d`
5. In Vercel (ELEVATE project, Production), add:
   - `FALLBACK_REDIS_REST_URL` = `https://redis-fallback.<your domain>`
   - `FALLBACK_REDIS_REST_TOKEN` = the same value as `SRH_TOKEN`
   then redeploy.

## Check it

Local test (before relying on it):

```powershell
curl.exe -X POST -H "Authorization: Bearer <SRH_TOKEN>" -d "[`\"PING`\"]" http://127.0.0.1:8079
curl.exe -X POST -H "Authorization: Bearer <SRH_TOKEN>" -d "[`\"PING`\"]" https://redis-fallback.<your domain>
```

Both should answer `{"result":"PONG"}`. A wrong token must be refused.

## Safety notes

- Redis itself is never published; only the proxy is reachable, only through the tunnel, and only with the token.
- Only counters are stored, in memory (nothing on disk, restart clears them). Keys can contain an IP address and an email for a short time.
- Treat `SRH_TOKEN` and `TUNNEL_TOKEN` as secrets. If one leaks, rotate it in Cloudflare/`.env` and Vercel.
- A quick `trycloudflare.com` tunnel works for a test, but its address changes on every restart. Use a named tunnel for real.
