# Modern MARMATA

This workspace recreates the legacy MARMATA project as a modern stack:

- Electron desktop shell
- Capacitor-ready web app shell
- Python FastAPI backend
- PostgreSQL database bootstrap from the supplied SQL dump

## Quick start

Backend API (run only inside `modern-mata/backend`):

1. `cd backend`
2. `npm run install:py`
3. `npm start`

Database bootstrap (from `modern-mata/backend`):

1. `python scripts/bootstrap_db.py`

Frontend desktop shell (run only inside `modern-mata`):

1. `cd ..`
2. `npm install`
3. `npm start`

## npm scripts and the environment

Every script that launches a binary goes through `scripts/run.js`, which fixes
the environment first and then spawns the target with a proper argv array (no
shell, so arguments with spaces survive intact).

It removes `ELECTRON_RUN_AS_NODE` and `ELECTRON_NO_ATTACH_CONSOLE`. Editors that
are themselves Electron apps — VS Code, Claude Code, Cursor — set the first of
these in their integrated terminals. A child `electron .` inherits it, starts in
plain-Node mode, and crashes immediately with:

```
TypeError: Cannot read properties of undefined (reading 'setApplicationMenu')
```

That is the environment, not the app. Running `npm start` from those terminals
now works without unsetting anything by hand.

The runner also accepts leading `KEY=VALUE` pairs, which is how scripts pass
settings without a `cross-env` dependency:

```bash
node scripts/run.js MARMATA_APP_ONLY=1 python -m uvicorn app.main:app
```

| Script | Where | What it does |
| --- | --- | --- |
| `npm start` / `npm run dev` | root | Desktop app; auto-starts the backend unless the build targets a remote API |
| `npm run dist` / `pack` | root | Build the installer / unpacked app |
| `npm start` / `npm run dev` | `backend/` | API on `127.0.0.1:8000` with reload — local development |
| `npm run start:lan` | `backend/` | Binds `0.0.0.0` so a phone on the same Wi-Fi can reach it (development only) |
| `npm run start:public` | `backend/` | Sets `MARMATA_APP_ONLY=1` and drops `--reload` — the app-only lockdown for the Cloudflare Tunnel server. See [DEPLOY.md](DEPLOY.md) |

Secrets never go in `package.json`. `MARMATA_APP_KEY` and `DATABASE_URL` are read
from `backend/.env` (see `backend/.env.example`); `start:public` only flips the
lockdown flag.

> **Editing these scripts:** keep every `.ps1` in this repo ASCII, CRLF, with a
> UTF-8 BOM. Windows PowerShell 5.1 reads a BOM-less file as ANSI and will stop
> executing partway through a script containing non-ASCII bytes — no error, no
> output, exit code 0. That failure is silent and extremely hard to spot.
>
> The `.bat` launchers are the exception: ASCII and CRLF as above, but **no BOM**
> — `cmd` tries to run the BOM bytes as a command and fails on the first line.

## Operations (office server)

### Restarting the API

**Double-click `scripts\restart-server.bat`.** Windows will not execute a `.ps1`
on double-click — it opens it in Notepad instead — so the `.bat` is the launcher
the office should use. It runs the script with the right flags, asks for
Administrator once (needed to restart the Cloudflare Tunnel), and holds the
window open at the end so the result stays readable.

From a terminal, either of these works:

```powershell
.\scripts\restart-server.bat
powershell -ExecutionPolicy Bypass -File .\scripts\restart-server.ps1
```

Options are forwarded, so `.\scripts\restart-server.bat -SkipTunnel` does what
you would expect. Set `MARMATA_ELEVATED=1` to skip the UAC prompt entirely
(the tunnel is then left alone unless you are already running as Administrator).

Stops any running API, starts a fresh one, and waits until `/health` actually
answers before reporting success — a green message means it is genuinely
serving, not merely that a process was launched. Logs land in `logs\`. It also
restarts the Cloudflare Tunnel service when one is installed.

| Option | Effect |
| --- | --- |
| `-Public` | Force `MARMATA_APP_ONLY=1` for this run |
| `-SkipTunnel` | Leave the `cloudflared` service alone |
| `-Port <n>` | Default `8000` |
| `-TimeoutSeconds <n>` | How long to wait for `/health` (default 45) |

### Database backups

`backend\backup_db.py` runs `pg_dump` into `C:\DATABASE_MARMATA_BACKUP` and
prunes the oldest dumps past the retention limit.

```powershell
python backend\backup_db.py                  # default: keep the newest 30
python backend\backup_db.py --keep 14 --dir D:\backups
```

To schedule it, run **once in an Administrator PowerShell**:

```powershell
powershell -ExecutionPolicy Bypass -File .\backend\setup_backup_task.ps1
```

Defaults to **daily at 02:00**, keeping 30 dumps (~20 MB each). Daily rather
than monthly is deliberate: payments are recorded every working day, so a
monthly schedule risks losing a month of collections after a disk failure. Use
`-Frequency WEEKLY|MONTHLY`, `-At`, and `-Keep` to change that.

If Python is installed per-user, the script warns you: the task runs as SYSTEM
and may not be able to execute an interpreter inside a user profile. Confirm
with `schtasks /Run /TN "Mata Memorial Chapel DB Backup"` and check that a new
file appears.

A backup only counts once you have restored it:

```powershell
createdb -U postgres mata_restore_test
psql -U postgres -d mata_restore_test -f C:\DATABASE_MARMATA_BACKUP\<newest>.sql
```

## Database note

The SQL file at the repository root is used as the source of truth for the new PostgreSQL database.

Configure local PostgreSQL credentials in `backend/.env` (copy from `backend/.env.example`).
The backend reads `DATABASE_URL` from there — no credentials are committed to the repo.

- User: postgres
- Password: _set in your own `backend/.env` (never commit it)_
- Database: mata
