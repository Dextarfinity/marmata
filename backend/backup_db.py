"""Automated database backup for the MARMATA office server.

Runs pg_dump against the local PostgreSQL (using DATABASE_URL from backend/.env)
and writes a timestamped .sql file into C:\\DATABASE_MARMATA_BACKUP (created if
missing). Intended to be scheduled monthly via Windows Task Scheduler — see
setup_monthly_backup.ps1.

Manual run (from modern-mata/backend):
    ../../.venv/Scripts/python.exe backup_db.py
"""
import glob
import os
import subprocess
import sys
from datetime import datetime
from shutil import which

BACKUP_DIR = os.environ.get("MARMATA_BACKUP_DIR", r"C:\DATABASE_MARMATA_BACKUP")


def _load_dotenv() -> None:
    env_path = os.path.join(os.path.dirname(__file__), ".env")
    try:
        with open(env_path, encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, _, v = line.partition("=")
                    os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    except FileNotFoundError:
        pass


def _find_pg_dump() -> str:
    override = os.environ.get("PG_DUMP")
    if override and os.path.exists(override):
        return override
    found = which("pg_dump")
    if found:
        return found
    for pattern in (
        r"C:\Program Files\PostgreSQL\*\bin\pg_dump.exe",
        r"C:\Program Files (x86)\PostgreSQL\*\bin\pg_dump.exe",
    ):
        hits = sorted(glob.glob(pattern), reverse=True)  # newest version first
        if hits:
            return hits[0]
    raise SystemExit(
        "pg_dump not found. Install PostgreSQL client tools, add them to PATH, "
        "or set the PG_DUMP environment variable to the full pg_dump.exe path."
    )


def main() -> None:
    _load_dotenv()
    db_url = os.environ.get("DATABASE_URL")
    if not db_url:
        raise SystemExit("DATABASE_URL is not set — create backend/.env from .env.example.")

    pg_dump = _find_pg_dump()
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
    out_file = os.path.join(BACKUP_DIR, f"marmata_{stamp}.sql")

    print(f"Backing up MARMATA database -> {out_file}")
    # Full logical backup; --no-owner/--no-privileges keeps it portable to restore.
    result = subprocess.run(
        [pg_dump, "--dbname=" + db_url, "--no-owner", "--no-privileges", "--file=" + out_file],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        sys.stderr.write(result.stderr or "pg_dump failed\n")
        # Remove any partial file so a bad backup isn't mistaken for a good one.
        if os.path.exists(out_file):
            try:
                os.remove(out_file)
            except OSError:
                pass
        raise SystemExit(f"Backup FAILED (pg_dump exit {result.returncode}).")

    size = os.path.getsize(out_file)
    print(f"Backup complete: {out_file} ({size/1024:.1f} KB)")


if __name__ == "__main__":
    main()
