import os
import sys
import shutil
import subprocess
import psycopg
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def find_sql_file():
    candidates = [
        ROOT.parent / 'mata_backup.sql',
        ROOT.parent.parent / 'mata_backup.sql',
        Path.cwd() / 'mata_backup.sql',
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    raise FileNotFoundError('Could not find mata_backup.sql near the project root.')


SQL_FILE = find_sql_file()

DB_NAME = os.getenv('DB_NAME', 'mata')
DB_USER = os.getenv('DB_USER', 'postgres')
DB_PASSWORD = os.getenv('DB_PASSWORD', '')  # set DB_PASSWORD in your environment / .env
DB_HOST = os.getenv('DB_HOST', 'localhost')
DB_PORT = os.getenv('DB_PORT', '5432')


def connect(dbname='postgres'):
    return psycopg.connect(host=DB_HOST, port=DB_PORT, user=DB_USER, password=DB_PASSWORD, dbname=dbname)


def init_db():
    with connect('postgres') as conn:
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (DB_NAME,))
            if cur.fetchone() is not None:
                cur.execute(f'DROP DATABASE IF EXISTS "{DB_NAME}"')
            cur.execute(f'CREATE DATABASE "{DB_NAME}"')

    psql = shutil.which('psql')
    if psql:
        cmd = [psql, '-h', DB_HOST, '-U', DB_USER, '-d', DB_NAME, '-f', str(SQL_FILE)]
        env = os.environ.copy()
        env['PGPASSWORD'] = DB_PASSWORD
        completed = subprocess.run(cmd, env=env, capture_output=True, text=True)
        if completed.returncode == 0:
            print(f'Created and populated database: {DB_NAME}')
            return
        print(completed.stderr or completed.stdout)

    with connect(DB_NAME) as conn:
        with conn.cursor() as cur:
            sql = SQL_FILE.read_text(encoding='utf-8', errors='ignore')
            cur.execute(sql)
        conn.commit()
    print(f'Created and populated database: {DB_NAME}')


if __name__ == '__main__':
    try:
        init_db()
    except Exception as exc:
        print(f'Failed to import database: {exc}')
        sys.exit(1)
