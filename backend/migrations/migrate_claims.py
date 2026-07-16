"""Migrate legacy claim records (tbl_claims) from a PostgreSQL COPY dump into the
modern `mata` database.

The modern `tbl_claims` is a subset of the legacy schema, so this maps only the
columns both share. Legacy claims store the member by name/PIN (there was no FK to
tbl_member); this script tries to resolve `nmem_id` by matching the claim's member
first+last name to a UNIQUE member, and leaves it NULL when the match is missing
or ambiguous (so a mismatch never links a claim to the wrong member).

Idempotent: preserves the legacy `nclaims_id` and uses ON CONFLICT DO NOTHING, so
re-running won't duplicate rows.

Usage (from modern-mata/backend):
    ../../.venv/Scripts/python.exe migrations/migrate_claims.py <path-to-dump.sql>

Currently the available dumps contain an EMPTY tbl_claims block, so this reports
0 rows until pointed at a dump that actually holds claim data.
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

# Columns the modern tbl_claims has that we migrate when present in the dump.
MODERN_COLUMNS = [
    "nclaims_id", "claimsnumber", "cseries_number", "cmembers_pin",
    "cmembers_name", "cmembers_mname", "cmembers_lname",
    "cpatients_name", "cpatients_mname", "cpatients_lname",
    "chospital_pmcc_no", "ddate_admission", "ddate_discharge",
    "cillness_code", "ndenial_code", "cclaims_type", "cstatus", "crc_remarks",
    "ddate_bas_received", "ddate_crc_receive", "ddate_order_generation",
    "namount", "chitp_partner", "ccase_number",
]

_UNESCAPE = {"\\t": "\t", "\\n": "\n", "\\r": "\r", "\\\\": "\\"}


def _unescape(field):
    if field == r"\N":
        return None
    out, i = [], 0
    while i < len(field):
        two = field[i : i + 2]
        if two in _UNESCAPE:
            out.append(_UNESCAPE[two]); i += 2
        else:
            out.append(field[i]); i += 1
    return "".join(out)


def _copy_block(lines, table):
    start = None
    for i, ln in enumerate(lines):
        if (ln.startswith(f"COPY {table} ") or ln.startswith(f"COPY public.{table} ")) and "FROM stdin;" in ln:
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


def _norm(*parts):
    return " ".join(p.strip().upper() for p in parts if p and p.strip())


def _build_member_index(cur):
    """(FIRST LAST) -> nmem_id, only for names that map to exactly one member."""
    cur.execute("SELECT nmem_id, cmem_fname, cmem_lname FROM tbl_member")
    counts, mapping = {}, {}
    for nmem_id, fn, ln in cur.fetchall():
        key = _norm(fn, ln)
        if not key:
            continue
        counts[key] = counts.get(key, 0) + 1
        mapping[key] = nmem_id
    return {k: v for k, v in mapping.items() if counts[k] == 1}


def main():
    if len(sys.argv) < 2:
        print("Usage: migrate_claims.py <path-to-dump.sql>")
        sys.exit(1)
    dump_path = sys.argv[1]
    if not os.path.exists(dump_path):
        print(f"ERROR: dump file not found: {dump_path}")
        sys.exit(1)

    try:
        raw = io.open(dump_path, encoding="utf-8").read()
    except UnicodeDecodeError:
        raw = io.open(dump_path, encoding="cp1252", errors="replace").read()
    lines = raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")

    cols, rows = _copy_block(lines, "tbl_claims")
    if cols is None:
        print("No 'COPY tbl_claims' block found in the dump.")
        return
    idx = {c: i for i, c in enumerate(cols)}
    usable = [c for c in MODERN_COLUMNS if c in idx]
    print(f"tbl_claims block: {len(rows)} rows; migrating columns: {usable}")
    if not rows:
        print("Nothing to migrate (the dump's tbl_claims block is empty).")
        return

    with psycopg.connect(DB_URL) as conn:
        conn.execute("SET client_encoding TO 'UTF8'")
        with conn.cursor() as cur:
            member_index = _build_member_index(cur)
            insert_cols = usable + ["nmem_id"]
            placeholders = ", ".join(["%s"] * len(insert_cols))
            sql = (
                f"INSERT INTO tbl_claims ({', '.join(insert_cols)}) VALUES ({placeholders}) "
                f"ON CONFLICT (nclaims_id) DO NOTHING"
            )
            loaded, linked = 0, 0
            for r in rows:
                values = [r[idx[c]] for c in usable]
                key = _norm(r[idx.get("cmembers_name", -1)] if "cmembers_name" in idx else None,
                            r[idx.get("cmembers_lname", -1)] if "cmembers_lname" in idx else None)
                nmem_id = member_index.get(key)
                if nmem_id is not None:
                    linked += 1
                cur.execute(sql, tuple(values + [nmem_id]))
                loaded += 1
        conn.commit()

    print(f"Migrated {loaded} claim(s); linked {linked} to a member by name (rest left unlinked).")


if __name__ == "__main__":
    main()
