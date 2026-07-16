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

## Database note

The SQL file at the repository root is used as the source of truth for the new PostgreSQL database.

Configure local PostgreSQL credentials in `backend/.env` (copy from `backend/.env.example`).
The backend reads `DATABASE_URL` from there — no credentials are committed to the repo.

- User: postgres
- Password: _set in your own `backend/.env` (never commit it)_
- Database: mata
