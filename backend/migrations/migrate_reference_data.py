"""One-time migration: load legacy PhilHealth reference data (hospitals, illness
/ICD codes, denial reasons) from a legacy PostgreSQL COPY dump into the modern
`mata` database.

The legacy MARMATA system stored these as `COPY tbl_hospital/tbl_illness/
tbl_denial ... FROM stdin;` blocks. This script parses those blocks straight out
of the .sql file and upserts them, mapping each legacy table to the columns the
modern Claims CRC module actually uses.

Usage (from modern-mata/backend):
    ../../.venv/Scripts/python.exe migrations/migrate_reference_data.py \
        "../../3-24-2020_proms_data_yii.sql"

Idempotent: re-running updates existing rows (ON CONFLICT ... DO UPDATE).
"""
import io
import os
import sys

import psycopg

def _db_url() -> str:
    # Load backend/.env (KEY=VALUE) then read DATABASE_URL — no secret in source.
    env_path = os.path.join(os.path.dirname(__file__), os.pardir, ".env")
    try:
        with open(env_path, encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, _, v = line.partition("=")
                    os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    except FileNotFoundError:
        pass
    url = os.environ.get("DATABASE_URL") or os.environ.get("MATA_DB_URL")
    if not url:
        raise SystemExit("DATABASE_URL is not set — create backend/.env from .env.example.")
    return url


DB_URL = _db_url()

# legacy table -> (modern table, [(legacy_col, modern_col), ...], conflict_col)
TABLES = {
    "tbl_hospital": (
        "tbl_hospital",
        [("chospital_pmcc_no", "chospital_pmcc_no"), ("chospital_name", "chospital_name")],
        "chospital_pmcc_no",
    ),
    "tbl_illness": (
        "tbl_illness",
        [("cillness_code", "cillness_code"), ("cillness_desc", "cillness_desc")],
        "cillness_code",
    ),
    "tbl_denial": (
        "tbl_denial",
        [("ndenial_code", "ndenial_code"), ("cdenial_desc", "cdenial_desc")],
        "ndenial_code",
    ),
}

# Postgres COPY text-format escape sequences.
_UNESCAPE = {"\\t": "\t", "\\n": "\n", "\\r": "\r", "\\\\": "\\"}


def _unescape(field):
    if field == r"\N":
        return None
    out = []
    i = 0
    while i < len(field):
        two = field[i : i + 2]
        if two in _UNESCAPE:
            out.append(_UNESCAPE[two])
            i += 2
        else:
            out.append(field[i])
            i += 1
    return "".join(out)


def _copy_block(lines, table):
    """Return (columns, rows) for the `COPY <table> (...) FROM stdin;` block."""
    start = None
    for i, ln in enumerate(lines):
        if ln.startswith(f"COPY {table} ") and "FROM stdin;" in ln:
            start = i
            break
        if ln.startswith(f"COPY public.{table} ") and "FROM stdin;" in ln:
            start = i
            break
    if start is None:
        return None, []
    header = lines[start]
    cols = header[header.index("(") + 1 : header.index(")")].split(", ")
    rows = []
    for ln in lines[start + 1 :]:
        if ln.strip() == r"\.":
            break
        if ln == "":
            continue
        rows.append([_unescape(v) for v in ln.split("\t")])
    return cols, rows


def main():
    dump_path = sys.argv[1] if len(sys.argv) > 1 else "../../3-24-2020_proms_data_yii.sql"
    if not os.path.exists(dump_path):
        print(f"ERROR: dump file not found: {dump_path}")
        sys.exit(1)

    # Legacy Windows-origin dumps are usually Windows-1252, not UTF-8.
    try:
        raw = io.open(dump_path, encoding="utf-8").read()
    except UnicodeDecodeError:
        raw = io.open(dump_path, encoding="cp1252", errors="replace").read()
    lines = raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")

    with psycopg.connect(DB_URL) as conn:
        # Force UTF-8 so descriptions with special characters insert cleanly
        # regardless of the server's default client encoding.
        conn.execute("SET client_encoding TO 'UTF8'")
        with conn.cursor() as cur:
            # Ensure the reference tables exist (matches the app's bootstrap) so
            # this script also runs standalone before the backend has started.
            cur.execute("CREATE TABLE IF NOT EXISTS tbl_hospital (chospital_pmcc_no VARCHAR(50) PRIMARY KEY, chospital_name VARCHAR(500))")
            cur.execute("CREATE TABLE IF NOT EXISTS tbl_illness (cillness_code VARCHAR(50) PRIMARY KEY, cillness_desc TEXT)")
            cur.execute("CREATE TABLE IF NOT EXISTS tbl_denial (ndenial_code VARCHAR(50) PRIMARY KEY, cdenial_desc TEXT)")
        conn.commit()  # persist tables before loading data
        with conn.cursor() as cur:
            for legacy_table, (modern_table, mapping, conflict) in TABLES.items():
                cols, rows = _copy_block(lines, legacy_table)
                if cols is None:
                    print(f"  {legacy_table}: no COPY block found — skipped")
                    continue
                idx = {c: i for i, c in enumerate(cols)}
                legacy_cols = [lc for lc, _ in mapping]
                missing = [c for c in legacy_cols if c not in idx]
                if missing:
                    print(f"  {legacy_table}: dump missing columns {missing} — skipped")
                    continue

                modern_cols = [mc for _, mc in mapping]
                set_cols = [mc for mc in modern_cols if mc != conflict]
                placeholders = ", ".join(["%s"] * len(modern_cols))
                set_clause = ", ".join(f"{c} = EXCLUDED.{c}" for c in set_cols)
                sql = (
                    f"INSERT INTO {modern_table} ({', '.join(modern_cols)}) VALUES ({placeholders}) "
                    f"ON CONFLICT ({conflict}) DO UPDATE SET {set_clause}"
                )

                loaded = 0
                for r in rows:
                    key = r[idx[conflict]]
                    if key is None or str(key).strip() == "":
                        continue  # skip rows with no primary key
                    values = [r[idx[lc]] for lc in legacy_cols]
                    cur.execute(sql, tuple(values))
                    loaded += 1
                print(f"  {legacy_table} -> {modern_table}: {loaded} rows upserted")
        conn.commit()

    print("Reference-data migration complete.")


if __name__ == "__main__":
    main()
