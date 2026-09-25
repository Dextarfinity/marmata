# Publishing MARMATA on matamemorial.com

The domain serves the **API only**. There is no website: a browser that opens
`https://matamemorial.com` gets a bare 404, and only the MARMATA desktop/Android
app can use the API.

Read [What this does and does not protect](#what-this-does-and-does-not-protect)
before relying on it.

---

## Architecture

```
MARMATA app (desktop / Android)
        │  HTTPS + X-Marmata-App-Key
        ▼
Cloudflare edge  ──  matamemorial.com
        │  encrypted tunnel, outbound only
        ▼
cloudflared (office PC, Windows service)
        │  http://127.0.0.1:8000
        ▼
FastAPI  ──►  PostgreSQL (same machine)
```

The office PC opens an **outbound** connection to Cloudflare. No inbound port is
forwarded, the router needs no changes, and no static IP is required. The backend
stays bound to `127.0.0.1`, so it is unreachable from the LAN or the internet
except through the tunnel.

---

## 1. Backend (office PC)

Add to `backend/.env` — see `backend/.env.example` for the full annotated list:

```ini
DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@localhost:5432/mata
MARMATA_APP_ONLY=1
MARMATA_APP_KEY=<paste the generated key>
```

Generate the key once and keep it safe:

```powershell
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

With `MARMATA_APP_ONLY=1` the API:

- serves `/api/*` and `/health` only — every other path returns 404
- returns 404 to anything requesting `text/html` (a browser opening the domain)
- disables `/docs`, `/redoc` and `/openapi.json`
- requires the `X-Marmata-App-Key` header on `/api` requests
- restricts CORS to the native app origins instead of `*`

Leave `MARMATA_APP_ONLY` unset on development machines.

Run the backend bound to localhost (the default):

```powershell
cd backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --app-dir .
```

> Do **not** use `--host 0.0.0.0` on the server. The tunnel connects locally;
> binding to all interfaces would expose the API on the LAN, bypassing the gate.

---

## 2. Cloudflare Tunnel (office PC)

Install `cloudflared`, then:

```powershell
cloudflared tunnel login                          # opens a browser; pick matamemorial.com
cloudflared tunnel create marmata                 # note the tunnel UUID it prints
cloudflared tunnel route dns marmata matamemorial.com
```

Create `C:\Users\<you>\.cloudflared\config.yml`:

```yaml
tunnel: <TUNNEL-UUID>
credentials-file: C:\Users\<you>\.cloudflared\<TUNNEL-UUID>.json

ingress:
  - hostname: matamemorial.com
    service: http://127.0.0.1:8000
  # Anything else that reaches this tunnel is refused before touching the app.
  - service: http_status:404
```

Install it as a Windows service so it survives reboots:

```powershell
cloudflared service install
Start-Service cloudflared
```

The `route dns` command creates the proxied CNAME for you. Confirm in the
Cloudflare dashboard that the record for `matamemorial.com` is **Proxied**
(orange cloud) — grey-clouded would expose the origin directly.

---

## 3. Cloudflare dashboard settings

- **SSL/TLS → Overview:** set encryption mode to **Full**.
- **SSL/TLS → Edge Certificates:** turn on **Always Use HTTPS**.
- **Security → WAF:** optionally add a custom rule to drop browser traffic at the
  edge, so it never reaches the office PC:

  ```
  (not http.request.uri.path in {"/health"} and not starts_with(http.request.uri.path, "/api/"))
  ```
  Action: **Block**.

---

## 4. Building the apps

Point the build at the domain and give it the key:

```powershell
Copy-Item www\assets\app-config.example.js www\assets\app-config.js
# edit app-config.js: set MARMATA_APP_KEY to the SAME value as backend/.env
```

```powershell
npm run dist            # desktop installer -> dist-desktop/
npm run android:sync    # then rebuild in Android Studio
```

`www/assets/app-config.js` is gitignored — it carries the key and must not be
committed. When it points at a non-local host, the desktop app skips starting its
own Python backend and acts purely as a client.

Rotating the key means editing `backend/.env` **and** redistributing both apps,
so treat it as a coordinated change.

---

## 5. Verifying

From any machine, after the tunnel is up:

```powershell
# Browser-style request -> 404, no website
curl.exe -sS -o NUL -w "%{http_code}`n" -H "Accept: text/html" https://matamemorial.com/

# Docs are gone
curl.exe -sS -o NUL -w "%{http_code}`n" https://matamemorial.com/docs

# API without the key -> 403
curl.exe -sS -o NUL -w "%{http_code}`n" https://matamemorial.com/api/members/recent

# Health check -> 200 (safe: reports only status + database)
curl.exe -sS https://matamemorial.com/health

# API with the key -> 200
curl.exe -sS -o NUL -w "%{http_code}`n" ^
  -H "X-Marmata-App-Key: <your key>" ^
  https://matamemorial.com/api/members/recent?limit=1
```

Expected: `404`, `404`, `403`, `{"status":"ok",...}`, `200`.

---

## What this does and does not protect

**Reliably prevents**

- Using the domain as a website — no pages, no docs, no static files are served.
- A malicious web page reading your data with JavaScript. Its origin is not in
  the CORS allow-list, so the browser refuses to expose the response even if it
  somehow has the key, and its preflight is rejected outright.
- Casual scanning and scripted probing, which get 403 without the key.
- Direct exposure of the office PC — no inbound ports, origin IP hidden behind
  Cloudflare.

**Does not prevent**

- A determined person extracting `MARMATA_APP_KEY` from an installed copy of the
  app and replaying requests with `curl`. Any secret shipped to a user's device
  can be recovered; this is a property of native apps, not a flaw in this setup.

So treat the app key as a **gate, not a vault**. What actually protects member
data is the per-user login and the role permissions behind it: every `/api`
endpoint that returns or changes member records still requires a valid employee
or member session, and collectors remain restricted to recording payments. The
key keeps the internet out; authentication and RBAC decide what a signed-in
person may see.

**Worth adding next**

- Rate limiting at the Cloudflare edge on `/api/auth/*` to blunt password guessing.
- Forcing every account off the shared `default123` password before going public —
  accounts still on it are the weakest link, and far easier to abuse than the key.
