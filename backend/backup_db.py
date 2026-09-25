"""Automated database backup for the Mata Memorial Chapel office server.

Runs pg_dump against the local PostgreSQL (using DATABASE_URL from backend/.env)
and writes a timestamped .sql file into C:\\DATABASE_MARMATA_BACKUP (created if
missing), then prunes the oldest dumps beyond the retention limit. Schedule it
with setup_backup_task.ps1.

Manual run (from the backend folder):
    python backup_db.py
    python backup_db.py --keep 14 --dir D:\\backups

Options (command line wins over the environment):
    --keep N             how many dumps to retain (default 30, 0 = keep everything)
    --dir PATH           where dumps are written

Environment overrides:
    MARMATA_BACKUP_DIR   where dumps are written (default C:\\DATABASE_MARMATA_BACKUP)
    MARMATA_BACKUP_KEEP  how many dumps to retain
    PG_DUMP              full path to pg_dump.exe if it isn't on PATH
"""
import argparse
import glob
import os
import subprocess
import sys
from datetime import datetime
from shutil import which


def _env_keep() -> int:
    try:
        return int(os.environ.get("MARMATA_BACKUP_KEEP", "30"))
    except ValueError:
        return 30


# Populated by main() from the command line, falling back to the environment.
# Command-line arguments are what the scheduled task uses: schtasks mangles the
# "set VAR=x && cmd" form, so retention is passed as a plain argument instead.
BACKUP_DIR = os.environ.get("MARMATA_BACKUP_DIR", r"C:\DATABASE_MARMATA_BACKUP")
BACKUP_KEEP = _env_keep()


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
    global BACKUP_DIR, BACKUP_KEEP

    parser = argparse.ArgumentParser(description="Back up the Mata Memorial Chapel database.")
    parser.add_argument("--keep", type=int, default=None, help="how many dumps to retain (0 = all)")
    parser.add_argument("--dir", default=None, help="directory to write dumps into")
    args = parser.parse_args()

    if args.dir:
        BACKUP_DIR = args.dir
    if args.keep is not None:
        BACKUP_KEEP = args.keep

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
    if size == 0:
        os.remove(out_file)
        raise SystemExit("Backup FAILED: pg_dump produced an empty file.")
    print(f"Backup complete: {out_file} ({size/1024:.1f} KB)")

    _prune_old_backups()


def _prune_old_backups() -> None:
    """Keep only the newest MARMATA_BACKUP_KEEP dumps so the drive can't fill up.

    Only files this script produced (marmata_*.sql) are ever considered, so a
    manual dump dropped into the same folder is never deleted.
    """
    if BACKUP_KEEP <= 0:
        return
    dumps = sorted(
        glob.glob(os.path.join(BACKUP_DIR, "marmata_*.sql")),
        key=os.path.getmtime,
        reverse=True,
    )
    for stale in dumps[BACKUP_KEEP:]:
        try:
            os.remove(stale)
            print(f"Pruned old backup: {os.path.basename(stale)}")
        except OSError as exc:
            sys.stderr.write(f"Could not remove {stale}: {exc}\n")


if __name__ == "__main__":
    main()
