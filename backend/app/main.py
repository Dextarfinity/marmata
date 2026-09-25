from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
import os
import time
import base64
from datetime import date, datetime
import psycopg
from psycopg.rows import dict_row
from typing import Optional, List
import bcrypt
import secrets


def _load_dotenv() -> None:
    """Load KEY=VALUE lines from backend/.env into the environment (if present),
    so secrets like DATABASE_URL live in a gitignored file rather than in source."""
    env_path = os.path.join(os.path.dirname(__file__), os.pardir, ".env")
    try:
        with open(env_path, "r", encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))
    except FileNotFoundError:
        pass


_load_dotenv()

# ---------------------------------------------------------------------------
# App-only lockdown.
#
# When the API is published on a public domain (matamemorial.com via Cloudflare
# Tunnel) it must serve the MARMATA desktop/Android app and nothing else — no
# web UI, no interactive docs, no browsing. Set MARMATA_APP_ONLY=1 in
# backend/.env on the server; leave it unset for local development.
#
# Honest limitation: an app key that ships inside a native app can be extracted
# from the installed files, so this makes browser use impossible and casual
# scripted abuse hard — it is not a cryptographic guarantee of "only our app".
# The real protection for member data remains the per-user login and RBAC.
# ---------------------------------------------------------------------------
APP_ONLY_MODE = os.getenv("MARMATA_APP_ONLY", "").strip().lower() not in ("", "0", "false", "no")
APP_KEY = os.getenv("MARMATA_APP_KEY", "").strip()

# Origins the native shells actually send:
#   • Electron loads from file:// -> Origin: null
#   • Capacitor Android -> http(s)://localhost   • Capacitor iOS -> capacitor://localhost
_DEFAULT_APP_ORIGINS = ["null", "http://localhost", "https://localhost", "capacitor://localhost"]
ALLOWED_ORIGINS = [o.strip() for o in os.getenv("MARMATA_ALLOWED_ORIGINS", "").split(",") if o.strip()]
if not ALLOWED_ORIGINS:
    ALLOWED_ORIGINS = _DEFAULT_APP_ORIGINS if APP_ONLY_MODE else ["*"]

# Interactive docs are a browser surface — off whenever the API is public.
app = FastAPI(
    title="Modern MARMATA API",
    docs_url=None if APP_ONLY_MODE else "/docs",
    redoc_url=None if APP_ONLY_MODE else "/redoc",
    openapi_url=None if APP_ONLY_MODE else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    # Never "*" in app-only mode: a wildcard lets any web page's JavaScript read
    # responses, which is exactly the "it's a website" case we're preventing.
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class HealthResponse(BaseModel):
    status: str
    database: str


class CollectionWriteRequest(BaseModel):
    nmem_id: int
    ncol_amount: float
    nmp_id: Optional[int] = None  # which of the member's packages this payment is for
    ccol_or_number: Optional[str] = None  # blank = auto-generate (YYYY + 6-digit serial)
    dcol_or_date: Optional[str] = None
    collector_id: Optional[int] = None
    c_comstatus: Optional[str] = None
    isrecieved: Optional[str] = None
    # Agent commission RATE for this payment (fraction, e.g. 0.10 = 10%). The
    # office commission is the member's own rate (tbl_member.ncommission).
    agent_commission: Optional[float] = None
    # Kind of payment: "Contribution" (default), "Embalm (via household)",
    # "Embalm (via chapel)".
    payment_type: Optional[str] = None
    # Member's e-signature as a PNG data URL, captured when the collector accepts
    # the payment. Required on new payments — it is the member's proof of paying.
    member_signature: Optional[str] = None


class CollectionReportRow(BaseModel):
    row_no: int
    nmem_id: int
    member_name: str
    package_name: str
    or_date: str
    or_no: str
    amount: float
    commission_status: str
    status: str
    collector_name: str
    package_price: float
    commission_rate: float


class ClaimWriteRequest(BaseModel):
    claimsnumber: Optional[str] = None
    cseries_number: Optional[str] = None
    nmem_id: Optional[int] = None
    cmembers_pin: Optional[str] = None
    cmembers_name: Optional[str] = None
    cmembers_mname: Optional[str] = None
    cmembers_lname: Optional[str] = None
    cpatients_name: Optional[str] = None
    cpatients_mname: Optional[str] = None
    cpatients_lname: Optional[str] = None
    chospital_pmcc_no: Optional[str] = None
    ddate_admission: Optional[str] = None
    ddate_discharge: Optional[str] = None
    cillness_code: Optional[str] = None
    ndenial_code: Optional[str] = None
    cclaims_type: Optional[str] = None
    ddate_bas_received: Optional[str] = None
    cstatus: Optional[str] = None
    chitp_partner: Optional[str] = None
    ccase_number: Optional[str] = None


class ClaimReviewRequest(BaseModel):
    nclaims_id: int
    ccase_number: Optional[str] = None
    cstatus: Optional[str] = None
    ddate_crc_receive: Optional[str] = None
    ddate_order_generation: Optional[str] = None
    crc_remarks: Optional[str] = None
    reviewer_id: Optional[int] = None


class BeneficiaryWriteRequest(BaseModel):
    nmem_id: int
    cben_fname: str
    cben_mname: Optional[str] = None
    cben_clname: str
    cben_suffix: Optional[str] = None
    cben_age: Optional[int] = None
    cben_ageindicator: Optional[str] = None
    cben_relationship: Optional[str] = None
    cben_contact: Optional[str] = None


class EmployeeLoginRequest(BaseModel):
    username: str
    password: str


class EmployeeWriteRequest(BaseModel):
    username: str
    password: Optional[str] = None
    first_name: str
    middle_name: Optional[str] = None
    last_name: str
    suffix: Optional[str] = None
    email: Optional[str] = None
    idnumber: Optional[str] = None
    cgender: Optional[str] = None
    npost_id: Optional[int] = None
    nsection_id: Optional[int] = None
    cemployment_status: Optional[str] = None
    status: Optional[str] = "10"
    # Which table this person works when collecting, e.g. "Table 1".
    collection_table: Optional[str] = None
    # Which starting permission bundle a brand-new account is given.
    # See ACCESS_LEVEL_PERMISSIONS; ignored when updating an existing account.
    access_level: Optional[str] = None


class PoItemLine(BaseModel):
    item_no: Optional[str] = None  # blank = auto-number within the PO (001, 002, ...)
    quantity: Optional[int] = None
    unit: Optional[str] = None  # unit of measurement (pcs, box, kg, ...)


class PoWriteRequest(BaseModel):
    po_no: Optional[str] = None  # blank = auto-generate (PO-YYYY-00001)
    description: Optional[str] = None
    po_date: Optional[str] = None  # order date (blank = today)
    items: Optional[List[PoItemLine]] = None  # line items to create with the PO


class PoItemWriteRequest(BaseModel):
    po_id: int
    item_no: Optional[str] = None  # blank = auto-number within the PO (001, 002, ...)
    quantity: int
    unit: Optional[str] = None  # unit of measurement


class MemberLoginRequest(BaseModel):
    member_id: int
    password: str


class MemberWriteRequest(BaseModel):
    cmem_fname: str
    cmem_mname: Optional[str] = None
    cmem_lname: str
    cmem_suffix: Optional[str] = None
    cmem_gender: str
    cmem_civilstatus: str
    dmem_birhdate: str
    dmem_dateofmembership: Optional[str] = None
    dstatus_date: Optional[str] = None
    cmem_placeofbirth: Optional[str] = None
    cmem_contactnumber1: Optional[str] = None
    cmem_contactnumber2: Optional[str] = None
    cmem_height: Optional[str] = None
    cmem_weight: Optional[str] = None
    cmem_houseblocknumber: Optional[str] = None
    cmem_street: Optional[str] = None
    cmem_sub_village: Optional[str] = None
    cmem_brgy: str
    cmem_city: str
    cmem_province: str
    cmem_zipcode: str
    npackage_id: Optional[int] = None
    cmem_mode_payment: Optional[str] = None
    cmem_status: Optional[str] = None
    ncommission: Optional[str] = None
    cmem_membership_type: Optional[str] = None  # 'old' | 'new'
    # Member ID. Leave unset to let the sequence assign the next one; supply a
    # value to keep an old member's original number when back-entering records
    # from paper. Ignored on update -- the id in the URL wins there.
    nmem_id: Optional[int] = None
    # Series number, unique only WITHIN a membership type: an old member and a
    # new member may both be 000001. Blank means "next free in this series".
    cmem_series_no: Optional[str] = None
    recorded_by: Optional[int] = None
    # Who the member is booked under -- the agent whose incentive/commission this
    # member counts towards. Left unset it falls back to the signed-in user, the
    # same "blank means me" rule the collections screen uses for the collector.
    agent_user_id: Optional[int] = None


class MemberStatusRequest(BaseModel):
    cmem_status: str
    dstatus_date: Optional[str] = None


class MemberSelfContactRequest(BaseModel):
    # The only fields a member may edit about themselves via the portal.
    cmem_contactnumber1: Optional[str] = None
    cmem_contactnumber2: Optional[str] = None
    cmem_houseblocknumber: Optional[str] = None
    cmem_street: Optional[str] = None
    cmem_sub_village: Optional[str] = None
    cmem_brgy: Optional[str] = None
    cmem_city: Optional[str] = None
    cmem_province: Optional[str] = None


class MemberSelfPdsRequest(BaseModel):
    # The personal-data-sheet fields a member may edit about themselves (once a
    # month). Identity (name), status, package, and commission are NOT editable.
    cmem_gender: Optional[str] = None
    cmem_civilstatus: Optional[str] = None
    dmem_birhdate: Optional[str] = None
    cmem_placeofbirth: Optional[str] = None
    cmem_height: Optional[str] = None
    cmem_weight: Optional[str] = None
    ccitizenship: Optional[str] = None
    cbloodtype: Optional[str] = None
    cgsis_no: Optional[str] = None
    cpagibig_no: Optional[str] = None
    cphilhealth_no: Optional[str] = None
    csss_no: Optional[str] = None
    ctin_no: Optional[str] = None
    cmem_contactnumber1: Optional[str] = None
    cmem_contactnumber2: Optional[str] = None
    cmem_houseblocknumber: Optional[str] = None
    cmem_street: Optional[str] = None
    cmem_sub_village: Optional[str] = None
    cmem_brgy: Optional[str] = None
    cmem_city: Optional[str] = None
    cmem_province: Optional[str] = None
    cmem_zipcode: Optional[str] = None


class MemberSetPasswordRequest(BaseModel):
    new_password: str


class PackageRequestCreate(BaseModel):
    npackage_id: int
    cmode_payment: Optional[str] = None
    cmessage: Optional[str] = None


class PackageRequestStatusUpdate(BaseModel):
    cstatus: str  # Pending | Contacted | Approved | Declined
    cmessage: Optional[str] = None
    down_payment: Optional[float] = None  # optional initial payment recorded on approval


class NotificationMarkReadRequest(BaseModel):
    ids: Optional[List[int]] = None  # specific notifications, or None + all=True for everything
    all: bool = False


class UserStatusRequest(BaseModel):
    active: bool  # True -> enable (status '10'), False -> disable (status '0')


class MemberPackageRequest(BaseModel):
    nmem_id: int
    npackage_id: int
    cmem_status: Optional[str] = None
    dmem_dateofmembership: Optional[str] = None
    cmem_mode_payment: Optional[str] = None
    ncommission: Optional[str] = None


class MemberPackageStatusRequest(BaseModel):
    cmem_status: str
    dstatus_date: Optional[str] = None


class PlanAssignmentRequest(BaseModel):
    source_member_id: int
    target_member_id: int
    target_deceased: bool = False  # True -> "assigned", False -> "transferrable"
    remarks: Optional[str] = None


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


class ChangeUsernameRequest(BaseModel):
    new_username: str
    current_password: str


class PdsPersonalRequest(BaseModel):
    first_name: Optional[str] = None
    middle_name: Optional[str] = None
    last_name: Optional[str] = None
    suffix: Optional[str] = None
    birthdate: Optional[str] = None
    cgender: Optional[str] = None
    # Civil status has its own column now; `status` is the account flag and is
    # deliberately not accepted from this form.
    ccivil_status: Optional[str] = None
    ccitizenship: Optional[str] = None
    cplaceofbirth: Optional[str] = None
    cheight: Optional[str] = None
    cweight: Optional[str] = None
    cbloodtype: Optional[str] = None
    cgsis_no: Optional[str] = None
    cpagibig_no: Optional[str] = None
    cphilhealth_no: Optional[str] = None
    csss_no: Optional[str] = None
    ctin_no: Optional[str] = None
    cmobile_no: Optional[str] = None
    ctelephone_no: Optional[str] = None
    resident_houseblocklotno: Optional[str] = None
    cresident_street: Optional[str] = None
    resident_sub_villagge: Optional[str] = None
    resident_brgy: Optional[str] = None
    resident_city: Optional[str] = None
    resident_province: Optional[str] = None
    cresidential_zipcode: Optional[str] = None
    permanent_house_block_lot_no: Optional[str] = None
    permanent_street: Optional[str] = None
    permanent_sub_village: Optional[str] = None
    permanent_brgy: Optional[str] = None
    permanent_city: Optional[str] = None
    permanent_province: Optional[str] = None
    cpermanent_zipcode: Optional[str] = None


class PackageWriteRequest(BaseModel):
    cpackage_name: str
    npackage_price: float
    cpackage_monthly_amount: float
    cpackage_quarterly_amount: float
    cpackage_annual_amount: float
    cpackage_other_description: Optional[str] = None
    cpackage_inclusions: Optional[str] = None
    cpackage_pic: Optional[str] = None
    cpackage_free: Optional[str] = None


class PackageInclusionWriteRequest(BaseModel):
    cinclusion_category: str
    cinclusion_benefits: str


class CertificateRequest(BaseModel):
    member_id: int
    ctype: str  # "coverage" or "fullpayment"


def _parse_numeric_commission(value: Optional[str]) -> float:
    if value is None:
        return 0.0

    text = str(value)
    if not text:
      return 0.0

    import re

    match = re.search(r"[-+]?[0-9]*\.?[0-9]+", text)
    return float(match.group(0)) if match else 0.0


def _coerce_float(value, default: float = 0.0) -> float:
    if value is None:
        return default

    if isinstance(value, (int, float)):
        return float(value)

    text = str(value).strip().replace(",", "")
    if not text:
        return default

    import re

    match = re.search(r"[-+]?[0-9]*\.?[0-9]+", text)
    return float(match.group(0)) if match else default


def _coerce_int(value, default: Optional[int] = None) -> Optional[int]:
    if value is None:
        return default

    if isinstance(value, bool):
        return int(value)

    if isinstance(value, int):
        return value

    if isinstance(value, float):
        return int(value)

    text = str(value).strip().replace(",", "")
    if not text:
        return default

    import re

    match = re.search(r"[-+]?[0-9]+", text)
    return int(match.group(0)) if match else default


def _resolve_date_text(value, field_name: str, default_today: bool = False) -> Optional[str]:
    if value in (None, ""):
        return date.today().isoformat() if default_today else None

    if isinstance(value, date):
        return value.isoformat()

    text = str(value).strip()
    if not text:
        return date.today().isoformat() if default_today else None

    date_formats = ("%Y-%m-%d", "%Y/%m/%d", "%m/%d/%Y", "%d/%m/%Y")
    for date_format in date_formats:
        try:
            return datetime.strptime(text, date_format).date().isoformat()
        except ValueError:
            continue

    raise HTTPException(status_code=400, detail=f"Invalid {field_name}")


# How a payment's collector is labelled on screen.
#
# Office staff work numbered tables, so a payment taken at the office desk is
# attributed to "Table 1" rather than to the individual -- that is how the office
# reconciles a day's takings. Field roles (Sales Agent, Collector, Collector I)
# keep their own name, because attribution to a person is what drives their
# commission. Anyone without a table keeps their name too.
#
# This is a display rule only: tbl_collection still stores the recording user's
# id, so the audit trail and commission maths are unchanged, and the label
# follows a person's current table rather than freezing whatever it was on the
# day of payment.
def _person_label_sql(user_alias: str, position_alias: str) -> str:
    """The office-table-or-name rule for one joined user.

    `user_alias` must expose the name columns and collection_table;
    `position_alias` the joined tbl_position row. Used for both the collector on
    a payment and the agent a member is booked under, so the two always agree.
    """
    u, p = user_alias, position_alias
    return f"""
            CASE
                WHEN COALESCE({u}.collection_table, '') <> ''
                 AND COALESCE({p}.cpost_name, '') <> 'Sales Agent'
                 AND COALESCE({p}.cpost_name, '') NOT LIKE 'Collector%%'
                THEN {u}.collection_table
                ELSE CONCAT(
                    COALESCE({u}.first_name, ''),
                    CASE WHEN COALESCE({u}.middle_name, '') <> '' THEN ' ' || {u}.middle_name ELSE '' END,
                    ' ',
                    COALESCE({u}.last_name, ''),
                    CASE WHEN COALESCE({u}.suffix, '') <> '' THEN ' ' || {u}.suffix ELSE '' END
                )
            END"""


_COLLECTOR_LABEL_SQL = _person_label_sql("ecu", "epo")

# The same rule for the agent a member is booked under, where the member query
# joins the user as "a" and their position as "ap".
_AGENT_LABEL_SQL = _person_label_sql("a", "ap")

# New payments store the recording user in collector_user_id; legacy rows carry
# it in c.id, which is also a user id. One join resolves whichever applies.
_COLLECTOR_LABEL_JOIN = """
        LEFT JOIN "user" ecu ON ecu.id = COALESCE(c.collector_user_id, c.id)
        LEFT JOIN tbl_position epo ON epo.npost_id = ecu.npost_id"""


def _resolve_collector_id(conn, collector_id: Optional[int]) -> int:
    """Resolve who a payment belongs to.

    This used to fall back to `SELECT id FROM "user" ORDER BY id ASC LIMIT 1` --
    the lowest user id in the table, an arbitrary person with no connection to
    whoever was signed in. Every payment saved without an explicit collector was
    therefore credited to that one account. Callers now pass the signed-in user,
    and an unresolvable collector is an error rather than a silent misattribution.
    """
    if collector_id is not None:
        return int(collector_id)

    raise HTTPException(
        status_code=401,
        detail="Sign in again - the payment could not be attributed to a collector.",
    )


def _require_row(row, what: str):
    """Return `row`, or raise a clean 404 when a write matched nothing.

    An UPDATE ... RETURNING whose WHERE matches no row yields None. Subscripting
    that None raised a TypeError, which reached the browser as an opaque 500 --
    so a record deleted or renamed in another tab looked like the app was broken
    rather than saying what happened.
    """
    if not row:
        raise HTTPException(
            status_code=404,
            detail=f"{what} not found - it may have been changed or removed by someone else. Reload and try again.",
        )
    return row


# tbl_collection.ccol_or_number is VARCHAR(10). Anything longer used to fail
# deep in the database, so both the create and update paths check it up front.
OR_NUMBER_MAX_LENGTH = 10


def _next_serial(cur, table: str, column: str, prefix: str, width: int = 5) -> str:
    """Generate the next human-facing serial for `column`, e.g. PO-2026-00001.

    Finds the highest existing value that shares `prefix`, reads the numeric part
    that follows the prefix, and returns prefix + zero-padded (max + 1). The first
    value for a prefix is therefore <prefix>00001. Runs inside the caller's
    transaction, so sequential inserts (incl. bulk import) number correctly.
    """
    import re

    cur.execute(
        f"SELECT {column} AS v FROM {table} WHERE {column} LIKE %s ORDER BY {column} DESC LIMIT 1",
        (prefix + "%",),
    )
    row = cur.fetchone()
    last = 0
    if row:
        value = row["v"] if isinstance(row, dict) else row[0]
        if value:
            match = re.search(r"(\d+)\s*$", str(value)[len(prefix):])
            if match:
                last = int(match.group(1))
    return f"{prefix}{str(last + 1).zfill(width)}"


def _resolve_recording_user_id(conn, recorded_by: Optional[int]) -> int:
    """Who is credited with creating a record. Same rule as the collector: it
    comes from the session, and an unresolvable user is an error. The old
    fallback to the lowest user id quietly credited every such record to one
    arbitrary account.
    """
    if recorded_by is not None:
        return int(recorded_by)

    raise HTTPException(
        status_code=401,
        detail="Sign in again - this record could not be attributed to a user.",
    )


def _member_collection_context(conn, member_id: int, nmp_id: Optional[int] = None):
    with conn.cursor(row_factory=dict_row) as cur:
        if nmp_id is not None:
            # Balance/commission scoped to the specific package being paid.
            cur.execute(
                """
                SELECT
                    m.nmem_id,
                    COALESCE(p.cpackage_name, '') AS package_name,
                    COALESCE(p.npackage_price, 0) AS package_price,
                    COALESCE(NULLIF(substring(COALESCE(m.ncommission, '') from '[-+]?[0-9]*\\.?[0-9]+'), ''), '0')::numeric AS commission_rate,
                    COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE nmp_id = %s), 0) AS total_paid_before
                FROM tbl_member_package mp
                JOIN tbl_member m ON m.nmem_id = mp.nmem_id
                LEFT JOIN tbl_package p ON p.npackage_id = mp.npackage_id
                WHERE mp.nmp_id = %s
                LIMIT 1
                """,
                (nmp_id, nmp_id),
            )
        else:
            cur.execute(
                """
                SELECT
                    m.nmem_id,
                    COALESCE(p.cpackage_name, '') AS package_name,
                    COALESCE(p.npackage_price, 0) AS package_price,
                    COALESCE(NULLIF(substring(COALESCE(m.ncommission, '') from '[-+]?[0-9]*\\.?[0-9]+'), ''), '0')::numeric AS commission_rate,
                    COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE nmem_id = m.nmem_id), 0) AS total_paid_before
                FROM tbl_member m
                LEFT JOIN tbl_package p ON p.npackage_id = m.npackage_id
                WHERE m.nmem_id = %s
                LIMIT 1
                """,
                (member_id,),
            )
        row = cur.fetchone()

    if not row:
        raise HTTPException(status_code=404, detail="Member not found")

    package_price = _coerce_float(row["package_price"])
    commission_rate = _coerce_float(row["commission_rate"])
    total_paid_before = _coerce_float(row["total_paid_before"])

    return {
        "package_name": row["package_name"],
        "package_price": package_price,
        "commission_rate": commission_rate,
        "total_paid_before": total_paid_before,
        "commission_target": package_price * commission_rate,
    }


def _derive_collection_flags(context: dict, payment_amount: float, commission_status: Optional[str] = None, received_status: Optional[str] = None):
    total_paid_after = context["total_paid_before"] + _coerce_float(payment_amount)

    if commission_status is None:
        commission_status = "No" if total_paid_after >= context["commission_target"] else "Yes"

    if received_status is None:
        # Correct spelling on new writes. Readers anchor on the "Not" prefix so
        # they handle the legacy 'Recieved' rows too.
        received_status = "Received" if total_paid_after >= context["package_price"] else "Not Received"

    return commission_status, received_status, total_paid_after


def _claim_select_sql(table_name: str) -> str:
    return f"""
        SELECT
            c.nclaims_id,
            c.claimsnumber,
            c.cseries_number,
            c.cmembers_pin,
            CONCAT(
                COALESCE(c.cmembers_name, ''),
                CASE WHEN COALESCE(c.cmembers_mname, '') <> '' THEN ' ' || c.cmembers_mname ELSE '' END,
                ' ',
                COALESCE(c.cmembers_lname, '')
            ) AS member_name,
            CONCAT(
                COALESCE(c.cpatients_name, ''),
                CASE WHEN COALESCE(c.cpatients_mname, '') <> '' THEN ' ' || c.cpatients_mname ELSE '' END,
                ' ',
                COALESCE(c.cpatients_lname, '')
            ) AS patient_name,
            COALESCE(h.chospital_name, c.chospital_pmcc_no) AS hospital_name,
            to_char(c.ddate_admission, 'YYYY-MM-DD') AS ddate_admission,
            to_char(c.ddate_discharge, 'YYYY-MM-DD') AS ddate_discharge,
            COALESCE(c.cillness_code, '') AS cillness_code,
            COALESCE(c.ndenial_code, '') AS ndenial_code,
            COALESCE(c.cclaims_type, '') AS cclaims_type,
            COALESCE(c.cstatus, '') AS cstatus,
            COALESCE(c.crc_remarks, '') AS crc_remarks,
            to_char(c.ddate_bas_received, 'YYYY-MM-DD') AS ddate_bas_received,
            to_char(c.ddate_crc_receive, 'YYYY-MM-DD') AS ddate_crc_receive,
            to_char(c.ddate_order_generation, 'YYYY-MM-DD') AS ddate_order_generation,
            c.chitp_partner,
            c.ccase_number,
            c.endorsed_by,
            NULLIF(TRIM(CONCAT_WS(' ', eb.first_name, eb.middle_name, eb.last_name, eb.suffix)), '') AS endorsed_by_name
        FROM {table_name} c
        LEFT JOIN tbl_hospital h ON h.chospital_pmcc_no = c.chospital_pmcc_no
        LEFT JOIN "user" eb ON eb.id = c.endorsed_by
    """


def _claim_row_to_summary(row):
    if not row:
        return None
    return {
        "nclaims_id": row["nclaims_id"],
        "claimsnumber": row["claimsnumber"],
        "series_number": row["cseries_number"],
        "member_name": row["member_name"],
        "patient_name": row["patient_name"],
        "hospital_name": row["hospital_name"],
        "admission_date": row["ddate_admission"],
        "discharge_date": row["ddate_discharge"],
        "illness_code": row["cillness_code"],
        "denial_code": row["ndenial_code"],
        "claim_type": row["cclaims_type"],
        "status": row["cstatus"],
        "remarks": row["crc_remarks"],
        "bas_received": row["ddate_bas_received"],
        "crc_receive": row["ddate_crc_receive"],
        "order_generation": row["ddate_order_generation"],
        "hitp_partner": row["chitp_partner"],
        "case_number": row["ccase_number"],
        "endorsed_by": row.get("endorsed_by"),
        "endorsed_by_name": row.get("endorsed_by_name"),
    }


def _beneficiary_row_to_summary(row):
    return {
        "nbeneficiaries_id": row["nbeneficiaries_id"],
        "nmem_id": row["nmem_id"],
        "member_name": row["member_name"],
        "member_gender": row.get("member_gender"),
        "member_status": row.get("member_status"),
        "cben_fname": row["cben_fname"],
        "cben_mname": row["cben_mname"],
        "cben_clname": row["cben_clname"],
        "cben_suffix": row["cben_suffix"],
        "cben_age": row["cben_age"],
        "cben_ageindicator": row["cben_ageindicator"],
        "cben_relationship": row["cben_relationship"],
        "cben_contact": row["cben_contact"],
    }


def _package_row_to_summary(row):
    if not row:
        return None

    return {
        "npackage_id": row["npackage_id"],
        "cpackage_name": row["cpackage_name"],
        "npackage_price": _coerce_float(row["npackage_price"]),
        "cpackage_monthly_amount": _coerce_float(row["cpackage_monthly_amount"]),
        "cpackage_quarterly_amount": _coerce_float(row["cpackage_quarterly_amount"]),
        "cpackage_annual_amount": _coerce_float(row["cpackage_annual_amount"]),
        "cpackage_other_description": row.get("cpackage_other_description"),
        "cpackage_inclusions": row.get("cpackage_inclusions"),
        "cpackage_pic": row.get("cpackage_pic"),
        "cpackage_free": row.get("cpackage_free"),
        "inclusion_count": row.get("inclusion_count", 0),
        "categories": row.get("categories", ""),
    }


def _package_inclusion_row_to_summary(row):
    return {
        "ninclusion_id": row["ninclusion_id"],
        "npackage_id": row["npackage_id"],
        "cinclusion_category": row["cinclusion_category"],
        "cinclusion_benefits": row["cinclusion_benefits"],
    }


MASTER_DATA_CONFIG = {
    "positions": {
        "title": "Positions",
        "table": "tbl_position",
        "pk": "npost_id",
        "display_field": "cpost_name",
        "search_fields": ["cpost_name", "cpos_code"],
        "fields": [
            {"name": "cpost_name", "label": "Position Name", "type": "text"},
            {"name": "cpos_code", "label": "Code", "type": "text"},
        ],
        "columns": ["npost_id", "cpost_name", "cpos_code"],
    },
    "sections": {
        "title": "Sections",
        "table": "tbl_section",
        "pk": "nsection_id",
        "display_field": "cbranch_name",
        "search_fields": ["cbranch_name", "cbranch_address", "ctel_number", "ctype", "cabrev"],
        "fields": [
            {"name": "cbranch_name", "label": "Branch Name", "type": "text"},
            {"name": "cbranch_address", "label": "Address", "type": "textarea"},
            {"name": "ctel_number", "label": "Contact Number", "type": "text"},
            {"name": "ctype", "label": "Type", "type": "text"},
            {"name": "cabrev", "label": "Abbreviation", "type": "text"},
        ],
        "columns": ["nsection_id", "cbranch_name", "cbranch_address", "ctel_number", "ctype", "cabrev"],
    },
    "memory": {
        "title": "Memory",
        "table": "tbl_memory",
        "pk": "nhdd_id",
        "display_field": "cmemory_allocated",
        "search_fields": ["cmemory_allocated", "id"],
        "fields": [
            {"name": "id", "label": "User ID", "type": "number"},
            {"name": "cmemory_allocated", "label": "HDD Memory", "type": "text"},
        ],
        "columns": ["nhdd_id", "id", "cmemory_allocated"],
    },
    "records": {
        "title": "Records",
        "table": "tbl_records",
        "pk": "n_id",
        "display_field": "c_filename",
        "search_fields": ["c_doctype", "c_filename", "c_path", "cunique_no", "c_description", "c_accessibility", "c_username", "c_filetype"],
        "fields": [
            {"name": "n_user_id", "label": "User ID", "type": "number"},
            {"name": "c_doctype", "label": "Document Type", "type": "text"},
            {"name": "c_filename", "label": "Filename", "type": "text"},
            {"name": "c_path", "label": "File Path", "type": "textarea"},
            {"name": "cunique_no", "label": "Document No", "type": "text"},
            {"name": "c_description", "label": "Description", "type": "textarea"},
            {"name": "t_timeuploaded", "label": "Time Uploaded", "type": "text"},
            {"name": "c_filesize", "label": "File Size", "type": "text"},
            {"name": "c_filetype", "label": "File Type", "type": "text"},
            {"name": "d_dateuploaded", "label": "Date Uploaded", "type": "date"},
            {"name": "d_date_released", "label": "Date Released", "type": "date"},
            {"name": "c_accessibility", "label": "Accessibility", "type": "text"},
            {"name": "c_username", "label": "User", "type": "text"},
        ],
        "columns": ["n_id", "c_doctype", "c_filename", "n_user_id", "cunique_no", "c_description", "d_dateuploaded", "d_date_released", "c_accessibility"],
    },
}


def _master_data_config(entity: str):
    config = MASTER_DATA_CONFIG.get(entity)
    if not config:
        raise HTTPException(status_code=404, detail="Master data entity not found")
    return config


def _master_data_field_payload(config: dict, payload: dict):
    fields = {}
    for field in config["fields"]:
        field_name = field["name"]
        if field_name in payload:
            raw_value = payload[field_name]
            if field["type"] == "number":
                fields[field_name] = _coerce_int(raw_value)
            elif field["type"] == "date":
                fields[field_name] = _resolve_date_text(raw_value, field_name)
            else:
                fields[field_name] = raw_value
    return fields


def _master_data_select_sql(config: dict, q: str, limit: int, offset: int = 0):
    filters = []
    params = []

    if q.strip():
        like_query = f"%{q.strip()}%"
        for field_name in config["search_fields"]:
            filters.append(f"COALESCE(CAST({field_name} AS TEXT), '') ILIKE %s")
            params.append(like_query)

    where_clause = f"WHERE {' OR '.join(filters)}" if filters else ""
    sql = f"SELECT * FROM {config['table']} {where_clause} ORDER BY {config['pk']} DESC LIMIT %s OFFSET %s"
    return sql, (*params, limit, offset)


def _master_data_summary_count(config: dict):
    return fetch_one(f"SELECT COUNT(*) AS total_rows FROM {config['table']}") or {"total_rows": 0}


def get_db_url() -> str:
    url = os.getenv("DATABASE_URL")
    if not url:
        raise RuntimeError(
            "DATABASE_URL is not set. Copy backend/.env.example to backend/.env and "
            "fill in your database connection string (no secrets are stored in source)."
        )
    return url


def fetch_one(query: str, params: tuple = ()):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(query, params)
            return cur.fetchone()


def fetch_all(query: str, params: tuple = ()):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(query, params)
            return cur.fetchall()


def get_member_profile(member_id: int):
    profile = fetch_one(
        """
        SELECT
            m.nmem_id,
            m.cmem_fname,
            m.cmem_mname,
            m.cmem_lname,
            m.cmem_suffix,
            m.cmem_gender,
            m.cmem_civilstatus,
            to_char(m.dmem_birhdate, 'YYYY-MM-DD') AS dmem_birhdate,
            to_char(m.dmem_dateofmembership, 'YYYY-MM-DD') AS dmem_dateofmembership,
            to_char(m.dmem_daterecorded, 'YYYY-MM-DD') AS dmem_daterecorded,
            m.cmem_placeofbirth,
            m.cmem_contactnumber1,
            m.cmem_contactnumber2,
            m.cmem_height,
            m.cmem_weight,
            m.ccitizenship,
            m.cbloodtype,
            m.cgsis_no,
            m.cpagibig_no,
            m.cphilhealth_no,
            m.csss_no,
            m.ctin_no,
            m.cmem_houseblocknumber,
            m.cmem_street,
            m.cmem_sub_village,
            m.cmem_brgy,
            m.cmem_city,
            m.cmem_province,
            m.cmem_zipcode,
            m.cmem_status,
            COALESCE(m.cmem_membership_type, 'old') AS cmem_membership_type,
            COALESCE(m.cmem_series_no, '') AS cmem_series_no,
            COALESCE(m.cmem_approval_status, 'Approved') AS approval_status,
            to_char(m.dmem_approved_at, 'YYYY-MM-DD') AS approved_at,
            -- Derived, never stored: a stored age is wrong the day after it is written.
            CASE WHEN m.dmem_birhdate IS NOT NULL
                 THEN date_part('year', age(m.dmem_birhdate))::int END AS age,
            m.isrecieved,
            m.ncommission,
            m.npackage_id,
            m.cmem_mode_payment,
            to_char(m.dstatus_date, 'YYYY-MM-DD') AS dstatus_date,
            to_char(m.mem_pds_last_edited, 'YYYY-MM-DD') AS mem_pds_last_edited,
            (m.mem_pds_last_edited IS NOT NULL AND m.mem_pds_last_edited > now() - interval '1 month') AS pds_locked,
            to_char(m.mem_pds_last_edited + interval '1 month', 'YYYY-MM-DD') AS pds_next_edit_date,
            p.cpackage_name,
            p.npackage_price,
            -- The agent this member is booked under. tbl_member.id is a user id
            -- (FK to "user"), which is how the legacy system tracked whose
            -- incentive/commission a member counts towards.
            m.id AS agent_user_id,
            TRIM(CONCAT(COALESCE(a.first_name,''),
                        CASE WHEN COALESCE(a.middle_name,'')<>'' THEN ' '||a.middle_name ELSE '' END,
                        ' ', COALESCE(a.last_name,''))) AS agent_name,
            -- Office staff are shown by their collection table rather than by
            -- name, matching how a payment's collector is labelled.
            TRIM(""" + _AGENT_LABEL_SQL + """) AS agent_label,
            COALESCE(ap.cpost_name,'') AS agent_position
        FROM tbl_member m
        LEFT JOIN tbl_package p ON p.npackage_id = m.npackage_id
        LEFT JOIN "user" a ON a.id = m.id
        LEFT JOIN tbl_position ap ON ap.npost_id = a.npost_id
        WHERE m.nmem_id = %s
        LIMIT 1
        """,
        (member_id,),
    )

    if not profile:
        raise HTTPException(status_code=404, detail="Member not found")

    return profile


def get_pds_payload(member_id: int):
    profile = fetch_one(
        """
        SELECT
            e.emp_id,
            e.nuser_id,
            e.first_name,
            e.middle_name,
            e.last_name,
            e.suffix,
            to_char(e.birthdate, 'YYYY-MM-DD') AS birthdate,
            e.status,
            COALESCE(e.ccivil_status, '') AS ccivil_status,
            e.cgender,
            e.ccitizenship,
            e.cdual_citizenship,
            e.cplaceofbirth,
            e.cheight,
            e.cweight,
            e.cbloodtype,
            e.cgsis_no,
            e.cpagibig_no,
            e.cphilhealth_no,
            e.csss_no,
            e.ctin_no,
            e.cmobile_no,
            e.ctelephone_no,
            e.resident_houseblocklotno,
            e.cresident_street,
            e.resident_sub_villagge,
            e.resident_brgy,
            e.resident_city,
            e.resident_province,
            e.permanent_house_block_lot_no,
            e.permanent_street,
            e.permanent_sub_village,
            e.permanent_brgy,
            e.permanent_city,
            e.permanent_province,
            e.cresidential_zipcode,
            e.cpermanent_zipcode,
            COALESCE(u.cemployment_status, e.status) AS cemployment_status,
            e.idnumber,
            u.cuser_pic
        FROM tbl_employee e
        LEFT JOIN "user" u ON u.id = e.nuser_id
        WHERE e.nuser_id = %s OR e.emp_id = %s
        -- emp_id and nuser_id share an overlapping integer range (e.g. emp_id 553
        -- belongs to a different person than nuser_id 553), so a plain OR is
        -- ambiguous. Prefer the nuser_id (stable user identity) match first.
        ORDER BY (e.nuser_id = %s) DESC, e.emp_id DESC
        LIMIT 1
        """,
        (member_id, member_id, member_id),
    )

    if not profile:
        raise HTTPException(status_code=404, detail="PDS profile not found")

    related_id = profile.get("nuser_id") or profile.get("emp_id")

    return {
        "profile": profile,
        "related_id": related_id,
        "familyBackground": fetch_all(
            """
             SELECT crelationship, csurname, cfname, cmname, csuffix, coccupation,
                 cemployer_busines_name, cbusiness_address, ctelephone_number,
                 to_char(dbirthdate, 'YYYY-MM-DD') AS dbirthdate
            FROM tbl_family_background
            WHERE id = %s
            ORDER BY nfamily_id ASC
            """,
            (related_id,),
        ),
        "education": fetch_all(
            """
             SELECT clevel_name, cschool_name, ceducation_degree,
                 COALESCE(to_char(dfrom, 'YYYY-MM-DD'), '') AS dfrom,
                 COALESCE(to_char(dto, 'YYYY-MM-DD'), '') AS dto,
                 nyear_graduated, chonor_received, nunit_earn
            FROM tbl_education
            WHERE id = %s
            ORDER BY neduc_id ASC
            """,
            (related_id,),
        ),
        "eligibility": fetch_all(
            """
             SELECT celigibility, nrating,
                 COALESCE(to_char(ddate_exam, 'YYYY-MM-DD'), '') AS ddate_exam,
                 cplace_exam, clicense_no,
                 COALESCE(to_char(clicense_datevalidity, 'YYYY-MM-DD'), '') AS clicense_datevalidity
            FROM tbl_eligibility
            WHERE id = %s
            ORDER BY neligibility_no ASC
            """,
            (related_id,),
        ),
        "workExperience": fetch_all(
            """
             SELECT COALESCE(to_char(ddate_from, 'YYYY-MM-DD'), '') AS ddate_from,
                 COALESCE(to_char(ddate_to, 'YYYY-MM-DD'), '') AS ddate_to,
                 cposition_title, compony_name, nmonthly_salary,
                   csalary_grade, cstatus_appointment, cisgoverment_service
            FROM tbl_workexperience
            WHERE id = %s
            ORDER BY nwork_id ASC
            """,
            (related_id,),
        ),
        "voluntaryWork": fetch_all(
            """
             SELECT corganization_address,
                 COALESCE(to_char(dorg_datefrom, 'YYYY-MM-DD'), '') AS dorg_datefrom,
                 COALESCE(to_char(dorg_dateto, 'YYYY-MM-DD'), '') AS dorg_dateto,
                 norg_numhours, corg_position
            FROM tbl_volunter
            WHERE id = %s
            ORDER BY nvolunter_id ASC
            """,
            (related_id,),
        ),
        "training": fetch_all(
            """
             SELECT ctraining_description,
                 COALESCE(to_char(dtraining_datefrom, 'YYYY-MM-DD'), '') AS dtraining_datefrom,
                 COALESCE(to_char(dtraining_dateto, 'YYYY-MM-DD'), '') AS dtraining_dateto,
                   ctraining_numberhours, ctraining_type, ctraining_conducted
            FROM tbl_training
            WHERE id = %s
            ORDER BY ntraining_id ASC
            """,
            (related_id,),
        ),
        "otherInfo": fetch_all(
            """
            SELECT cspecialskills, cnonacademic, corganization
            FROM tbl_otherinfo
            WHERE id = %s
            ORDER BY notherid ASC
            """,
            (related_id,),
        ),
        "references": fetch_all(
            """
            SELECT crefname, crefmname, creflname, csuffix, caddress, ccontact_number
            FROM tbl_characterref
            WHERE id = %s
            ORDER BY nrefid ASC
            """,
            (related_id,),
        ),
        "governmentIssuedId": fetch_one(
            """
            SELECT cgov_issued_iddesc, cgov_idnumber, dpalce_issuance
            FROM tbl_govissuedid
            WHERE id = %s
            ORDER BY nissued_id DESC
            LIMIT 1
            """,
            (related_id,),
        ),
        "otherUserDetails": fetch_one(
            """
            SELECT cthirddegree, cthirddegreedetails, cfourthdegree, cfourthdegreedetails,
                   cadminoffense, cadminoffensedetails, cchargedbycourt, cchargedbytribunal,
                   cchargedbytribunaldetails, cbeenseparated, cbeenseparateddetails,
                   cbeencandidate, cbeencandidatedetails, cresignbeforelection,
                   cresignbeforelectiondetails, cbeenimmigrant, cbeenimmigrantdetails,
                   cindigenousgroup, cindigenousgroupdetails, cpwd, cpwddetails,
                                     csoloparent, csoloparentdetails, "cchargedbycourtdetailsCasestatus",
                                     COALESCE(to_char(cchargedbycourtdetailsdatefile, 'YYYY-MM-DD'), '') AS cchargedbycourtdetailsdatefile
            FROM tbl_otheruserdetails
            WHERE id = %s
            ORDER BY notherinfo_id DESC
            LIMIT 1
            """,
            (related_id,),
        ),
    }

@app.get("/health", response_model=HealthResponse)
async def health():
    try:
        with psycopg.connect(get_db_url()) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT current_database()")
        return {"status": "ok", "database": "connected"}
    except Exception as exc:
        return {"status": "degraded", "database": str(exc)}


def _extract_token(request: Request) -> Optional[str]:
    auth_header = request.headers.get("authorization")
    if auth_header and auth_header.lower().startswith("bearer "):
        candidate = auth_header[7:].strip()
        if candidate:
            return candidate
    token_param = request.query_params.get("token")
    return token_param.strip() if token_param else None


def _employee_for_token(token: Optional[str]) -> Optional[dict]:
    if not token:
        return None
    # Disabled accounts (status not '10'/blank) can never authenticate, so an
    # admin disabling someone takes effect immediately for any lingering token.
    return fetch_one(
        '''SELECT id, username FROM "user"
           WHERE auth_key = %s AND COALESCE(NULLIF(status, ''), '10') = '10' LIMIT 1''',
        (token,),
    )


# The working collector role: full Sales Agent write access, but WITHOUT an
# agent's read scoping, so they can also collect on any member's account.
# Neither stock role covers this alone -- an agent only sees their own records,
# and the legacy "Collector I" cannot register members.
#
# Named simply "Collector" because that is the job title the office uses. The
# legacy restricted position is "Collector I", so the two are told apart by an
# EXACT match on "collector" below; anything else beginning with "collector"
# (i.e. Collector I) keeps the old payment-only behaviour.
AGENT_COLLECTOR_POSITION = "Collector"

# The job title that makes an account an Agent. Assigning the Agent role writes
# this into tbl_position, which is what _derive_role reads back.
AGENT_POSITION = "Sales Agent"


def _derive_role(position: Optional[str], is_admin: bool) -> str:
    """The single source of truth for an employee account's access role.
    Admin > Collector (full) > Agent (Sales Agent) > Collector I > Employee."""
    pos = (position or "").strip().lower()
    if is_admin:
        return "admin"
    if pos == AGENT_COLLECTOR_POSITION.lower():      # exact "collector"
        return "agent_collector"
    if pos == AGENT_POSITION.lower():
        return "agent"
    if pos.startswith("collector"):                   # "Collector I" etc.
        return "collector"
    return "employee"


def _caller_identity(request: Request) -> Optional[dict]:
    """Resolve the calling user from the request token to {id, role} for
    read-side (GET) access scoping. Returns None for anonymous callers."""
    row = fetch_one(
        '''SELECT u.id, po.cpost_name AS position
           FROM "user" u LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
           WHERE u.auth_key = %s AND COALESCE(NULLIF(u.status, ''), '10') = '10' LIMIT 1''',
        (_extract_token(request),),
    )
    if not row:
        return None
    permissions = get_user_permissions(int(row["id"]))
    role = _derive_role(row.get("position"), "Admin" in permissions)
    return {"id": int(row["id"]), "role": role}


def _agent_owner_id(request: Request) -> Optional[int]:
    """If the caller is a Sales Agent, return their user id so queries can be
    scoped to records they own (recruited members / collected payments).
    Returns None for admin/employee (who see everything) and anonymous.

    Deliberately excludes 'agent_collector': that role also collects on other
    people's accounts, so scoping it to its own records would hide the members
    it needs to serve."""
    caller = _caller_identity(request)
    return caller["id"] if caller and caller["role"] == "agent" else None


def _member_id_from_token(request: Request) -> Optional[int]:
    """Resolve the signed-in member from their session token. Tokens are random,
    server-stored values (member_session table) — not the old guessable `mem-<id>`
    format — so they cannot be forged by knowing a member id."""
    token = _extract_token(request)
    if not token:
        return None
    row = fetch_one("SELECT nmem_id FROM member_session WHERE token = %s LIMIT 1", (token,))
    return int(row["nmem_id"]) if row and row.get("nmem_id") is not None else None


def _assert_member_access(request: Request, member_id: int) -> None:
    """Scope member-facing records to the caller. A valid session is REQUIRED —
    anonymous callers are rejected so member data isn't publicly readable once the
    API is exposed over the internet.
      • A signed-in member (portal) may only ever access their OWN record.
      • An agent may only view members they recruited (tbl_member.id = their user id).
      • Employees/admins are unrestricted."""
    own = _member_id_from_token(request)
    if own is not None:
        if own != member_id:
            raise HTTPException(status_code=403, detail="You can only view your own record")
        return

    caller = _caller_identity(request)
    if caller is None:
        # Not a member, agent, or employee — no valid credentials.
        raise HTTPException(status_code=401, detail="Authentication required")
    if caller["role"] == "agent":
        row = fetch_one("SELECT id FROM tbl_member WHERE nmem_id = %s LIMIT 1", (member_id,))
        if not row or int(row.get("id") or 0) != caller["id"]:
            raise HTTPException(status_code=403, detail="You can only view your own members")
    # admin / regular employee -> unrestricted


def get_user_permissions(user_id: int) -> set:
    """Resolve a user's effective RBAC permissions from the legacy auth_* tables.

    Effective set = items assigned directly in auth_assignment, plus the transitive
    children of any assigned item in auth_item_child (e.g. the Admin role expands to
    every permission it contains).
    """
    assigned = fetch_all(
        "SELECT item_name FROM auth_assignment WHERE user_id = %s",
        (user_id,),
    )
    effective = {row["item_name"] for row in assigned}

    child_rows = fetch_all("SELECT parent, child FROM auth_item_child")
    children_of = {}
    for row in child_rows:
        children_of.setdefault(row["parent"], []).append(row["child"])

    # Transitive closure (hierarchy is shallow but this is safe for any depth).
    stack = list(effective)
    while stack:
        current = stack.pop()
        for child in children_of.get(current, []):
            if child not in effective:
                effective.add(child)
                stack.append(child)

    return effective


def _required_permission(method: str, path: str) -> Optional[str]:
    """Map a mutating request to the legacy permission it requires, or None for
    actions that only need an authenticated employee (no legacy permission existed)."""
    if method == "POST" and path == "/api/members":
        return "Add Member"
    if method in ("PUT", "PATCH") and path.startswith("/api/members/"):
        return "Update Member"
    if method == "DELETE" and path.startswith("/api/members/"):
        return "Delete Member"

    if method == "POST" and path == "/api/collections":
        return "Add Payment"
    if method == "DELETE" and path.startswith("/api/collections/"):
        return "Delete Payment"
    if method in ("PUT", "PATCH") and path.startswith("/api/collections/"):
        return "Update Payment"

    if method == "POST" and path.endswith("/inclusions"):
        return "Add Package Inclusion"
    if method in ("PUT", "PATCH") and path.startswith("/api/inclusions/"):
        return "Update Package Inclusion"
    if method == "POST" and path == "/api/packages":
        return "Add Package"
    if method in ("PUT", "PATCH") and path.startswith("/api/packages/"):
        return "Update Package"

    # No permission gate on the PDS: it is your own personal data sheet, the
    # same self-service category as changing your own password. Every /api/pds
    # write already calls _assert_pds_access / _assert_pds_row_access, which
    # allow only your own sheet (admins excepted) -- that ownership check is the
    # real boundary. Requiring the granted "PDS" item on top of it meant most
    # staff could not edit their own Section I at all.

    # Enabling/disabling an account is grantable rather than admin-only, so the
    # office can suspend a departing employee's login themselves.
    if method in ("PUT", "PATCH") and path.startswith("/api/admin/users/") and path.endswith("/status"):
        return ACCOUNT_STATUS_PERMISSION

    if method == "POST" and path == "/api/employees":
        return "Register User"
    if method in ("PUT", "PATCH") and path.startswith("/api/employees/"):
        return "Update User Account"
    if method == "DELETE" and path.startswith("/api/employees/"):
        return "Delete User Account"

    # Master-data branches map to the legacy Branch permissions.
    if path.startswith("/api/master-data/branches"):
        if method == "POST":
            return "Add Branch"
        if method in ("PUT", "PATCH"):
            return "Update Branch"
        if method == "DELETE":
            return "Delete Branch"

    # Claims, beneficiaries, and other master-data had no legacy permission item;
    # an authenticated employee is sufficient.
    return None


# Paths that mutate data but should stay reachable without a session.
# Member self-service writes are NOT employee actions, so they bypass the
# employee-auth middleware and instead verify the caller's own `mem-` token.
_AUTH_EXEMPT_PREFIXES = ("/api/auth/", "/api/member/self/")

# Readable without a session: only the sign-in endpoints themselves, which have
# to be reachable before anyone has a token. Everything else under /api requires
# an employee or member session.
_READ_AUTH_EXEMPT_PREFIXES = ("/api/auth/", "/api/public/")

# Suspending or restoring someone's login. Registered in auth_item at startup by
# _ensure_account_status_permission, so it can be granted like any legacy
# permission instead of being hardcoded to admin.
ACCOUNT_STATUS_PERMISSION = "Disable User Account"

# Agents and collectors are read-only for shared records. They can view members,
# payments, packages, claims, and beneficiaries, but create/update/delete work
# belongs to regular employees and administrators.
_AGENT_PERMISSIONS = set()
_COLLECTOR_PERMISSIONS = set()

# Self-service writes any staff member may do regardless of role — managing their
# own account, their own notifications, and their own Personal Data Sheet.
# Excluded from both the collector write lock and the field-role delete lock.
# The PDS routes are safe here because _assert_pds_access / _assert_pds_row_access
# already confine a non-admin to their own record; without this a Collector could
# open "My Account" but never save it.
_SELF_SERVICE_PREFIXES = ("/api/account/", "/api/staff/notifications", "/api/pds/")

# Field roles never delete shared records. Deleting a member, payment, package,
# claim or purchase order is irreversible and stays with regular employees and
# admins. This is enforced by role rather than by the permission map because
# most DELETE routes carry no legacy permission at all -- `required` comes back
# None for them and the check below would otherwise wave them through.
_NO_DELETE_ROLES = {"agent", "agent_collector", "collector"}

# The complete set of writes a field role may make. Everything else is refused.
#
# This is an ALLOWLIST rather than a list of bans: most routes carry no legacy
# permission at all, so a blocklist silently lets each new endpoint through.
_AGENT_WRITE_ROUTES = ()
_COLLECTOR_WRITE_ROUTES = ()


def _field_role_write_block(role: str, method: str, path: str) -> Optional[str]:
    """Why a field role (agent/collector) may not make this write, or None if it
    may. Applies on top of the permission map, never instead of it."""
    if role not in _NO_DELETE_ROLES:
        return None
    if any(path.startswith(prefix) for prefix in _SELF_SERVICE_PREFIXES):
        return None  # own account, notifications and PDS stay open

    # Checked before the allowlist so these give their own reason rather than
    # the generic one: both are office decisions about field work.
    if path.endswith("/receive"):
        return "Your role cannot confirm a payment was received. Ask a regular employee or an administrator."
    if path.endswith("/status"):
        return "Your role cannot change a record's status. Ask a regular employee or an administrator."
    if path.endswith("/approval"):
        return "Your role cannot approve a member. A regular employee reviews what you enrol."

    allowed = _COLLECTOR_WRITE_ROUTES if role == "collector" else _AGENT_WRITE_ROUTES
    for verb, prefix in allowed:
        if method != verb:
            continue
        # An exact route ("/api/members") must not also match "/api/members/5",
        # while a prefix ending in "/" is meant to cover the id beneath it.
        if path == prefix or (prefix.endswith("/") and path.startswith(prefix)):
            return None

    if method == "DELETE":
        return "Your role cannot delete records. Ask a regular employee or an administrator."
    return "Your role is view-only. Ask a regular employee or an administrator to make this change."


# ---------------------------------------------------------------------------
# Activity log — a system-wide audit trail of every successful write action,
# powering the notification panel and the Master Data "Activity Logs" view.
# ---------------------------------------------------------------------------
def _ensure_activity_log_table():
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_activity_log (
                    nlog_id SERIAL PRIMARY KEY,
                    user_id INTEGER,
                    username VARCHAR(100),
                    role VARCHAR(20),
                    action VARCHAR(200),
                    method VARCHAR(10),
                    path VARCHAR(300),
                    status INTEGER,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_activity_log_id ON tbl_activity_log(nlog_id DESC)")
        conn.commit()


_ACTIVITY_RESOURCES = {
    "members": "member",
    "beneficiaries": "beneficiary",
    "collections": "payment",
    "packages": "package",
    "inclusions": "inclusion",
    "employees": "employee",
    "po": "purchase order",
    "claims": "claim",
    "certificates": "certificate",
    "pds": "PDS record",
    "plan-assignments": "plan assignment",
}
_ACTIVITY_VERBS = {"POST": "Created", "PUT": "Updated", "PATCH": "Updated", "DELETE": "Deleted"}


def _describe_activity(method: str, path: str) -> str:
    """Turn a write request into a human-friendly activity sentence."""
    clean = path.split("?")[0]
    parts = [p for p in clean.replace("/api/", "", 1).split("/") if p]
    if not parts:
        return f"{method} {path}"

    resource = parts[0]
    ident = next((p for p in reversed(parts[1:]) if p.isdigit()), None)
    tail = parts[-1]
    verb = _ACTIVITY_VERBS.get(method, method)

    # Nicer, specific phrasing for the notable flows.
    if resource == "collections":
        return "Recorded a payment" if method == "POST" else f"Updated payment {ident or ''}".strip()
    if resource == "claims" and tail == "import":
        return "Imported claims from CSV"
    if resource == "claims" and "crc" in parts:
        return f"Saved a CRC review{f' for claim #{ident}' if ident else ''}"
    if resource == "certificates":
        return "Issued a certificate"
    if resource == "members" and tail == "status":
        return f"Updated status of member #{ident}" if ident else "Updated a member's status"
    if resource == "po" and "items" in parts:
        return f"{verb} a purchase order line item"
    if resource == "master-data" and len(parts) >= 2:
        entity = parts[1].replace("-", " ")
        suffix = f" #{ident}" if ident and method != "POST" else ""
        return f"{verb} {entity} record{suffix}"

    label = _ACTIVITY_RESOURCES.get(resource, resource.replace("-", " "))
    if method == "POST":
        return f"{verb} a {label}"
    return f"{verb} {label} #{ident}" if ident else f"{verb} a {label}"


def _record_activity(user_id=None, username=None, role=None, method="", path="", status=200, action=None):
    """Best-effort insert of one activity row. Never raises to the caller."""
    try:
        label = action or _describe_activity(method, path)
        with psycopg.connect(get_db_url()) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO tbl_activity_log (user_id, username, role, action, method, path, status)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (user_id, username, role, label, method or None, (path or "").split("?")[0] or None, status),
                )
            conn.commit()
    except Exception as exc:  # pragma: no cover - logging must never break a request
        print(f"activity log warning: {exc}")


_APP_KEY_HEADER = "x-marmata-app-key"
# Reachable without the app key.
#   /health        — so Cloudflare and the Electron launcher can probe the service.
#                    Returns only {"status","database"}; no member data.
#   /api/public/   — the landing page's legality documents. These are published
#                    deliberately (permits are posted in the shop window), and an
#                    <img> tag cannot send a custom header, so a keyed image URL
#                    could never load. Nothing personal is served from here.
_PUBLIC_PATHS = ("/health",)
_KEY_EXEMPT_PREFIXES = ("/api/public/",)


def _looks_like_browser_navigation(request: Request) -> bool:
    """A person typing the domain into a browser sends an HTML-first Accept and no
    app key. The native shells always ask for JSON."""
    accept = request.headers.get("accept", "")
    return "text/html" in accept or "application/xhtml+xml" in accept


@app.middleware("http")
async def enforce_write_auth(request: Request, call_next):
    request.state.employee = None
    path = request.url.path

    # Reads need a session as well as writes. Without this, anyone holding the
    # app key -- which ships inside the desktop/Android build and can be read
    # out of an installed copy -- could pull member names, birthdates, payment
    # history and the activity log straight off the public domain without ever
    # logging in. Sign-in endpoints stay open so a session can be obtained.
    if request.method in ("GET", "HEAD") and path.startswith("/api/"):
        if not any(path.startswith(prefix) for prefix in _READ_AUTH_EXEMPT_PREFIXES):
            employee = _employee_for_token(_extract_token(request))
            if employee:
                # Reuse below for per-role scoping instead of looking it up twice.
                request.state.employee = employee
            elif _member_id_from_token(request) is None:
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Sign in to access this data"},
                    headers={"Access-Control-Allow-Origin": "*"},
                )

    if request.method in ("POST", "PUT", "PATCH", "DELETE") and path.startswith("/api/"):
        if not any(path.startswith(prefix) for prefix in _AUTH_EXEMPT_PREFIXES):
            employee = _employee_for_token(_extract_token(request))
            if not employee:
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Employee authentication required for this action"},
                    headers={"Access-Control-Allow-Origin": "*"},
                )

            permissions = get_user_permissions(int(employee["id"]))
            employee["permissions"] = sorted(permissions)
            employee["is_admin"] = "Admin" in permissions
            # Sales Agents and Collectors get the payment permissions implicitly
            # (their job is recording payments), even without an RBAC row.
            posrow = fetch_one(
                'SELECT po.cpost_name AS position FROM "user" u LEFT JOIN tbl_position po ON po.npost_id = u.npost_id WHERE u.id = %s',
                (employee["id"],),
            )
            employee["role"] = _derive_role(posrow.get("position") if posrow else None, employee["is_admin"])
            # An Agent/Collector carries agent write access. It is deliberately
            # NOT `is_collector`, so the payment-only lock below does not apply
            # and _agent_owner_id leaves their reads unscoped.
            is_agent = employee["role"] in ("agent", "agent_collector")
            is_collector = employee["role"] == "collector"
            request.state.employee = employee

            required = _required_permission(request.method, path)

            # Field roles never delete shared records, and never touch office
            # setup. Checked before the permission map because most DELETE
            # routes map to no permission at all and would otherwise pass.
            if not employee["is_admin"]:
                blocked = _field_role_write_block(employee["role"], request.method, path)
                if blocked:
                    return JSONResponse(
                        status_code=403,
                        content={"detail": blocked},
                        headers={"Access-Control-Allow-Origin": "*"},
                    )

            # Collectors are payment-only: deny every write that isn't a payment
            # action, including ones that normally need no explicit permission
            # (beneficiaries, claims, etc.), so their non-payment access stays
            # view-only. Self-service actions (own password / notifications) are
            # always allowed so they can still manage their own account.
            if (
                is_collector
                and required not in _COLLECTOR_PERMISSIONS
                and not any(path.startswith(p) for p in _SELF_SERVICE_PREFIXES)
            ):
                return JSONResponse(
                    status_code=403,
                    content={"detail": "Collectors may only record payments"},
                    headers={"Access-Control-Allow-Origin": "*"},
                )

            allowed = (
                employee["is_admin"]
                or (employee["role"] == "employee" and request.method == "DELETE" and path.startswith("/api/employees/"))
                or (required in permissions)
                or (is_agent and required in _AGENT_PERMISSIONS)
                or (is_collector and required in _COLLECTOR_PERMISSIONS)
            )
            if required and not allowed:
                return JSONResponse(
                    status_code=403,
                    content={"detail": f'Your account lacks the "{required}" permission'},
                    headers={"Access-Control-Allow-Origin": "*"},
                )

    response = await call_next(request)

    # Record every successful write transaction to the system activity log.
    if (
        request.method in ("POST", "PUT", "PATCH", "DELETE")
        and path.startswith("/api/")
        and not any(path.startswith(prefix) for prefix in _AUTH_EXEMPT_PREFIXES)
        and not path.startswith("/api/activity-log")
        and 200 <= response.status_code < 400
    ):
        emp = getattr(request.state, "employee", None) or {}
        _record_activity(
            user_id=emp.get("id"),
            username=emp.get("username"),
            role=emp.get("role"),
            method=request.method,
            path=path,
            status=response.status_code,
        )

    return response


# Registered LAST so it wraps every other middleware: Starlette runs the most
# recently added first, and this gate must reject browser traffic before any
# auth lookup or database work happens.
@app.middleware("http")
async def enforce_app_only(request: Request, call_next):
    """The domain answers the app, not the web (active when MARMATA_APP_ONLY=1)."""
    if not APP_ONLY_MODE:
        return await call_next(request)

    path = request.url.path

    # CORS preflight carries no custom headers by design — let CORSMiddleware
    # answer it, and rely on its origin allow-list to reject foreign pages.
    if request.method == "OPTIONS":
        return await call_next(request)

    def deny(status, detail):
        # No CORS headers on a denial: a browser must not be able to read it.
        return JSONResponse(status_code=status, content={"detail": detail})

    if path not in _PUBLIC_PATHS:
        # Nothing but the API exists here — no site, no docs, no static files.
        if not path.startswith("/api/"):
            return deny(404, "Not found")
        if _looks_like_browser_navigation(request):
            return deny(404, "Not found")
        if (
            APP_KEY
            and not any(path.startswith(p) for p in _KEY_EXEMPT_PREFIXES)
            and request.headers.get(_APP_KEY_HEADER, "") != APP_KEY
        ):
            return deny(403, "This API is reachable only from the MARMATA app")

    return await call_next(request)


@app.get("/api/activity-log")
async def activity_log(
    limit: int = Query(default=30, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    since_id: Optional[int] = Query(default=None),
    category: Optional[str] = Query(default=None),
):
    """Recent system activity for the notification panel and Master Data view.

    category='transaction' returns only data changes (used by the notification
    bell); 'auth' returns only sign-ins; omitted returns everything (the full
    audit trail shown in Master Data → Activity Logs)."""
    _ensure_activity_log_table()
    filters = []
    params: list = []
    if since_id is not None:
        filters.append("l.nlog_id > %s")
        params.append(since_id)
    if category == "transaction":
        filters.append("l.method <> 'LOGIN'")
    elif category == "auth":
        filters.append("l.method = 'LOGIN'")
    where = f"WHERE {' AND '.join(filters)}" if filters else ""
    return fetch_all(
        f"""
        SELECT
            l.nlog_id,
            l.user_id,
            l.role,
            l.action,
            l.method,
            l.status,
            to_char(l.created_at, 'YYYY-MM-DD HH24:MI:SS') AS created_at,
            l.created_at AS created_iso,
            COALESCE(
                NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
                l.username,
                u.username,
                'System'
            ) AS actor,
            COALESCE(po.cpost_name, '') AS actor_position
        FROM tbl_activity_log l
        LEFT JOIN "user" u ON u.id = l.user_id
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        {where}
        ORDER BY l.nlog_id DESC
        LIMIT %s OFFSET %s
        """,
        (*params, limit, offset),
    )


@app.get("/api/activity-log/summary")
async def activity_log_summary(
    since_id: Optional[int] = Query(default=None),
    category: Optional[str] = Query(default=None),
):
    _ensure_activity_log_table()
    cat_clause = None
    if category == "transaction":
        cat_clause = "method <> 'LOGIN'"
    elif category == "auth":
        cat_clause = "method = 'LOGIN'"

    # new_count: rows newer than since_id within the category.
    count_filters = []
    count_params: list = []
    if since_id is not None:
        count_filters.append("nlog_id > %s")
        count_params.append(since_id)
    if cat_clause:
        count_filters.append(cat_clause)
    count_where = f"WHERE {' AND '.join(count_filters)}" if count_filters else ""
    new_count = (fetch_one(f"SELECT COUNT(*) AS c FROM tbl_activity_log {count_where}", tuple(count_params)) or {}).get("c", 0)

    # latest_id: newest matching row overall (so the badge can advance correctly).
    latest_where = f"WHERE {cat_clause}" if cat_clause else ""
    latest_id = (fetch_one(f"SELECT COALESCE(MAX(nlog_id), 0) AS m FROM tbl_activity_log {latest_where}") or {}).get("m", 0)

    return {"new_count": new_count, "latest_id": latest_id}


# ---------------------------------------------------------------------------
# Login throttling.
#
# Without this, sign-in accepts unlimited guesses as fast as they arrive, which
# matters a great deal while accounts still share a well-known default password.
# Counters are per (client IP, username) and held in process memory: the office
# runs a single uvicorn worker, so a dict is sufficient and costs nothing.
# ---------------------------------------------------------------------------
_LOGIN_MAX_FAILURES = 8
_LOGIN_WINDOW_SECONDS = 15 * 60
_login_failures: dict = {}


def _login_key(request: Request, username: str) -> tuple:
    client = request.client.host if request.client else "unknown"
    # Behind Cloudflare the socket peer is the tunnel, so prefer the real client.
    forwarded = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for")
    if forwarded:
        client = forwarded.split(",")[0].strip()
    return (client, (username or "").strip().lower())


def _login_guard(request: Request, username: str) -> None:
    """Reject further attempts once a key has failed too often. Raises 429."""
    key = _login_key(request, username)
    entry = _login_failures.get(key)
    if not entry:
        return
    count, first_seen = entry
    age = time.time() - first_seen
    if age > _LOGIN_WINDOW_SECONDS:
        _login_failures.pop(key, None)
        return
    if count >= _LOGIN_MAX_FAILURES:
        retry_after = int(_LOGIN_WINDOW_SECONDS - age) + 1
        raise HTTPException(
            status_code=429,
            detail="Too many failed sign-in attempts. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )


def _login_failed(request: Request, username: str) -> None:
    key = _login_key(request, username)
    count, first_seen = _login_failures.get(key, (0, time.time()))
    if time.time() - first_seen > _LOGIN_WINDOW_SECONDS:
        count, first_seen = 0, time.time()
    _login_failures[key] = (count + 1, first_seen)
    # Keep the table from growing without bound on a long-running server.
    if len(_login_failures) > 4096:
        cutoff = time.time() - _LOGIN_WINDOW_SECONDS
        for k, (_, seen) in list(_login_failures.items()):
            if seen < cutoff:
                _login_failures.pop(k, None)


def _login_succeeded(request: Request, username: str) -> None:
    _login_failures.pop(_login_key(request, username), None)


def _verify_password(plain: str, password_hash: Optional[str]) -> bool:
    if not password_hash:
        return False
    try:
        # Legacy Yii2 hashes use the $2y$ prefix; the bcrypt library verifies it.
        return bcrypt.checkpw(plain.encode("utf-8"), password_hash.encode("utf-8"))
    except (ValueError, TypeError):
        return False


def _employee_session(row: dict) -> dict:
    full_name = " ".join(
        part
        for part in [row.get("first_name"), row.get("middle_name"), row.get("last_name"), row.get("suffix")]
        if part and str(part).strip()
    )
    permissions = get_user_permissions(int(row["id"]))
    is_admin = "Admin" in permissions
    role = _derive_role(row.get("position"), is_admin)
    # Agents and collectors are authorised for payment writes by their ROLE, not by
    # an RBAC assignment (see the auth middleware). Fold those grants into the
    # session so the UI's permission guards match what the API actually allows —
    # otherwise a collector sees "Save Payment" disabled on a request the server
    # would have accepted.
    if role == "agent":
        permissions = permissions | _AGENT_PERMISSIONS
    elif role == "collector":
        permissions = permissions | _COLLECTOR_PERMISSIONS
    return {
        "token": row.get("auth_key") or f"emp-{row['id']}",
        "user": {
            "id": row["id"],
            "username": row.get("username"),
            "full_name": full_name or row.get("username"),
            "position": row.get("position"),
            "branch": row.get("branch"),
            "branch_code": row.get("branch_code"),
            "is_admin": is_admin,
            "role": role,
            "permissions": sorted(permissions),
            "must_change_password": bool(row.get("must_change_password")),
        },
    }


@app.post("/api/auth/employee-login")
async def employee_login(payload: EmployeeLoginRequest, request: Request):
    username = payload.username.strip()
    if not username or not payload.password:
        raise HTTPException(status_code=400, detail="Username and password are required")

    _login_guard(request, username)

    row = fetch_one(
        """
        SELECT
            u.id, u.username, u.password_hash, u.auth_key, u.status,
            u.first_name, u.middle_name, u.last_name, u.suffix,
            u.must_change_password,
            po.cpost_name AS position,
            s.cbranch_name AS branch,
            s.cabrev AS branch_code
        FROM "user" u
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        LEFT JOIN tbl_section s ON s.nsection_id = u.nsection_id
        WHERE LOWER(u.username) = LOWER(%s)
        LIMIT 1
        """,
        (username,),
    )

    if not row or not _verify_password(payload.password, row.get("password_hash")):
        _login_failed(request, username)
        raise HTTPException(status_code=401, detail="Invalid username or password")

    status = row.get("status")
    if status is not None and str(status).strip() not in ("", "10"):
        raise HTTPException(status_code=403, detail="This account is inactive")

    _login_succeeded(request, username)

    # Ensure the account has a real, random session token. Legacy accounts (and any
    # whose token was cleared) otherwise fall back to a non-functional "emp-<id>"
    # token that can't authenticate writes — generate and persist one here.
    if not (row.get("auth_key") or "").strip():
        new_key = secrets.token_hex(16)  # 32 hex chars — fits the auth_key varchar(32)
        with psycopg.connect(get_db_url()) as conn:
            with conn.cursor() as cur:
                cur.execute('UPDATE "user" SET auth_key = %s WHERE id = %s', (new_key, row["id"]))
            conn.commit()
        row["auth_key"] = new_key

    session = _employee_session(row)
    # Log the sign-in so admins can monitor who is currently active in the system.
    _record_activity(
        user_id=row["id"],
        username=row.get("username"),
        role=session["user"].get("role"),
        method="LOGIN",
        path="/api/auth/employee-login",
        status=200,
        action="Signed in",
    )
    return session


@app.get("/api/auth/me")
async def auth_me(token: str = Query(...)):
    row = fetch_one(
        """
        SELECT
            u.id, u.username, u.auth_key,
            u.first_name, u.middle_name, u.last_name, u.suffix,
            po.cpost_name AS position,
            s.cbranch_name AS branch,
            s.cabrev AS branch_code
        FROM "user" u
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        LEFT JOIN tbl_section s ON s.nsection_id = u.nsection_id
        WHERE u.auth_key = %s
        LIMIT 1
        """,
        (token,),
    )

    if not row:
        raise HTTPException(status_code=401, detail="Session expired or invalid")

    return _employee_session(row)


# ---------------------------------------------------------------------------
# Self-service account management (change your own username / password)
# ---------------------------------------------------------------------------
def _account_from_token(request: Request):
    """Resolve the signed-in employee's account row from their bearer token."""
    token = _extract_token(request)
    if not token:
        return None
    return fetch_one('SELECT id, username, password_hash FROM "user" WHERE auth_key = %s LIMIT 1', (token,))


@app.get("/api/account/me")
async def account_me(request: Request):
    row = fetch_one(
        """
        SELECT u.id, u.username,
               TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name, u.suffix)) AS full_name,
               COALESCE(po.cpost_name, '') AS position
        FROM "user" u
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        WHERE u.auth_key = %s LIMIT 1
        """,
        (_extract_token(request),),
    )
    if not row:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    caller = _caller_identity(request)
    row["role"] = caller["role"] if caller else "employee"
    return row


@app.post("/api/account/change-password")
async def change_own_password(payload: ChangePasswordRequest, request: Request):
    user = _account_from_token(request)
    if not user:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if not _verify_password(payload.current_password, user.get("password_hash")):
        raise HTTPException(status_code=400, detail="Your current password is incorrect")
    if len((payload.new_password or "").strip()) < 6:
        raise HTTPException(status_code=400, detail="New password must be at least 6 characters")

    new_hash = bcrypt.hashpw(payload.new_password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            # Changing the password also clears the forced-change flag.
            cur.execute(
                'UPDATE "user" SET password_hash = %s, must_change_password = FALSE WHERE id = %s',
                (new_hash, user["id"]),
            )
        conn.commit()
    return {"status": "updated"}


@app.post("/api/account/change-username")
async def change_own_username(payload: ChangeUsernameRequest, request: Request):
    user = _account_from_token(request)
    if not user:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if not _verify_password(payload.current_password, user.get("password_hash")):
        raise HTTPException(status_code=400, detail="Your current password is incorrect")

    new_username = (payload.new_username or "").strip()
    if not new_username:
        raise HTTPException(status_code=400, detail="New username is required")
    dup = fetch_one('SELECT id FROM "user" WHERE LOWER(username) = LOWER(%s) AND id <> %s LIMIT 1', (new_username, user["id"]))
    if dup:
        raise HTTPException(status_code=409, detail="That username is already taken")

    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute('UPDATE "user" SET username = %s WHERE id = %s', (new_username, user["id"]))
        conn.commit()
    return {"status": "updated", "username": new_username}


@app.post("/api/auth/member-login")
async def member_login(payload: MemberLoginRequest, request: Request):
    if not payload.password:
        raise HTTPException(status_code=400, detail="Password is required")

    # Member accounts bootstrap from a birth date, which is a far smaller secret
    # than a password -- throttling matters more here, not less.
    _login_guard(request, f"member:{payload.member_id}")

    row = fetch_one(
        """
        SELECT
            nmem_id,
            cmem_fname, cmem_mname, cmem_lname, cmem_suffix,
            to_char(dmem_birhdate, 'YYYY-MM-DD') AS birthdate,
            cmem_status, password_hash
        FROM tbl_member
        WHERE nmem_id = %s
        LIMIT 1
        """,
        (payload.member_id,),
    )

    if not row:
        _login_failed(request, f"member:{payload.member_id}")
        raise HTTPException(status_code=401, detail="Invalid member ID or password")

    stored_hash = row.get("password_hash")
    if stored_hash:
        # Member has set a real password — verify against the bcrypt hash.
        if not _verify_password(payload.password, stored_hash):
            _login_failed(request, f"member:{payload.member_id}")
            raise HTTPException(status_code=401, detail="Invalid member ID or password")
        must_set_password = False
    else:
        # First-time bootstrap: the birth date (YYYY-MM-DD) is the one-time secret.
        # After this login the member is forced to choose a real password.
        try:
            supplied = _resolve_date_text(payload.password.strip(), "password")
        except HTTPException:
            supplied = None
        if not row.get("birthdate") or supplied != row["birthdate"]:
            _login_failed(request, f"member:{payload.member_id}")
            raise HTTPException(status_code=401, detail="Invalid member ID or password")
        must_set_password = True

    # Issue a random, server-stored session token (not a guessable mem-<id>).
    token = secrets.token_hex(32)
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO member_session (token, nmem_id) VALUES (%s, %s)",
                (token, row["nmem_id"]),
            )
        conn.commit()

    full_name = " ".join(
        part
        for part in [row.get("cmem_fname"), row.get("cmem_mname"), row.get("cmem_lname"), row.get("cmem_suffix")]
        if part and str(part).strip()
    )
    return {
        "token": token,
        "must_set_password": must_set_password,
        "member": {
            "id": row["nmem_id"],
            "full_name": full_name,
            "status": row.get("cmem_status"),
        },
    }


# Fields a member is allowed to change about themselves — contact + address only.
_MEMBER_SELF_FIELDS = [
    "cmem_contactnumber1", "cmem_contactnumber2",
    "cmem_houseblocknumber", "cmem_street", "cmem_sub_village",
    "cmem_brgy", "cmem_city", "cmem_province",
]

# PDS Part I (Personal Information) fields a member may self-edit (once a month).
_MEMBER_PDS_FIELDS = [
    "cmem_gender", "cmem_civilstatus", "dmem_birhdate", "cmem_placeofbirth",
    "cmem_height", "cmem_weight",
    "ccitizenship", "cbloodtype", "cgsis_no", "cpagibig_no",
    "cphilhealth_no", "csss_no", "ctin_no",
    "cmem_contactnumber1", "cmem_contactnumber2",
    "cmem_houseblocknumber", "cmem_street", "cmem_sub_village",
    "cmem_brgy", "cmem_city", "cmem_province", "cmem_zipcode",
]


@app.put("/api/member/self/contact")
async def update_member_self_contact(payload: MemberSelfContactRequest, request: Request):
    """A signed-in member updates their OWN contact details. The member id comes
    strictly from the caller's `mem-` token — never from the request body — so a
    member can only ever edit their own record. This path is exempt from the
    employee-write middleware and enforces its own member-token check."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")

    existing = fetch_one("SELECT nmem_id FROM tbl_member WHERE nmem_id = %s LIMIT 1", (member_id,))
    if not existing:
        raise HTTPException(status_code=404, detail="Member not found")

    # Only touch the fields the client actually sent, so unmentioned columns
    # (some of which are NOT NULL) are never clobbered to NULL.
    provided = payload.model_dump(exclude_unset=True)
    columns = [col for col in _MEMBER_SELF_FIELDS if col in provided]
    if not columns:
        raise HTTPException(status_code=400, detail="No contact fields to update")

    set_clause = ", ".join(f"{col} = %s" for col in columns)
    values = [
        (provided.get(col).strip() if isinstance(provided.get(col), str) else provided.get(col)) or None
        for col in columns
    ]
    values.append(member_id)

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"UPDATE tbl_member SET {set_clause} WHERE nmem_id = %s RETURNING nmem_id",
                tuple(values),
            )
            updated = _require_row(cur.fetchone(), "Member")
        conn.commit()

    return {"status": "updated", "nmem_id": updated["nmem_id"]}


@app.post("/api/member/self/set-password")
async def set_member_self_password(payload: MemberSetPasswordRequest, request: Request):
    """A signed-in member sets their own password (replaces the one-time birthdate
    bootstrap). Member id comes from the session token, never the body."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")

    new_password = (payload.new_password or "").strip()
    if len(new_password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")

    new_hash = bcrypt.hashpw(new_password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE tbl_member SET password_hash = %s WHERE nmem_id = %s", (new_hash, member_id))
        conn.commit()
    return {"status": "updated"}


@app.put("/api/member/self/pds")
async def update_member_self_pds(payload: MemberSelfPdsRequest, request: Request):
    """A signed-in member edits their own Personal Data Sheet. Editable only ONCE a
    month — a second attempt within the window is rejected with 429. The member id
    always comes from the session token, never the body."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")

    existing = fetch_one(
        """
        SELECT
            nmem_id,
            (mem_pds_last_edited IS NOT NULL AND mem_pds_last_edited > now() - interval '1 month') AS locked,
            to_char(mem_pds_last_edited + interval '1 month', 'YYYY-MM-DD') AS next_edit_date
        FROM tbl_member WHERE nmem_id = %s LIMIT 1
        """,
        (member_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Member not found")
    if existing["locked"]:
        raise HTTPException(
            status_code=429,
            detail=f"Your Personal Data Sheet can only be edited once a month. Next edit available on {existing['next_edit_date']}.",
        )

    provided = payload.model_dump(exclude_unset=True)
    columns = [col for col in _MEMBER_PDS_FIELDS if col in provided]
    if not columns:
        raise HTTPException(status_code=400, detail="No personal data fields to update")

    set_clause = ", ".join(f"{col} = %s" for col in columns)
    values = []
    for col in columns:
        raw = provided.get(col)
        val = raw.strip() if isinstance(raw, str) else raw
        values.append(val or None)  # empty string -> NULL (also correct for date columns)
    values.append(member_id)

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"UPDATE tbl_member SET {set_clause}, mem_pds_last_edited = now() WHERE nmem_id = %s RETURNING nmem_id",
                tuple(values),
            )
            updated = _require_row(cur.fetchone(), "Member")
        conn.commit()

    return {"status": "updated", "nmem_id": updated["nmem_id"]}


@app.get("/api/member/community-stats")
async def member_community_stats(request: Request):
    """System-wide membership counts shown on the member portal dashboard: total
    members and how many joined this week / month / year. Requires a member
    session. No financial figures are exposed."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    row = fetch_one(
        """
        SELECT
            (SELECT COUNT(*) FROM tbl_member) AS total_members,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE dmem_dateofmembership >= CURRENT_DATE - INTERVAL '7 days'), 0) AS new_members_week,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE dmem_dateofmembership >= CURRENT_DATE - INTERVAL '30 days'), 0) AS new_members_month,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE dmem_dateofmembership >= CURRENT_DATE - INTERVAL '1 year'), 0) AS new_members_year
        """
    )
    return row or {}


# ---- Member PDS Parts II-IV (family, education, work, etc.) ----
def _member_pds_section_def(key: str) -> dict:
    d = _MEMBER_PDS_SECTIONS.get(key)
    if not d:
        raise HTTPException(status_code=404, detail="Unknown PDS section")
    return d


def _clean_pds_value(raw):
    val = raw.strip() if isinstance(raw, str) else raw
    return val if val not in (None, "") else None


def _member_pds_select_sql(d: dict) -> str:
    parts = [d["pk"]]
    parts.extend(d["cols"])
    parts.extend(f"to_char({c}, 'YYYY-MM-DD') AS {c}" for c in d["dates"])
    return ", ".join(parts)


@app.get("/api/member/self/pds-sections/{key}")
async def member_pds_section_list(key: str, request: Request):
    """List the calling member's own entries for a PDS section (Parts II-IV)."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    d = _member_pds_section_def(key)
    rows = fetch_all(
        f"SELECT {_member_pds_select_sql(d)} FROM {d['table']} WHERE nmem_id = %s ORDER BY {d['pk']} ASC",
        (member_id,),
    )
    return rows


@app.post("/api/member/self/pds-sections/{key}")
async def member_pds_section_add(key: str, payload: dict, request: Request):
    """Add one PDS entry for the calling member (their own record only)."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    d = _member_pds_section_def(key)
    all_cols = d["cols"] + d["dates"]
    cols = [c for c in all_cols if c in payload]
    if not cols:
        raise HTTPException(status_code=400, detail="No PDS fields to save")
    placeholders = ", ".join(["%s"] * (len(cols) + 1))
    values = [member_id] + [_clean_pds_value(payload.get(c)) for c in cols]
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"INSERT INTO {d['table']} (nmem_id, {', '.join(cols)}) VALUES ({placeholders}) RETURNING {d['pk']} AS id",
                tuple(values),
            )
            new_id = cur.fetchone()["id"]
        conn.commit()
    return {"status": "added", "id": new_id}


@app.put("/api/member/self/pds-sections/{key}/{row_id}")
async def member_pds_section_update(key: str, row_id: int, payload: dict, request: Request):
    """Update one of the calling member's own PDS entries."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    d = _member_pds_section_def(key)
    all_cols = d["cols"] + d["dates"]
    cols = [c for c in all_cols if c in payload]
    if not cols:
        raise HTTPException(status_code=400, detail="No PDS fields to update")
    set_clause = ", ".join(f"{c} = %s" for c in cols)
    values = [_clean_pds_value(payload.get(c)) for c in cols] + [row_id, member_id]
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"UPDATE {d['table']} SET {set_clause} WHERE {d['pk']} = %s AND nmem_id = %s RETURNING {d['pk']} AS id",
                tuple(values),
            )
            updated = cur.fetchone()
        conn.commit()
    if not updated:
        raise HTTPException(status_code=404, detail="Entry not found")
    return {"status": "updated", "id": updated["id"]}


@app.delete("/api/member/self/pds-sections/{key}/{row_id}")
async def member_pds_section_delete(key: str, row_id: int, request: Request):
    """Delete one of the calling member's own PDS entries."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    d = _member_pds_section_def(key)
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"DELETE FROM {d['table']} WHERE {d['pk']} = %s AND nmem_id = %s RETURNING {d['pk']} AS id",
                (row_id, member_id),
            )
            removed = cur.fetchone()
        conn.commit()
    if not removed:
        raise HTTPException(status_code=404, detail="Entry not found")
    return {"status": "deleted", "id": removed["id"]}


# ---- Package inquiry requests (member raises -> staff review -> approve links package) ----
_PACKAGE_REQUEST_STATUSES = ("Pending", "Contacted", "Approved", "Declined")


@app.post("/api/member/self/package-requests")
async def create_package_request(payload: PackageRequestCreate, request: Request):
    """A signed-in member requests to inquire about a package. Creates a Pending
    request the office will review and call the member to confirm."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")

    pkg = fetch_one("SELECT npackage_id, cpackage_name FROM tbl_package WHERE npackage_id = %s LIMIT 1", (payload.npackage_id,))
    if not pkg:
        raise HTTPException(status_code=404, detail="Package not found")

    # One open request per package at a time keeps the queue clean.
    dup = fetch_one(
        "SELECT nreq_id FROM tbl_package_request WHERE nmem_id = %s AND npackage_id = %s AND cstatus IN ('Pending','Contacted') LIMIT 1",
        (member_id, payload.npackage_id),
    )
    if dup:
        raise HTTPException(status_code=409, detail="You already have an open request for this package.")

    mem = fetch_one(
        "SELECT CONCAT(COALESCE(cmem_fname,''),' ',COALESCE(cmem_lname,'')) AS name FROM tbl_member WHERE nmem_id = %s",
        (member_id,),
    )
    member_name = ((mem or {}).get("name") or f"Member {member_id}").strip()

    message = (payload.cmessage or "").strip() or None
    mode = (payload.cmode_payment or "").strip() or None
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO tbl_package_request (nmem_id, npackage_id, cmode_payment, cmessage, cstatus)
                VALUES (%s, %s, %s, %s, 'Pending') RETURNING nreq_id
                """,
                (member_id, payload.npackage_id, mode, message),
            )
            new_id = cur.fetchone()["nreq_id"]

            # Office work: tell regular employees a new inquiry needs a call.
            _notify_staff(
                cur,
                "employee",
                "inquiry",
                "New package inquiry",
                f"{member_name} requested the {pkg['cpackage_name']} package. Review and call to confirm.",
                "package-requests.html",
            )
        conn.commit()
    return {"status": "requested", "nreq_id": new_id}


@app.get("/api/member/self/package-requests")
async def my_package_requests(request: Request):
    """The calling member's own package inquiry requests and their statuses."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    return fetch_all(
        """
        SELECT r.nreq_id, r.npackage_id, r.cstatus, r.cmessage, r.cmode_payment,
               to_char(r.dcreated, 'YYYY-MM-DD') AS dcreated,
               to_char(r.dreviewed, 'YYYY-MM-DD') AS dreviewed,
               COALESCE(p.cpackage_name, 'N/A') AS package_name,
               COALESCE(p.npackage_price, 0) AS package_price
        FROM tbl_package_request r
        LEFT JOIN tbl_package p ON p.npackage_id = r.npackage_id
        WHERE r.nmem_id = %s
        ORDER BY r.dcreated DESC, r.nreq_id DESC
        """,
        (member_id,),
    )


# ---- Member notifications (payments, inquiries, package status) ----
@app.get("/api/member/self/notifications")
async def member_notifications(request: Request, unread_only: bool = Query(default=False), limit: int = Query(default=50, ge=1, le=200)):
    """The calling member's notifications, newest first, plus the unread count."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    where = "WHERE nmem_id = %s" + (" AND is_read = FALSE" if unread_only else "")
    rows = fetch_all(
        f"""
        SELECT nnotif_id, ccategory, ctitle, cmessage, clink, is_read,
               to_char(dcreated, 'YYYY-MM-DD HH24:MI') AS dcreated
        FROM tbl_member_notification
        {where}
        ORDER BY dcreated DESC, nnotif_id DESC
        LIMIT %s
        """,
        (member_id, limit),
    )
    unread = fetch_one(
        "SELECT COUNT(*) AS unread FROM tbl_member_notification WHERE nmem_id = %s AND is_read = FALSE",
        (member_id,),
    )
    return {"items": rows, "unread": (unread or {}).get("unread", 0)}


@app.get("/api/member/self/notifications/unread-count")
async def member_notifications_unread(request: Request):
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    row = fetch_one(
        "SELECT COUNT(*) AS unread FROM tbl_member_notification WHERE nmem_id = %s AND is_read = FALSE",
        (member_id,),
    )
    return {"unread": (row or {}).get("unread", 0)}


@app.post("/api/member/self/notifications/mark-read")
async def member_notifications_mark_read(payload: NotificationMarkReadRequest, request: Request):
    """Mark specific notifications (ids) or all of them as read, for the caller only."""
    member_id = _member_id_from_token(request)
    if member_id is None:
        raise HTTPException(status_code=401, detail="Member sign-in required")
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            if payload.all or not payload.ids:
                cur.execute(
                    "UPDATE tbl_member_notification SET is_read = TRUE WHERE nmem_id = %s AND is_read = FALSE",
                    (member_id,),
                )
            else:
                cur.execute(
                    "UPDATE tbl_member_notification SET is_read = TRUE WHERE nmem_id = %s AND nnotif_id = ANY(%s)",
                    (member_id, payload.ids),
                )
        conn.commit()
    return {"status": "ok"}


# ---- Staff notifications (role-dedicated: collector / employee; admin sees all) ----
def _staff_role(request: Request) -> str:
    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    return caller["role"]


def _staff_notification_scope(role: str):
    """SQL fragment + params limiting notifications to what this role should see.

    Every _notify_staff call addresses either "employee" or "collector"; nothing
    is ever addressed to "admin". Filtering an admin by their own role therefore
    matched nothing and the panel sat permanently empty, even while the same
    events were reaching everyone else. An admin oversees the whole operation, so
    they see every role's notifications; everyone else still sees only their own.
    """
    if role == "admin":
        return "TRUE", []
    return "target_role = %s", [role]


@app.get("/api/staff/notifications")
async def staff_notifications(request: Request, limit: int = Query(default=50, ge=1, le=200)):
    """Notifications for the caller: their own role's, or all of them for an admin."""
    role = _staff_role(request)
    scope, params = _staff_notification_scope(role)
    rows = fetch_all(
        f"""
        SELECT nnotif_id, ccategory, ctitle, cmessage, clink, is_read, target_role,
               to_char(dcreated, 'YYYY-MM-DD HH24:MI') AS dcreated
        FROM tbl_staff_notification
        WHERE {scope}
        ORDER BY dcreated DESC, nnotif_id DESC
        LIMIT %s
        """,
        tuple(params + [limit]),
    )
    unread = fetch_one(
        f"SELECT COUNT(*) AS unread FROM tbl_staff_notification WHERE {scope} AND is_read = FALSE",
        tuple(params),
    )
    return {"items": rows, "unread": (unread or {}).get("unread", 0), "role": role}


@app.get("/api/staff/notifications/unread-count")
async def staff_notifications_unread(request: Request):
    role = _staff_role(request)
    scope, params = _staff_notification_scope(role)
    row = fetch_one(
        f"SELECT COUNT(*) AS unread FROM tbl_staff_notification WHERE {scope} AND is_read = FALSE",
        tuple(params),
    )
    return {"unread": (row or {}).get("unread", 0)}


@app.post("/api/staff/notifications/mark-read")
async def staff_notifications_mark_read(payload: NotificationMarkReadRequest, request: Request):
    """Mark the caller's notifications (specific ids, or all) as read."""
    role = _staff_role(request)
    scope, params = _staff_notification_scope(role)
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            if payload.all or not payload.ids:
                cur.execute(
                    f"UPDATE tbl_staff_notification SET is_read = TRUE WHERE {scope} AND is_read = FALSE",
                    tuple(params),
                )
            else:
                cur.execute(
                    f"UPDATE tbl_staff_notification SET is_read = TRUE WHERE {scope} AND nnotif_id = ANY(%s)",
                    tuple(params + [payload.ids]),
                )
        conn.commit()
    return {"status": "ok"}


@app.get("/api/package-requests")
async def list_package_requests(request: Request, status: str = Query(default=""), q: str = Query(default="")):
    """Staff view of member package inquiry requests. Includes the member's name
    and contact number so the office can call to confirm."""
    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if caller["role"] not in ("admin", "employee"):
        raise HTTPException(status_code=403, detail="Only office employees and administrators can view package requests")

    filters = []
    params: list = []
    if status.strip():
        filters.append("r.cstatus = %s")
        params.append(status.strip().title())
    if q.strip():
        like = f"%{q.strip()}%"
        filters.append(
            "(CONCAT(COALESCE(m.cmem_fname,''),' ',COALESCE(m.cmem_lname,'')) ILIKE %s "
            "OR COALESCE(p.cpackage_name,'') ILIKE %s OR CAST(r.nmem_id AS TEXT) ILIKE %s)"
        )
        params.extend([like, like, like])
    where = f"WHERE {' AND '.join(filters)}" if filters else ""

    return fetch_all(
        f"""
        SELECT
            r.nreq_id, r.nmem_id, r.npackage_id, r.cstatus, r.cmessage, r.cmode_payment,
            r.nmp_id,
            to_char(r.dcreated, 'YYYY-MM-DD') AS dcreated,
            to_char(r.dreviewed, 'YYYY-MM-DD') AS dreviewed,
            CONCAT(COALESCE(m.cmem_fname,''),
                CASE WHEN COALESCE(m.cmem_mname,'')<>'' THEN ' '||m.cmem_mname ELSE '' END,
                ' ', COALESCE(m.cmem_lname,''),
                CASE WHEN COALESCE(m.cmem_suffix,'')<>'' THEN ' '||m.cmem_suffix ELSE '' END) AS member_name,
            COALESCE(NULLIF(m.cmem_contactnumber1,''), m.cmem_contactnumber2, 'N/A') AS member_contact,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            COALESCE(p.npackage_price, 0) AS package_price,
            u.username AS reviewed_by_name
        FROM tbl_package_request r
        LEFT JOIN tbl_member m ON m.nmem_id = r.nmem_id
        LEFT JOIN tbl_package p ON p.npackage_id = r.npackage_id
        LEFT JOIN "user" u ON u.id = r.reviewed_by
        {where}
        ORDER BY
            CASE r.cstatus WHEN 'Pending' THEN 0 WHEN 'Contacted' THEN 1 ELSE 2 END,
            r.dcreated DESC, r.nreq_id DESC
        """,
        tuple(params),
    )


@app.get("/api/package-requests/summary")
async def package_requests_summary(request: Request):
    """Counts per status for the staff badge/overview."""
    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if caller["role"] not in ("admin", "employee"):
        raise HTTPException(status_code=403, detail="Only office employees and administrators can view package requests")
    row = fetch_one(
        """
        SELECT
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN cstatus = 'Pending' THEN 1 ELSE 0 END), 0) AS pending,
            COALESCE(SUM(CASE WHEN cstatus = 'Contacted' THEN 1 ELSE 0 END), 0) AS contacted,
            COALESCE(SUM(CASE WHEN cstatus = 'Approved' THEN 1 ELSE 0 END), 0) AS approved,
            COALESCE(SUM(CASE WHEN cstatus = 'Declined' THEN 1 ELSE 0 END), 0) AS declined
        FROM tbl_package_request
        """
    )
    return row or {}


@app.put("/api/package-requests/{req_id}/status")
async def update_package_request_status(req_id: int, payload: PackageRequestStatusUpdate, request: Request):
    """Staff move a request through Pending -> Contacted -> Approved/Declined.
    Approving links the requested package to the member (tbl_member_package),
    connecting this flow to the member's packages."""
    session_employee = getattr(request.state, "employee", None)
    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if caller["role"] not in ("admin", "employee"):
        raise HTTPException(status_code=403, detail="Only office employees and administrators can process package requests")
    reviewer = session_employee.get("id") if session_employee else None

    status = (payload.cstatus or "").strip().title()
    if status not in _PACKAGE_REQUEST_STATUSES:
        raise HTTPException(status_code=400, detail=f"Status must be one of {', '.join(_PACKAGE_REQUEST_STATUSES)}")

    req = fetch_one(
        """
        SELECT r.nreq_id, r.nmem_id, r.npackage_id, r.cmode_payment, r.cstatus, r.nmp_id,
               COALESCE(p.cpackage_name, 'the package') AS package_name
        FROM tbl_package_request r
        LEFT JOIN tbl_package p ON p.npackage_id = r.npackage_id
        WHERE r.nreq_id = %s LIMIT 1
        """,
        (req_id,),
    )
    if not req:
        raise HTTPException(status_code=404, detail="Request not found")

    message = (payload.cmessage or "").strip() or None
    linked_nmp = req.get("nmp_id")

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            # Approving creates the member's package once (idempotent via nmp_id).
            if status == "Approved" and not linked_nmp:
                today = _resolve_date_text(None, "membership date", default_today=True)
                cur.execute(
                    """
                    INSERT INTO tbl_member_package
                        (nmem_id, npackage_id, cmem_status, dmem_dateofmembership, dstatus_date, cmem_mode_payment, recorded_by)
                    VALUES (%s, %s, 'Active', %s::date, %s::date, %s, %s)
                    RETURNING nmp_id
                    """,
                    (req["nmem_id"], req["npackage_id"], today, today, req.get("cmode_payment"), reviewer),
                )
                linked_nmp = cur.fetchone()["nmp_id"]
                cur.execute(
                    "UPDATE tbl_member SET npackage_id = %s WHERE nmem_id = %s AND npackage_id IS NULL",
                    (req["npackage_id"], req["nmem_id"]),
                )

            # Optionally record the initial down payment the office collected on
            # approval. It lands in tbl_collection against the new package, so it
            # flows straight into the member's SOA, balance, and payment history.
            down_or = None
            down_amount = _coerce_float(payload.down_payment) if payload.down_payment is not None else 0.0
            if status == "Approved" and linked_nmp and down_amount > 0:
                caller_role = (session_employee or {}).get("role")
                collector_id = _resolve_collector_id(conn, reviewer)
                received_status = "Pending" if caller_role == "agent" else "Received"
                commission_status = "Yes" if caller_role == "agent" else "No"
                today_iso = date.today().isoformat()
                down_or = _next_serial(cur, "tbl_collection", "ccol_or_number", f"OR{date.today().year % 100:02d}", 6)
                cur.execute(
                    """
                    INSERT INTO tbl_collection (
                        nmem_id, nmp_id, ncol_amount, ccol_or_number, dcol_or_date, dcol_date_reg,
                        id, c_comstatus, isrecieved, collector_user_id, payment_type
                    ) VALUES (%s, %s, %s, %s, %s::date, %s::date, %s, %s, %s, %s, %s)
                    """,
                    (req["nmem_id"], linked_nmp, down_amount, down_or, today_iso, today_iso,
                     collector_id, commission_status, received_status, collector_id, "Down Payment"),
                )
                _notify_member(
                    cur,
                    req["nmem_id"],
                    "payment",
                    "Down payment recorded",
                    f"A down payment of PHP {down_amount:,.2f} was recorded on your account (OR {down_or}).",
                    "#payments",
                )

            # Collection work: an approved package is a new active account to collect on.
            if status == "Approved":
                mem = fetch_one(
                    "SELECT CONCAT(COALESCE(cmem_fname,''),' ',COALESCE(cmem_lname,'')) AS name FROM tbl_member WHERE nmem_id = %s",
                    (req["nmem_id"],),
                )
                member_name = ((mem or {}).get("name") or f"Member {req['nmem_id']}").strip()
                _notify_staff(
                    cur,
                    "collector",
                    "collection",
                    "New package to collect",
                    f"{member_name}'s {req['package_name']} package is now active and ready for collection.",
                    "members.html",
                )

            cur.execute(
                """
                UPDATE tbl_package_request
                SET cstatus = %s,
                    reviewed_by = %s,
                    dreviewed = now(),
                    cmessage = COALESCE(%s, cmessage),
                    nmp_id = %s
                WHERE nreq_id = %s
                RETURNING nreq_id
                """,
                (status, reviewer, message, linked_nmp, req_id),
            )

            # Keep the member posted on where their inquiry stands.
            status_note = {
                "Contacted": "The office is reviewing it and will call you to confirm.",
                "Approved": "It was approved - the package is now on your account.",
                "Declined": "It was declined. Please contact the office for details.",
                "Pending": "It was re-opened and is awaiting review.",
            }.get(status, "")
            _notify_member(
                cur,
                req["nmem_id"],
                "inquiry",
                f"Package inquiry {status.lower()}",
                f"Your inquiry for {req['package_name']} is now {status}. {status_note}".strip(),
                "#requests",
            )
        conn.commit()
    return {"status": "updated", "nreq_id": req_id, "cstatus": status, "nmp_id": linked_nmp,
            "down_payment_or": down_or, "down_payment": down_amount if down_or else 0}


# ---- Admin: enable / disable ANY user account ----
def _require_admin(request: Request) -> dict:
    caller = _caller_identity(request)
    if not caller or caller.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    return caller


@app.get("/api/admin/users")
async def admin_list_users(request: Request, q: str = Query(default="")):
    """Every user account with its enabled/disabled state, for the admin access
    manager. Admin only."""
    _require_admin(request)
    where = ""
    params: list = []
    if q.strip():
        like = f"%{q.strip()}%"
        where = """WHERE (u.username ILIKE %s
            OR CONCAT(COALESCE(u.first_name,''),' ',COALESCE(u.last_name,'')) ILIKE %s)"""
        params = [like, like]
    rows = fetch_all(
        f"""
        SELECT
            u.id, u.username,
            CONCAT(COALESCE(u.first_name,''),
                CASE WHEN COALESCE(u.middle_name,'')<>'' THEN ' '||u.middle_name ELSE '' END,
                ' ', COALESCE(u.last_name,''),
                CASE WHEN COALESCE(u.suffix,'')<>'' THEN ' '||u.suffix ELSE '' END) AS full_name,
            COALESCE(po.cpost_name, '') AS position,
            (COALESCE(NULLIF(u.status, ''), '10') = '10') AS active,
            EXISTS (SELECT 1 FROM auth_assignment a WHERE a.user_id = u.id AND a.item_name = 'Admin') AS is_admin
        FROM "user" u
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        {where}
        ORDER BY u.username ASC
        """,
        tuple(params),
    )
    for r in rows:
        r["role"] = _derive_role(r.get("position"), bool(r.get("is_admin")))
    return rows


@app.get("/api/admin/users/summary")
async def admin_users_summary(request: Request):
    _require_admin(request)
    row = fetch_one(
        """
        SELECT
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN COALESCE(NULLIF(status,''),'10') = '10' THEN 1 ELSE 0 END), 0) AS active,
            COALESCE(SUM(CASE WHEN COALESCE(NULLIF(status,''),'10') <> '10' THEN 1 ELSE 0 END), 0) AS disabled
        FROM "user"
        """
    )
    return row or {}


@app.put("/api/admin/users/{user_id}/status")
async def admin_set_user_status(user_id: int, payload: UserStatusRequest, request: Request):
    """Enable or disable a user account. Disabling blocks login immediately, so a
    currently-signed-in user loses access on their next request.

    Open to any account holding the "Disable User Account" permission, not just
    admins, so the office can suspend a departing employee's login. Two limits
    keep that safe: nobody may disable their own account, and only an admin may
    touch another admin's."""
    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    caller_permissions = get_user_permissions(int(caller["id"]))
    caller_is_admin = "Admin" in caller_permissions
    if not caller_is_admin and ACCOUNT_STATUS_PERMISSION not in caller_permissions:
        raise HTTPException(
            status_code=403,
            detail=f'Your account lacks the "{ACCOUNT_STATUS_PERMISSION}" permission',
        )

    target = fetch_one('SELECT id, username FROM "user" WHERE id = %s LIMIT 1', (user_id,))
    if not target:
        raise HTTPException(status_code=404, detail="User not found")

    if int(caller["id"]) == int(user_id):
        # Guards both directions: disabling yourself locks you out, and there is
        # no legitimate way to be signed in and re-enabling your own account.
        raise HTTPException(status_code=400, detail="You cannot change your own account status")

    # An administrator's login may only be suspended by another administrator,
    # otherwise anyone granted this permission could lock the owners out.
    if not caller_is_admin and "Admin" in get_user_permissions(int(user_id)):
        raise HTTPException(
            status_code=403,
            detail="Only an administrator can change an administrator's account status",
        )

    # Disabling is instant WITHOUT clearing the token: _employee_for_token and
    # _caller_identity both reject any account whose status isn't '10', so a
    # currently-signed-in user loses write access on their very next request.
    new_status = "10" if payload.active else "0"
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute('UPDATE "user" SET status = %s WHERE id = %s', (new_status, user_id))
        conn.commit()
    return {"status": "updated", "id": user_id, "active": payload.active}


@app.get("/api/dashboard-summary")
async def dashboard_summary(request: Request):
    owner = _agent_owner_id(request)
    if owner is not None:
        # Agents see only their own recruits, collections, and earned commission.
        row = fetch_one(
            """
            SELECT
                (SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s) AS total_members,
                -- Membership type, with NULL read as 'old' the same way the
                -- members list and its Old/New filter treat it.
                COALESCE((SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s AND LOWER(COALESCE(cmem_membership_type,'')) = 'new'), 0) AS new_members,
                COALESCE((SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s AND LOWER(COALESCE(NULLIF(cmem_membership_type,''),'old')) = 'old'), 0) AS old_members,
                COALESCE((SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s AND dmem_dateofmembership >= CURRENT_DATE - INTERVAL '7 days'), 0) AS new_members_week,
                COALESCE((SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s AND dmem_dateofmembership >= CURRENT_DATE - INTERVAL '30 days'), 0) AS new_members_month,
                COALESCE((SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s AND dmem_dateofmembership >= CURRENT_DATE - INTERVAL '1 year'), 0) AS new_members_year,
                (SELECT COUNT(*) FROM tbl_package) AS total_packages,
                (SELECT COUNT(*) FROM tbl_collection WHERE id = %(o)s) AS total_collections,
                COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE id = %(o)s), 0) AS total_collection_amount,
                -- Anchored on the "Not" prefix rather than matching a spelling:
                -- the column holds both 'Recieved' and 'Received', and the old
                -- ILIKE 'recieved%%' silently counted every correctly-spelled
                -- 'Received' row as pending.
                COALESCE((SELECT COUNT(*) FROM tbl_collection WHERE id = %(o)s AND COALESCE(isrecieved,'') <> '' AND COALESCE(isrecieved,'') NOT ILIKE 'not%%'), 0) AS received_payments,
                COALESCE((SELECT COUNT(*) FROM tbl_collection WHERE id = %(o)s AND (COALESCE(isrecieved,'') = '' OR COALESCE(isrecieved,'') ILIKE 'not%%')), 0) AS pending_payments,
                COALESCE((SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s AND COALESCE(cmem_status,'') ILIKE 'rendered' || '%%'), 0) AS rendered_members,
                COALESCE((SELECT COUNT(*) FROM tbl_member WHERE id = %(o)s AND COALESCE(cmem_status,'') ILIKE 'unrendered' || '%%'), 0) AS unrendered_members,
                COALESCE((
                    SELECT SUM(c.ncol_amount * COALESCE(NULLIF(substring(COALESCE(m.ncommission,'') from '[0-9]*\\.?[0-9]+'), '')::numeric, 0))
                    FROM tbl_collection c LEFT JOIN tbl_member m ON m.nmem_id = c.nmem_id
                    WHERE c.id = %(o)s
                ), 0) AS my_commission
            """,
            {"o": owner},
        )
        return row or {}

    row = fetch_one(
        """
        SELECT
            (SELECT COUNT(*) FROM tbl_member) AS total_members,
            -- Membership type, with NULL read as 'old' the same way the members
            -- list and its Old/New filter treat it.
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE LOWER(COALESCE(cmem_membership_type,'')) = 'new'), 0) AS new_members,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE LOWER(COALESCE(NULLIF(cmem_membership_type,''),'old')) = 'old'), 0) AS old_members,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE dmem_dateofmembership >= CURRENT_DATE - INTERVAL '7 days'), 0) AS new_members_week,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE dmem_dateofmembership >= CURRENT_DATE - INTERVAL '30 days'), 0) AS new_members_month,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE dmem_dateofmembership >= CURRENT_DATE - INTERVAL '1 year'), 0) AS new_members_year,
            (SELECT COUNT(*) FROM tbl_package) AS total_packages,
            (SELECT COUNT(*) FROM tbl_collection) AS total_collections,
            COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection), 0) AS total_collection_amount,
            -- Spelling-agnostic: see the note on the agent-scoped query above.
            COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE COALESCE(isrecieved, '') <> '' AND COALESCE(isrecieved, '') NOT ILIKE 'not%%'), 0) AS total_received_amount,
            COALESCE((SELECT COUNT(*) FROM tbl_collection WHERE COALESCE(isrecieved, '') <> '' AND COALESCE(isrecieved, '') NOT ILIKE 'not%%'), 0) AS received_payments,
            COALESCE((SELECT COUNT(*) FROM tbl_collection WHERE COALESCE(isrecieved, '') = '' OR COALESCE(isrecieved, '') ILIKE 'not%%'), 0) AS pending_payments,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE COALESCE(cmem_status, '') ILIKE 'rendered' || '%%'), 0) AS rendered_members,
            COALESCE((SELECT COUNT(*) FROM tbl_member WHERE COALESCE(cmem_status, '') ILIKE 'unrendered' || '%%'), 0) AS unrendered_members,
            COALESCE((
                SELECT SUM(
                    COALESCE(
                        NULLIF(substring(COALESCE(ncommission, '') from '[-+]?[0-9]*\\.?[0-9]+'), ''),
                        '0'
                    )::numeric
                )
                FROM tbl_member
            ), 0) AS total_member_commission
        """
    )
    return row or {}


@app.get("/api/packages/summary")
async def packages_summary():
    row = fetch_one(
        """
        SELECT
            (SELECT COUNT(*) FROM tbl_package) AS total_packages,
            (SELECT COUNT(*) FROM tbl_inclusion) AS total_inclusions,
            COALESCE((SELECT COUNT(DISTINCT cinclusion_category) FROM tbl_inclusion), 0) AS total_categories,
            COALESCE((SELECT SUM(npackage_price) FROM tbl_package), 0) AS total_package_value
        """
    )
    return row or {}


@app.get("/api/packages/recent")
async def recent_packages(q: str = Query(default=""), limit: int = Query(default=20, ge=1, le=500), offset: int = Query(default=0, ge=0)):
    filters = []
    params = []

    if q.strip():
        like_query = f"%{q.strip()}%"
        filters.append(
            """
            (
                COALESCE(p.cpackage_name, '') ILIKE %s
                OR COALESCE(p.cpackage_other_description, '') ILIKE %s
                OR COALESCE(p.cpackage_inclusions, '') ILIKE %s
                OR COALESCE(p.cpackage_free, '') ILIKE %s
                OR EXISTS (
                    SELECT 1
                    FROM tbl_inclusion i
                    WHERE i.npackage_id = p.npackage_id
                      AND (
                        COALESCE(i.cinclusion_category, '') ILIKE %s
                        OR COALESCE(i.cinclusion_benefits, '') ILIKE %s
                      )
                )
            )
            """
        )
        params.extend([like_query, like_query, like_query, like_query, like_query, like_query])

    where_clause = f"WHERE {' AND '.join(filters)}" if filters else ""

    rows = fetch_all(
        f"""
        SELECT
            p.npackage_id,
            p.cpackage_name,
            p.npackage_price,
            p.cpackage_monthly_amount,
            p.cpackage_quarterly_amount,
            p.cpackage_annual_amount,
            COALESCE(p.cpackage_other_description, '') AS cpackage_other_description,
            COALESCE(p.cpackage_inclusions, '') AS cpackage_inclusions,
            COALESCE(p.cpackage_pic, '') AS cpackage_pic,
            COALESCE(p.cpackage_free, '') AS cpackage_free,
            COALESCE((SELECT COUNT(*) FROM tbl_inclusion i WHERE i.npackage_id = p.npackage_id), 0) AS inclusion_count,
            COALESCE((
                SELECT STRING_AGG(DISTINCT i.cinclusion_category, ', ' ORDER BY i.cinclusion_category)
                FROM tbl_inclusion i
                WHERE i.npackage_id = p.npackage_id
            ), '') AS categories
        FROM tbl_package p
        {where_clause}
        ORDER BY p.npackage_id DESC
        LIMIT %s OFFSET %s
        """,
        (*params, limit, offset),
    )

    return [_package_row_to_summary(row) for row in rows]


@app.get("/api/packages/{package_id}")
async def package_detail(package_id: int):
    package = fetch_one(
        """
        SELECT
            p.npackage_id,
            p.cpackage_name,
            p.npackage_price,
            p.cpackage_monthly_amount,
            p.cpackage_quarterly_amount,
            p.cpackage_annual_amount,
            COALESCE(p.cpackage_other_description, '') AS cpackage_other_description,
            COALESCE(p.cpackage_inclusions, '') AS cpackage_inclusions,
            COALESCE(p.cpackage_pic, '') AS cpackage_pic,
            COALESCE(p.cpackage_free, '') AS cpackage_free,
            COALESCE((SELECT COUNT(*) FROM tbl_inclusion i WHERE i.npackage_id = p.npackage_id), 0) AS inclusion_count,
            COALESCE((
                SELECT STRING_AGG(DISTINCT i.cinclusion_category, ', ' ORDER BY i.cinclusion_category)
                FROM tbl_inclusion i
                WHERE i.npackage_id = p.npackage_id
            ), '') AS categories
        FROM tbl_package p
        WHERE p.npackage_id = %s
        LIMIT 1
        """,
        (package_id,),
    )

    if not package:
        raise HTTPException(status_code=404, detail="Package not found")

    inclusions = fetch_all(
        """
        SELECT
            ninclusion_id,
            npackage_id,
            cinclusion_category,
            cinclusion_benefits
        FROM tbl_inclusion
        WHERE npackage_id = %s
        ORDER BY cinclusion_category ASC, ninclusion_id ASC
        """,
        (package_id,),
    )

    return {
        "package": _package_row_to_summary(package),
        "inclusions": [_package_inclusion_row_to_summary(row) for row in inclusions],
    }


@app.post("/api/packages")
async def create_package(payload: PackageWriteRequest):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO tbl_package (
                    cpackage_name,
                    npackage_price,
                    cpackage_monthly_amount,
                    cpackage_quarterly_amount,
                    cpackage_annual_amount,
                    cpackage_other_description,
                    cpackage_inclusions,
                    cpackage_pic,
                    cpackage_free
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING npackage_id
                """,
                (
                    payload.cpackage_name,
                    payload.npackage_price,
                    payload.cpackage_monthly_amount,
                    payload.cpackage_quarterly_amount,
                    payload.cpackage_annual_amount,
                    payload.cpackage_other_description or "",
                    payload.cpackage_inclusions or "",
                    payload.cpackage_pic or "",
                    payload.cpackage_free or "",
                ),
            )
            created = _require_row(cur.fetchone(), "Package")
        conn.commit()

    return {"status": "created", "npackage_id": created["npackage_id"]}


@app.put("/api/packages/{package_id}")
async def update_package(package_id: int, payload: PackageWriteRequest):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE tbl_package
                SET cpackage_name = %s,
                    npackage_price = %s,
                    cpackage_monthly_amount = %s,
                    cpackage_quarterly_amount = %s,
                    cpackage_annual_amount = %s,
                    cpackage_other_description = %s,
                    cpackage_inclusions = %s,
                    cpackage_pic = %s,
                    cpackage_free = %s
                WHERE npackage_id = %s
                """,
                (
                    payload.cpackage_name,
                    payload.npackage_price,
                    payload.cpackage_monthly_amount,
                    payload.cpackage_quarterly_amount,
                    payload.cpackage_annual_amount,
                    payload.cpackage_other_description or "",
                    payload.cpackage_inclusions or "",
                    payload.cpackage_pic or "",
                    payload.cpackage_free or "",
                    package_id,
                ),
            )
        conn.commit()

    return {"status": "updated", "npackage_id": package_id}


@app.post("/api/packages/{package_id}/inclusions")
async def create_package_inclusion(package_id: int, payload: PackageInclusionWriteRequest):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO tbl_inclusion (
                    npackage_id,
                    cinclusion_category,
                    cinclusion_benefits
                ) VALUES (%s, %s, %s)
                RETURNING ninclusion_id
                """,
                (package_id, payload.cinclusion_category, payload.cinclusion_benefits),
            )
            created = _require_row(cur.fetchone(), "Package inclusion")
        conn.commit()

    return {"status": "created", "ninclusion_id": created["ninclusion_id"]}


@app.put("/api/inclusions/{inclusion_id}")
async def update_package_inclusion(inclusion_id: int, payload: PackageInclusionWriteRequest):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE tbl_inclusion
                SET cinclusion_category = %s,
                    cinclusion_benefits = %s
                WHERE ninclusion_id = %s
                """,
                (payload.cinclusion_category, payload.cinclusion_benefits, inclusion_id),
            )
        conn.commit()

    return {"status": "updated", "ninclusion_id": inclusion_id}


@app.get("/api/collections/recent")
async def recent_collections(request: Request, limit: int = Query(default=10, ge=1, le=100)):
    owner = _agent_owner_id(request)
    owner_clause = "WHERE c.id = %s" if owner is not None else ""
    params = ([owner, limit] if owner is not None else [limit])
    return fetch_all(
        f"""
        SELECT
            ROW_NUMBER() OVER (ORDER BY c.dcol_or_date DESC, c.ccol_or_number DESC) AS row_no,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            to_char(c.dcol_or_date, 'YYYY-MM-DD') AS or_date,
            c.ccol_or_number AS or_no,
            c.ncol_amount AS amount,
            COALESCE(c.c_comstatus, 'N/A') AS commission_status,
            COALESCE(c.isrecieved, 'N/A') AS status
        FROM tbl_collection c
        LEFT JOIN tbl_member m ON m.nmem_id = c.nmem_id
        LEFT JOIN tbl_package p ON p.npackage_id = m.npackage_id
        {owner_clause}
        ORDER BY c.dcol_or_date DESC, c.ccol_or_number DESC
        LIMIT %s
        """,
        tuple(params),
    )


@app.get("/api/collections/report")
async def collection_report(
    request: Request,
    q: str = Query(default=""),
    member_id: Optional[int] = Query(default=None),
    c_comstatus: Optional[str] = Query(default=None),
    isrecieved: Optional[str] = Query(default=None),
    date_from: Optional[str] = Query(default=None),
    date_to: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    filters = []
    params = []

    owner = _agent_owner_id(request)
    if owner is not None:
        filters.append("c.id = %s")
        params.append(owner)

    if q.strip():
        like_query = f"%{q.strip()}%"
        filters.append(
            """
            (
                CONCAT(
                    COALESCE(m.cmem_fname, ''),
                    ' ',
                    COALESCE(m.cmem_mname, ''),
                    ' ',
                    COALESCE(m.cmem_lname, ''),
                    ' ',
                    COALESCE(m.cmem_suffix, '')
                ) ILIKE %s
                OR COALESCE(c.ccol_or_number, '') ILIKE %s
                OR COALESCE(p.cpackage_name, '') ILIKE %s
            )
            """
        )
        params.extend([like_query, like_query, like_query])

    if member_id is not None:
        filters.append("c.nmem_id = %s")
        params.append(member_id)

    if c_comstatus:
        filters.append("COALESCE(c.c_comstatus, '') ILIKE %s")
        params.append(f"%{c_comstatus}%")

    if isrecieved:
        # The column holds three spellings -- 'Recieved', 'Received' and
        # 'Not Recieved'. A plain substring match cannot separate them, because
        # 'Not Recieved' CONTAINS 'Recieved': filtering for received payments
        # used to return all 121,495 rows instead of the 82,782 actually
        # received. Anchor on the "Not" prefix instead, which is unambiguous.
        wanted = isrecieved.strip().lower()
        if wanted in ("received", "recieved", "yes", "true"):
            filters.append("COALESCE(c.isrecieved, '') NOT ILIKE 'not%%' AND COALESCE(c.isrecieved, '') <> ''")
        elif wanted in ("not received", "not recieved", "not_received", "pending", "no", "false"):
            filters.append("COALESCE(c.isrecieved, '') ILIKE 'not%%'")
        else:
            filters.append("COALESCE(c.isrecieved, '') ILIKE %s")
            params.append(f"%{isrecieved}%")

    if date_from and date_to:
        filters.append("c.dcol_or_date BETWEEN %s::date AND %s::date")
        params.extend([date_from, date_to])
    elif date_from:
        filters.append("c.dcol_or_date >= %s::date")
        params.append(date_from)
    elif date_to:
        filters.append("c.dcol_or_date <= %s::date")
        params.append(date_to)

    where_clause = f"WHERE {' AND '.join(filters)}" if filters else ""

    sql = f"""
        SELECT
            ROW_NUMBER() OVER (ORDER BY c.dcol_or_date DESC, c.ccol_or_number DESC) AS row_no,
            c.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            COALESCE(p.npackage_price, 0) AS package_price,
            to_char(c.dcol_or_date, 'YYYY-MM-DD') AS or_date,
            c.ccol_or_number AS or_no,
            c.ncol_amount AS amount,
            COALESCE(c.c_comstatus, 'N/A') AS commission_status,
            COALESCE(c.isrecieved, 'N/A') AS status,
            COALESCE(NULLIF(c.payment_type, ''), 'Contribution') AS payment_type,
            CONCAT(
                COALESCE(cu.first_name, u.first_name, ''),
                CASE WHEN COALESCE(cu.middle_name, u.middle_name, '') <> '' THEN ' ' || COALESCE(cu.middle_name, u.middle_name) ELSE '' END,
                ' ',
                COALESCE(cu.last_name, u.last_name, ''),
                CASE WHEN COALESCE(cu.suffix, u.suffix, '') <> '' THEN ' ' || COALESCE(cu.suffix, u.suffix) ELSE '' END
            ) AS collector_name,
            {_COLLECTOR_LABEL_SQL} AS collector_label,
            COALESCE(NULLIF(substring(COALESCE(m.ncommission, '') from '[-+]?[0-9]*\\.?[0-9]+'), ''), '0')::numeric AS commission_rate,
            COALESCE(c.nagent_commission, 0) AS agent_commission_rate
        FROM tbl_collection c
        LEFT JOIN tbl_member m ON m.nmem_id = c.nmem_id
        LEFT JOIN tbl_member_package mp ON mp.nmp_id = c.nmp_id
        LEFT JOIN tbl_package p ON p.npackage_id = mp.npackage_id
        LEFT JOIN "user" cu ON cu.id = c.collector_user_id
        -- c.id is a user id, not an employee id: create_collection writes the
        -- same collector_id into both `id` and `collector_user_id`, and the FK
        -- on the column is REFERENCES "user"(id). Resolving it through
        -- tbl_employee.emp_id matched an unrelated person -- 120,817 rows
        -- recorded by user 554 (Marietto Kingsley Mata) rendered as employee
        -- 554 (JUN TRIGO).
        LEFT JOIN "user" u ON u.id = c.id{_COLLECTOR_LABEL_JOIN}
        {where_clause}
        ORDER BY c.dcol_or_date DESC, c.ccol_or_number DESC
        LIMIT %s OFFSET %s
    """

    rows = fetch_all(sql, (*params, limit, offset))

    # GROSS is what the members actually handed over. NET is what the chapel
    # keeps once both commissions are paid out of it, so it is computed per row
    # (each payment carries its own office and agent rate) and then summed --
    # applying an average rate to the total would be wrong whenever the rates
    # differ between payments, which they do.
    total_amount = 0.0
    total_commission = 0.0
    total_agent_commission = 0.0
    for row in rows:
        amount = _coerce_float(row["amount"])
        office = amount * _coerce_float(row["commission_rate"])
        agent = amount * _coerce_float(row["agent_commission_rate"])
        # Per-row figures so the grid can show the same breakdown as the totals.
        row["gross_amount"] = amount
        row["office_commission"] = office
        row["agent_commission"] = agent
        row["net_amount"] = amount - office - agent
        total_amount += amount
        total_commission += office
        total_agent_commission += agent

    total_net = total_amount - total_commission - total_agent_commission

    return {
        "rows": rows,
        "summary": {
            "total_rows": len(rows),
            "total_amount": total_amount,
            "total_commission": total_commission,
            "total_office_commission": total_commission,
            "total_agent_commission": total_agent_commission,
            # Gross = collected from members. Net = gross less both commissions.
            "total_gross": total_amount,
            "total_net": total_net,
        },
        "filters": {
            "q": q,
            "member_id": member_id,
            "c_comstatus": c_comstatus,
            "isrecieved": isrecieved,
            "date_from": date_from,
            "date_to": date_to,
        },
    }


@app.get("/api/collections/{or_number}")
async def collection_detail(or_number: str):
    row = fetch_one(
        """
        SELECT
            c.nmem_id,
            c.ncol_amount,
            c.ccol_or_number,
            to_char(c.dcol_or_date, 'YYYY-MM-DD') AS dcol_or_date,
            to_char(c.dcol_date_reg, 'YYYY-MM-DD') AS dcol_date_reg,
            c.id AS collector_id,
            COALESCE(c.c_comstatus, 'N/A') AS c_comstatus,
            COALESCE(c.isrecieved, 'N/A') AS isrecieved,
            c.nagent_commission AS agent_commission,
            COALESCE(NULLIF(c.payment_type, ''), 'Contribution') AS payment_type,
            c.member_signature,
            to_char(c.dsignature_at, 'YYYY-MM-DD HH24:MI') AS signed_at,
            c.nmp_id,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            COALESCE(p.npackage_price, 0) AS package_price,
            COALESCE(cu.first_name, u.first_name, '') AS first_name,
            COALESCE(cu.middle_name, u.middle_name, '') AS middle_name,
            COALESCE(cu.last_name, u.last_name, '') AS last_name,
            COALESCE(cu.suffix, u.suffix, '') AS suffix,
            """ + _COLLECTOR_LABEL_SQL + """ AS collector_label
        FROM tbl_collection c
        LEFT JOIN tbl_member m ON m.nmem_id = c.nmem_id
        LEFT JOIN tbl_member_package mp ON mp.nmp_id = c.nmp_id
        LEFT JOIN tbl_package p ON p.npackage_id = mp.npackage_id
        -- Same fix as the report query: prefer collector_user_id, then fall
        -- back to c.id read as the user id it actually is.
        LEFT JOIN "user" cu ON cu.id = c.collector_user_id
        LEFT JOIN "user" u ON u.id = c.id""" + _COLLECTOR_LABEL_JOIN + """
        WHERE c.ccol_or_number = %s
        LIMIT 1
        """,
        (or_number,),
    )

    if not row:
        raise HTTPException(status_code=404, detail="Collection not found")

    return row


@app.get("/api/master-data/entities")
async def master_data_entities():
    return [
        {"entity": entity, "title": config["title"]}
        for entity, config in MASTER_DATA_CONFIG.items()
    ]


@app.get("/api/master-data/{entity}/summary")
async def master_data_summary(entity: str):
    config = _master_data_config(entity)
    row = _master_data_summary_count(config)
    return {"entity": entity, "title": config["title"], "total_rows": row.get("total_rows", 0)}


@app.get("/api/master-data/{entity}/recent")
async def master_data_recent(entity: str, q: str = Query(default=""), limit: int = Query(default=50, ge=1, le=500), offset: int = Query(default=0, ge=0)):
    config = _master_data_config(entity)
    sql, params = _master_data_select_sql(config, q, limit, offset)
    return fetch_all(sql, params)


@app.get("/api/master-data/{entity}/{record_id}")
async def master_data_detail(entity: str, record_id: int):
    config = _master_data_config(entity)
    row = fetch_one(
        f"SELECT * FROM {config['table']} WHERE {config['pk']} = %s LIMIT 1",
        (record_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="Record not found")
    return row


@app.post("/api/master-data/{entity}")
async def master_data_create(entity: str, payload: dict):
    config = _master_data_config(entity)
    fields = _master_data_field_payload(config, payload)

    if not fields:
        raise HTTPException(status_code=400, detail="No fields were provided")

    column_names = list(fields.keys())
    placeholders = ", ".join(["%s"] * len(column_names))
    sql = f"INSERT INTO {config['table']} ({', '.join(column_names)}) VALUES ({placeholders}) RETURNING {config['pk']}"

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(sql, tuple(fields[column] for column in column_names))
            created = _require_row(cur.fetchone(), "Record")
        conn.commit()

    return {"status": "created", config["pk"]: created[config["pk"]]}


@app.put("/api/master-data/{entity}/{record_id}")
async def master_data_update(entity: str, record_id: int, payload: dict):
    config = _master_data_config(entity)
    fields = _master_data_field_payload(config, payload)

    if not fields:
        raise HTTPException(status_code=400, detail="No fields were provided")

    assignments = ", ".join([f"{column} = %s" for column in fields.keys()])
    sql = f"UPDATE {config['table']} SET {assignments} WHERE {config['pk']} = %s"

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(sql, tuple(fields[column] for column in fields.keys()) + (record_id,))
        conn.commit()

    return {"status": "updated", config["pk"]: record_id}


@app.delete("/api/master-data/{entity}/{record_id}")
async def master_data_delete(entity: str, record_id: int):
    config = _master_data_config(entity)

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"DELETE FROM {config['table']} WHERE {config['pk']} = %s",
                (record_id,),
            )
        conn.commit()

    return {"status": "deleted", config["pk"]: record_id}


_SIGNATURE_PREFIX = "data:image/png;base64,"
_SIGNATURE_MAX_CHARS = 1_500_000  # ~1.1 MB of PNG — far above a real ink trace


def _clean_signature(raw: Optional[str], *, required: bool) -> Optional[str]:
    """Validate a member's e-signature data URL before it is stored."""
    value = (raw or "").strip()
    if not value:
        if required:
            raise HTTPException(
                status_code=400,
                detail="The member's signature is required to record a payment.",
            )
        return None
    if not value.startswith(_SIGNATURE_PREFIX):
        raise HTTPException(status_code=400, detail="Signature must be a PNG data URL.")
    if len(value) > _SIGNATURE_MAX_CHARS:
        raise HTTPException(status_code=400, detail="Signature image is too large.")
    return value


@app.post("/api/collections")
async def create_collection(payload: CollectionWriteRequest, request: Request):
    # Who the payment is credited to. An explicit collector wins (the office
    # records payments on behalf of an agent who collected in the field); left
    # blank it falls back to whoever is signed in, so a payment is never
    # attributed to an unrelated account the way it was before.
    session_employee = getattr(request.state, "employee", None)
    collector_hint = payload.collector_id
    if collector_hint is None:
        collector_hint = (session_employee or {}).get("id")

    # Both statuses follow WHO saved the payment:
    #   • Receipt: money collected in the field (agent or collector) lands as
    #     "Pending" until a regular employee/admin confirms it was turned in;
    #     a payment taken at the office by employee/admin is "Received" already.
    #   • Commission: agent -> "Yes" (it earns the agent a commission, whose % the
    #     regular employee sets afterwards); everyone else -> "No" (not a commission).
    caller_role = (session_employee or {}).get("role")
    # agent_collector belongs here too: they collect in the field like an agent,
    # so their money is equally unconfirmed until the office counts it in.
    collected_in_field = caller_role in ("agent", "agent_collector", "collector")
    earns_commission = caller_role in ("agent", "agent_collector")
    if collected_in_field:
        # A field collection is ALWAYS Pending, whatever the client sent. Without
        # this an agent could post isrecieved="Received" straight to the API and
        # confirm their own remittance, which is exactly what the office check
        # exists to prevent.
        received_override = "Pending"
    else:
        received_override = payload.isrecieved or "Received"
    commission_override = payload.c_comstatus or ("Yes" if earns_commission else "No")
    payment_type = (payload.payment_type or "").strip() or "Contribution"
    signature = _clean_signature(payload.member_signature, required=True)

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            # Resolve which package this payment is for: the given nmp_id, else the
            # member's only/most-recent package.
            nmp_id = payload.nmp_id
            if nmp_id is None:
                mp = fetch_one(
                    "SELECT nmp_id FROM tbl_member_package WHERE nmem_id = %s ORDER BY nmp_id DESC LIMIT 1",
                    (payload.nmem_id,),
                )
                nmp_id = mp["nmp_id"] if mp else None

            context = _member_collection_context(conn, payload.nmem_id, nmp_id)
            collector_id = _resolve_collector_id(conn, collector_hint)
            commission_status, received_status, _ = _derive_collection_flags(
                context,
                payload.ncol_amount,
                commission_override,
                received_override,
            )

            or_date = _resolve_date_text(payload.dcol_or_date, "collection date", default_today=True)

            # Auto-generate the OR number when left blank. Uses an "OR" + 2-digit-year
            # prefix so system numbers (e.g. OR26000001) are clearly distinct from the
            # pre-printed receipt numbers a collector types in manually.
            or_number = (payload.ccol_or_number or "").strip()
            if len(or_number) > OR_NUMBER_MAX_LENGTH:
                raise HTTPException(
                    status_code=400,
                    detail=f"OR number cannot be longer than {OR_NUMBER_MAX_LENGTH} characters.",
                )
            if or_number:
                cur.execute("SELECT 1 FROM tbl_collection WHERE ccol_or_number = %s", (or_number,))
                if cur.fetchone():
                    # Otherwise this surfaced as a raw duplicate-key 500.
                    raise HTTPException(
                        status_code=409,
                        detail=f"OR number {or_number} is already used by another payment.",
                    )
            else:
                or_number = _next_serial(cur, "tbl_collection", "ccol_or_number", f"OR{date.today().year % 100:02d}", 6)

            cur.execute(
                """
                INSERT INTO tbl_collection (
                    nmem_id,
                    nmp_id,
                    ncol_amount,
                    ccol_or_number,
                    dcol_or_date,
                    dcol_date_reg,
                    id,
                    c_comstatus,
                    isrecieved,
                    nagent_commission,
                    collector_user_id,
                    payment_type,
                    member_signature,
                    dsignature_at
                ) VALUES (%s, %s, %s, %s, %s::date, %s::date, %s, %s, %s, %s, %s, %s, %s, now())
                RETURNING ccol_or_number
                """,
                (
                    payload.nmem_id,
                    nmp_id,
                    _coerce_float(payload.ncol_amount),
                    or_number,
                    or_date,
                    date.today().isoformat(),
                    collector_id,
                    commission_status,
                    received_status,
                    _coerce_float(payload.agent_commission) if payload.agent_commission is not None else None,
                    collector_id,  # the user.id of whoever recorded this payment
                    payment_type,
                    signature,
                ),
            )
            created = _require_row(cur.fetchone(), "Payment")

            # Let the member know a payment landed on their account.
            _notify_member(
                cur,
                payload.nmem_id,
                "payment",
                "Payment recorded",
                f"A {payment_type.lower()} payment of PHP {_coerce_float(payload.ncol_amount):,.2f} "
                f"was recorded on your account (OR {created['ccol_or_number']}).",
                "#payments",
            )

            # Field-collected payments come in as Pending — a regular employee
            # confirms the money was turned in (and sets an agent's commission),
            # so flag it for the office to action.
            if collected_in_field:
                mem = fetch_one(
                    "SELECT CONCAT(COALESCE(cmem_fname,''),' ',COALESCE(cmem_lname,'')) AS name FROM tbl_member WHERE nmem_id = %s",
                    (payload.nmem_id,),
                )
                member_name = ((mem or {}).get("name") or f"Member {payload.nmem_id}").strip()
                is_agent = caller_role == "agent"
                follow_up = (
                    "Confirm it and set the commission."
                    if is_agent
                    else "Confirm it once the money is turned in."
                )
                _notify_staff(
                    cur,
                    "employee",
                    "payment",
                    f"{caller_role.capitalize()} payment to confirm",
                    f"{'An' if is_agent else 'A'} {caller_role} recorded a PHP "
                    f"{_coerce_float(payload.ncol_amount):,.2f} payment for {member_name} "
                    f"(OR {created['ccol_or_number']}). {follow_up}",
                    "collections.html",
                )
        conn.commit()

    return {"status": "created", "ccol_or_number": created["ccol_or_number"]}


@app.put("/api/collections/{or_number}")
async def update_collection(or_number: str, payload: CollectionWriteRequest, request: Request):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            existing = fetch_one(
                """
                SELECT ccol_or_number, isrecieved, c_comstatus, payment_type, nmp_id,
                       id, collector_user_id
                FROM tbl_collection
                WHERE ccol_or_number = %s
                LIMIT 1
                """,
                (or_number,),
            )

            if not existing:
                raise HTTPException(status_code=404, detail="Collection not found")

            # The OR number is editable. It was previously only ever used in the
            # WHERE clause, so retyping it in the form appeared to save and then
            # silently kept the old number.
            new_or = (payload.ccol_or_number or "").strip() or or_number
            if len(new_or) > OR_NUMBER_MAX_LENGTH:
                # ccol_or_number is VARCHAR(10); without this the database raises
                # "value too long", which reached the user as a bare 500.
                raise HTTPException(
                    status_code=400,
                    detail=f"OR number cannot be longer than {OR_NUMBER_MAX_LENGTH} characters.",
                )
            if new_or != or_number:
                cur.execute("SELECT 1 FROM tbl_collection WHERE ccol_or_number = %s", (new_or,))
                if cur.fetchone():
                    raise HTTPException(
                        status_code=409,
                        detail=f"OR number {new_or} is already used by another payment.",
                    )

            nmp_id = payload.nmp_id if payload.nmp_id is not None else existing.get("nmp_id")
            context = _member_collection_context(conn, payload.nmem_id, nmp_id)
            # An explicit collector reassigns the payment; blank keeps whoever
            # recorded it. It must never fall through to "some other user" --
            # that is what silently re-credited payments to the lowest user id
            # in the table on every edit.
            collector_id = payload.collector_id
            if collector_id is None:
                collector_id = existing.get("collector_user_id") or existing.get("id")
            if collector_id is None:
                collector_id = _resolve_collector_id(conn, payload.collector_id)
            payment_type = (payload.payment_type or "").strip() or existing.get("payment_type") or "Contribution"
            # Optional on edit: a blank pad keeps the signature captured at payment time.
            signature = _clean_signature(payload.member_signature, required=False)
            # Preserve the existing statuses on edit — a regular employee editing an
            # agent's payment (to set the commission %) must not flip Yes/No or the
            # Pending/Received receipt state.
            # A field role may correct a payment's details but never its receipt
            # state: confirming money was turned in is the office's check on the
            # field, so their edit keeps whatever the payment already had.
            caller_role = (getattr(request.state, "employee", None) or {}).get("role")
            if caller_role in ("agent", "agent_collector", "collector"):
                received_keep = existing.get("isrecieved") or "Pending"
            else:
                received_keep = payload.isrecieved or existing.get("isrecieved") or "Pending"
            commission_keep = payload.c_comstatus or existing.get("c_comstatus") or "No"
            commission_status, received_status, _ = _derive_collection_flags(
                context,
                payload.ncol_amount,
                commission_keep,
                received_keep,
            )

            or_date = _resolve_date_text(payload.dcol_or_date, "collection date", default_today=True)

            cur.execute(
                """
                UPDATE tbl_collection
                SET
                    ccol_or_number = %s,
                    nmem_id = %s,
                    nmp_id = %s,
                    ncol_amount = %s,
                    dcol_or_date = %s::date,
                    dcol_date_reg = %s::date,
                    id = %s,
                    -- Both attribution columns move together. COALESCE here
                    -- would pin the old value and make a deliberate reassign
                    -- appear to save while changing nothing.
                    collector_user_id = %s,
                    c_comstatus = %s,
                    isrecieved = %s,
                    nagent_commission = %s,
                    payment_type = %s,
                    member_signature = COALESCE(%s::text, member_signature),
                    dsignature_at = CASE WHEN %s::text IS NULL THEN dsignature_at ELSE now() END
                WHERE ccol_or_number = %s
                RETURNING ccol_or_number
                """,
                (
                    new_or,
                    payload.nmem_id,
                    nmp_id,
                    _coerce_float(payload.ncol_amount),
                    or_date,
                    date.today().isoformat(),
                    collector_id,
                    collector_id,
                    commission_status,
                    received_status,
                    _coerce_float(payload.agent_commission) if payload.agent_commission is not None else None,
                    payment_type,
                    signature,
                    signature,
                    or_number,
                ),
            )
            updated = cur.fetchone()
            if not updated:
                # Previously this fell through and raised a TypeError, surfacing
                # as an opaque 500 instead of saying what went wrong.
                raise HTTPException(status_code=404, detail=f"Collection {or_number} could not be updated.")

            if new_or != or_number:
                # Claims reference the OR by value (no FK), so carry the rename
                # across or the claim silently loses its payment.
                cur.execute(
                    "UPDATE tbl_claims SET ccol_or_number = %s WHERE ccol_or_number = %s",
                    (new_or, or_number),
                )
        conn.commit()

    return {"status": "updated", "ccol_or_number": updated["ccol_or_number"]}


@app.delete("/api/collections/{or_number}")
async def delete_collection(or_number: str):
    """Remove a single payment. Deliberately one row at a time -- there is no
    bulk delete, and nothing here touches the member or their other payments."""
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT ccol_or_number, nmem_id, ncol_amount FROM tbl_collection"
                " WHERE ccol_or_number = %s LIMIT 1",
                (or_number,),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail=f"Payment {or_number} not found.")

            # Claims reference the OR by value with no FK, so a delete would
            # leave the claim pointing at a receipt that no longer exists.
            cur.execute("SELECT COUNT(*) AS n FROM tbl_claims WHERE ccol_or_number = %s", (or_number,))
            linked = cur.fetchone()["n"]
            if linked:
                raise HTTPException(
                    status_code=409,
                    detail=f"OR {or_number} is attached to {linked} claim(s). Detach it there first.",
                )

            cur.execute("DELETE FROM tbl_collection WHERE ccol_or_number = %s", (or_number,))
        conn.commit()

    return {
        "status": "deleted",
        "ccol_or_number": row["ccol_or_number"],
        "nmem_id": row["nmem_id"],
        "ncol_amount": float(row["ncol_amount"] or 0),
    }


@app.post("/api/collections/{or_number}/receive")
async def receive_collection(or_number: str, request: Request):
    """A regular employee/admin confirms a Pending payment as Received.
    Agents/collectors cannot confirm their own payments."""
    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    # Whoever collected in the field must not sign off on their own hand-over.
    if caller["role"] in ("agent", "collector"):
        raise HTTPException(status_code=403, detail="Only a regular employee or admin can mark a payment as received")

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE tbl_collection SET isrecieved = 'Received' WHERE ccol_or_number = %s RETURNING ccol_or_number",
                (or_number,),
            )
            updated = cur.fetchone()
        conn.commit()
    if not updated:
        raise HTTPException(status_code=404, detail="Collection not found")
    return {"status": "received", "ccol_or_number": updated["ccol_or_number"], "isrecieved": "Received"}


# ---------------------------------------------------------------------------
# Plan assignment / transfer between members
# ---------------------------------------------------------------------------
_PLAN_ASSIGNMENT_SELECT = """
    SELECT
        a.nassign_id,
        a.source_member_id,
        a.target_member_id,
        a.target_deceased,
        a.status,
        COALESCE(a.remarks, '') AS remarks,
        COALESCE(a.moved_payments, 0) AS moved_payments,
        to_char(a.created_at, 'YYYY-MM-DD HH24:MI') AS created_at,
        TRIM(CONCAT_WS(' ', sm.cmem_fname, sm.cmem_mname, sm.cmem_lname, sm.cmem_suffix)) AS source_name,
        TRIM(CONCAT_WS(' ', tm.cmem_fname, tm.cmem_mname, tm.cmem_lname, tm.cmem_suffix)) AS target_name,
        COALESCE(mp.cpackage_name, 'N/A') AS source_package
    FROM tbl_plan_assignment a
    LEFT JOIN tbl_member sm ON sm.nmem_id = a.source_member_id
    LEFT JOIN tbl_member tm ON tm.nmem_id = a.target_member_id
    LEFT JOIN tbl_package mp ON mp.npackage_id = a.package_id
"""


@app.get("/api/plan-assignments/summary")
async def plan_assignments_summary():
    _ensure_plan_assignment_table()
    return fetch_one(
        """
        SELECT
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'assigned' THEN 1 ELSE 0 END), 0) AS assigned,
            COALESCE(SUM(CASE WHEN status = 'transferrable' THEN 1 ELSE 0 END), 0) AS transferrable
        FROM tbl_plan_assignment
        """
    ) or {"total": 0, "assigned": 0, "transferrable": 0}


@app.get("/api/plan-assignments")
async def list_plan_assignments(
    q: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    _ensure_plan_assignment_table()
    where = ""
    params: list = []
    if q.strip():
        like = f"%{q.strip()}%"
        where = """
            WHERE TRIM(CONCAT_WS(' ', sm.cmem_fname, sm.cmem_lname)) ILIKE %s
               OR TRIM(CONCAT_WS(' ', tm.cmem_fname, tm.cmem_lname)) ILIKE %s
               OR CAST(a.source_member_id AS TEXT) ILIKE %s
               OR CAST(a.target_member_id AS TEXT) ILIKE %s
               OR a.status ILIKE %s
        """
        params = [like, like, like, like, like]
    params += [limit, offset]
    return fetch_all(
        f"{_PLAN_ASSIGNMENT_SELECT} {where} ORDER BY a.nassign_id DESC LIMIT %s OFFSET %s",
        tuple(params),
    )


@app.post("/api/plan-assignments")
async def create_plan_assignment(payload: PlanAssignmentRequest, request: Request):
    """Physically transfer a member's plan to another member and log it.

    Both cases move the source's package (and its payment history) to the target
    and clear the source's plan. If the target is deceased the transfer is
    "assigned" and the target is marked Rendered (the plan is used for them); if
    the target is alive it's "transferrable" and the target continues the plan.
    """
    _ensure_plan_assignment_table()
    if payload.source_member_id == payload.target_member_id:
        raise HTTPException(status_code=400, detail="Source and target members must be different")

    status = "assigned" if payload.target_deceased else "transferrable"
    session_employee = getattr(request.state, "employee", None)
    recorded_by = session_employee.get("id") if session_employee else None

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT nmem_id, npackage_id, cmem_status, cmem_mode_payment FROM tbl_member WHERE nmem_id = %s LIMIT 1",
                (payload.source_member_id,),
            )
            src = cur.fetchone()
            if not src:
                raise HTTPException(status_code=404, detail=f"The source member #{payload.source_member_id} does not exist")

            cur.execute("SELECT nmem_id FROM tbl_member WHERE nmem_id = %s LIMIT 1", (payload.target_member_id,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail=f"The target member #{payload.target_member_id} does not exist")

            if not src["npackage_id"]:
                raise HTTPException(status_code=400, detail="The source member has no plan (package) to transfer")

            moved_package = src["npackage_id"]
            # 1) Give the plan to the target. Deceased target -> Rendered (used for
            #    them); living target -> carry the plan's current status forward.
            target_status = "Rendered" if payload.target_deceased else (src["cmem_status"] or "Unrendered")
            cur.execute(
                """
                UPDATE tbl_member
                SET npackage_id = %s, cmem_mode_payment = %s, cmem_status = %s, dstatus_date = CURRENT_DATE
                WHERE nmem_id = %s
                """,
                (moved_package, src["cmem_mode_payment"], target_status, payload.target_member_id),
            )

            # 2) Move the plan's payment history to the target.
            cur.execute(
                "UPDATE tbl_collection SET nmem_id = %s WHERE nmem_id = %s",
                (payload.target_member_id, payload.source_member_id),
            )
            moved_payments = cur.rowcount

            # 3) The source no longer holds the plan.
            cur.execute(
                "UPDATE tbl_member SET npackage_id = NULL, cmem_status = 'Transferred', dstatus_date = CURRENT_DATE WHERE nmem_id = %s",
                (payload.source_member_id,),
            )

            # 4) Log the transfer.
            cur.execute(
                """
                INSERT INTO tbl_plan_assignment
                    (source_member_id, target_member_id, target_deceased, status, remarks, recorded_by, package_id, moved_payments)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING nassign_id
                """,
                (
                    payload.source_member_id,
                    payload.target_member_id,
                    payload.target_deceased,
                    status,
                    (payload.remarks or "").strip() or None,
                    recorded_by,
                    moved_package,
                    moved_payments,
                ),
            )
            created = _require_row(cur.fetchone(), "Plan assignment")
        conn.commit()
    return {
        "status": "created",
        "nassign_id": created["nassign_id"],
        "assignment_status": status,
        "moved_package_id": moved_package,
        "moved_payments": moved_payments,
    }


@app.delete("/api/plan-assignments/{assignment_id}")
async def delete_plan_assignment(assignment_id: int):
    _ensure_plan_assignment_table()
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM tbl_plan_assignment WHERE nassign_id = %s", (assignment_id,))
            deleted = cur.rowcount
        conn.commit()
    if not deleted:
        raise HTTPException(status_code=404, detail="Assignment not found")
    return {"status": "deleted", "nassign_id": assignment_id}


@app.get("/api/claims/summary")
async def claims_summary():
    row = fetch_one(
        """
        SELECT
            (SELECT COUNT(*) FROM tbl_claims) AS total_claims,
            (SELECT COUNT(*) FROM tbl_claims_endorsed_no_status) AS endorsed_claims,
            (SELECT COUNT(*) FROM tbl_claims_not_yet_endorsed) AS pending_claims,
            (SELECT COUNT(*) FROM tbl_claims_approved) AS approved_claims,
            (SELECT COUNT(*) FROM tbl_claims_denied) AS denied_claims,
            (SELECT COUNT(*) FROM tbl_crc) AS crc_reviews
        """
    )
    return row or {}


@app.get("/api/claims/endorsed")
async def claims_endorsed(limit: int = Query(default=25, ge=1, le=500), offset: int = Query(default=0, ge=0)):
    return fetch_all(
        _claim_select_sql("tbl_claims_endorsed_no_status") + " ORDER BY c.ddate_bas_received DESC NULLS LAST, c.nclaims_id DESC LIMIT %s OFFSET %s",
        (limit, offset),
    )


@app.get("/api/claims/pending")
async def claims_pending(limit: int = Query(default=25, ge=1, le=500), offset: int = Query(default=0, ge=0)):
    return fetch_all(
        _claim_select_sql("tbl_claims_not_yet_endorsed") + " ORDER BY c.ddate_bas_received DESC NULLS LAST, c.nclaims_id DESC LIMIT %s OFFSET %s",
        (limit, offset),
    )


@app.get("/api/claims/approved")
async def claims_approved(limit: int = Query(default=25, ge=1, le=500), offset: int = Query(default=0, ge=0)):
    return fetch_all(
        _claim_select_sql("tbl_claims_approved") + " ORDER BY c.ddate_crc_receive DESC NULLS LAST, c.nclaims_id DESC LIMIT %s OFFSET %s",
        (limit, offset),
    )


@app.get("/api/claims/denied")
async def claims_denied(limit: int = Query(default=25, ge=1, le=500), offset: int = Query(default=0, ge=0)):
    return fetch_all(
        _claim_select_sql("tbl_claims_denied") + " ORDER BY c.ddate_crc_receive DESC NULLS LAST, c.nclaims_id DESC LIMIT %s OFFSET %s",
        (limit, offset),
    )


# --- PhilHealth reference lookups (migrated from the legacy DB), used to drive
# the Claims CRC form pickers so hospital / illness / denial are chosen from real
# data instead of typed free-hand. Each supports a `q` search term. ---
@app.get("/api/claims/hospitals")
async def list_claim_hospitals(q: str = Query(default=""), limit: int = Query(default=50, ge=1, le=1000)):
    term = q.strip()
    if term:
        return fetch_all(
            "SELECT chospital_pmcc_no, chospital_name FROM tbl_hospital "
            "WHERE chospital_name ILIKE %s OR chospital_pmcc_no ILIKE %s "
            "ORDER BY chospital_name LIMIT %s",
            (f"%{term}%", f"%{term}%", limit),
        )
    return fetch_all("SELECT chospital_pmcc_no, chospital_name FROM tbl_hospital ORDER BY chospital_name LIMIT %s", (limit,))


@app.get("/api/claims/illnesses")
async def list_claim_illnesses(q: str = Query(default=""), limit: int = Query(default=50, ge=1, le=500)):
    term = q.strip()
    if term:
        return fetch_all(
            "SELECT cillness_code, cillness_desc FROM tbl_illness "
            "WHERE cillness_code ILIKE %s OR cillness_desc ILIKE %s "
            "ORDER BY cillness_code LIMIT %s",
            (f"%{term}%", f"%{term}%", limit),
        )
    return fetch_all("SELECT cillness_code, cillness_desc FROM tbl_illness ORDER BY cillness_code LIMIT %s", (limit,))


@app.get("/api/claims/denials")
async def list_claim_denials(q: str = Query(default=""), limit: int = Query(default=200, ge=1, le=2000)):
    term = q.strip()
    if term:
        return fetch_all(
            "SELECT ndenial_code, cdenial_desc FROM tbl_denial "
            "WHERE ndenial_code ILIKE %s OR cdenial_desc ILIKE %s "
            "ORDER BY cdenial_desc LIMIT %s",
            (f"%{term}%", f"%{term}%", limit),
        )
    return fetch_all("SELECT ndenial_code, cdenial_desc FROM tbl_denial ORDER BY cdenial_desc LIMIT %s", (limit,))


@app.get("/api/claims/endorsers")
async def claims_endorsers(request: Request):
    """Admin-only endorsement tracking: how many claims each employee has endorsed
    (and their total amount). Powers the admin's 'Endorsement Tracking' panel."""
    caller = _caller_identity(request)
    if not caller or caller["role"] != "admin":
        raise HTTPException(status_code=403, detail="Only administrators can view endorsement tracking")
    return fetch_all(
        """
        SELECT
            c.endorsed_by,
            NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name, u.suffix)), '') AS endorsed_by_name,
            u.username,
            COUNT(*) AS claim_count
        FROM tbl_claims c
        LEFT JOIN "user" u ON u.id = c.endorsed_by
        WHERE c.endorsed_by IS NOT NULL
        GROUP BY c.endorsed_by, u.first_name, u.middle_name, u.last_name, u.suffix, u.username
        ORDER BY claim_count DESC, endorsed_by_name ASC
        """
    )


@app.get("/api/claims/by-endorser/{endorsed_by}")
async def claims_by_endorser(endorsed_by: int, request: Request):
    """Admin-only: the claims a specific employee endorsed (drill-down from the
    endorsement-tracking panel)."""
    caller = _caller_identity(request)
    if not caller or caller["role"] != "admin":
        raise HTTPException(status_code=403, detail="Only administrators can view endorsement tracking")
    return fetch_all(
        _claim_select_sql("tbl_claims")
        + " WHERE c.endorsed_by = %s ORDER BY c.ddate_bas_received DESC NULLS LAST, c.nclaims_id DESC",
        (endorsed_by,),
    )


@app.get("/api/claims/crc")
async def claims_crc(limit: int = Query(default=25, ge=1, le=500), offset: int = Query(default=0, ge=0)):
    return fetch_all(
        """
        SELECT
            crc.ncrc_id,
            crc.nclaims_id,
            crc.ccase_number,
            crc.cstatus,
            to_char(crc.ddate_crc_receive, 'YYYY-MM-DD') AS ddate_crc_receive,
            to_char(crc.ddate_order_generation, 'YYYY-MM-DD') AS ddate_order_generation,
            COALESCE(crc.crc_remarks, '') AS crc_remarks,
            COALESCE(u.first_name, '') AS reviewer_first_name,
            COALESCE(u.middle_name, '') AS reviewer_middle_name,
            COALESCE(u.last_name, '') AS reviewer_last_name,
            COALESCE(u.suffix, '') AS reviewer_suffix,
            c.claimsnumber,
            c.cseries_number,
            CONCAT(
                COALESCE(c.cmembers_name, ''),
                CASE WHEN COALESCE(c.cmembers_mname, '') <> '' THEN ' ' || c.cmembers_mname ELSE '' END,
                ' ',
                COALESCE(c.cmembers_lname, '')
            ) AS member_name,
            COALESCE(h.chospital_name, c.chospital_pmcc_no) AS hospital_name
        FROM tbl_crc crc
        LEFT JOIN tbl_claims c ON c.nclaims_id = crc.nclaims_id
        LEFT JOIN tbl_hospital h ON h.chospital_pmcc_no = c.chospital_pmcc_no
        LEFT JOIN "user" u ON u.id = crc.id
        ORDER BY crc.ddate_crc_receive DESC NULLS LAST, crc.ncrc_id DESC
        LIMIT %s OFFSET %s
        """,
        (limit, offset),
    )


@app.get("/api/claims/{claim_id}")
async def claim_detail(claim_id: int):
    row = fetch_one(
        _claim_select_sql("tbl_claims") + " WHERE c.nclaims_id = %s LIMIT 1",
        (claim_id,),
    )

    if not row:
        raise HTTPException(status_code=404, detail="Claim not found")

    return _claim_row_to_summary(row)


_CLAIM_WRITE_COLUMNS = [
    "claimsnumber", "cseries_number", "nmem_id", "cmembers_pin",
    "cmembers_name", "cmembers_mname", "cmembers_lname",
    "cpatients_name", "cpatients_mname", "cpatients_lname",
    "chospital_pmcc_no", "ddate_admission", "ddate_discharge",
    "cillness_code", "ndenial_code", "cclaims_type",
    "ddate_bas_received", "cstatus", "chitp_partner", "ccase_number",
]
_CLAIM_DATE_COLUMNS = {"ddate_admission", "ddate_discharge", "ddate_bas_received"}


def _claim_write_values(data: dict) -> list:
    values = []
    for column in _CLAIM_WRITE_COLUMNS:
        raw = data.get(column)
        if column in _CLAIM_DATE_COLUMNS:
            values.append(_resolve_date_text(raw, column))
        elif isinstance(raw, str):
            values.append(raw.strip() or None)
        else:
            values.append(raw)
    return values


def _insert_claim(cur, data: dict, endorsed_by: Optional[int] = None) -> int:
    # Auto-generate the claim series number when blank (CS-YYYY-00001).
    if not (data.get("cseries_number") or "").strip():
        data["cseries_number"] = _next_serial(cur, "tbl_claims", "cseries_number", f"CS-{date.today().year}-", 5)
    # Auto-endorse on create: a new claim goes straight into the CRC queue, so
    # default the endorsement date to today (unless one was supplied) and record
    # who endorsed it. There is no separate "pending" step anymore.
    if not (data.get("ddate_bas_received") or "").strip():
        data["ddate_bas_received"] = date.today().isoformat()
    values = _claim_write_values(data)
    columns = list(_CLAIM_WRITE_COLUMNS) + ["endorsed_by"]
    values = values + [endorsed_by]
    placeholders = ", ".join(["%s"] * len(columns))
    cur.execute(
        f"INSERT INTO tbl_claims ({', '.join(columns)}) VALUES ({placeholders}) RETURNING nclaims_id",
        tuple(values),
    )
    return cur.fetchone()["nclaims_id"]


@app.post("/api/claims")
async def create_claim(payload: ClaimWriteRequest, request: Request):
    _ensure_claims_schema()
    data = payload.model_dump()
    if not (data.get("cseries_number") or data.get("claimsnumber") or data.get("cpatients_name") or data.get("cmembers_name")):
        raise HTTPException(status_code=400, detail="Provide at least a series number, transmittal, member, or patient name")
    session_employee = getattr(request.state, "employee", None)
    endorsed_by = session_employee.get("id") if session_employee else None
    # A new claim always starts PENDING (awaiting the CRC decision). Agents can
    # only file claims — they can never set the APPROVED/DENIED decision — so
    # their claims are forced to PENDING regardless of what was submitted.
    caller_role = (session_employee or {}).get("role")
    if caller_role == "agent" or not (data.get("cstatus") or "").strip():
        data["cstatus"] = "PENDING"
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            claim_id = _insert_claim(cur, data, endorsed_by=endorsed_by)
        conn.commit()
    return {"status": "created", "nclaims_id": claim_id}


@app.post("/api/claims/import")
async def import_claims(payload: dict, request: Request):
    """Bulk-import claims from a JSON body: {"claims": [ {..claim fields..}, ... ]}."""
    _ensure_claims_schema()
    rows = payload.get("claims") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or not rows:
        raise HTTPException(status_code=400, detail="Expected a non-empty 'claims' array")
    if len(rows) > 5000:
        raise HTTPException(status_code=400, detail="Import is limited to 5000 rows per request")

    session_employee = getattr(request.state, "employee", None)
    endorsed_by = session_employee.get("id") if session_employee else None
    created = 0
    errors = []
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            for index, row in enumerate(rows):
                if not isinstance(row, dict):
                    errors.append({"row": index, "error": "not an object"})
                    continue
                try:
                    _insert_claim(cur, ClaimWriteRequest(**row).model_dump(), endorsed_by=endorsed_by)
                    created += 1
                except HTTPException as exc:
                    errors.append({"row": index, "error": exc.detail})
                except Exception as exc:  # pragma: no cover - defensive
                    errors.append({"row": index, "error": str(exc)[:200]})
        conn.commit()
    return {"status": "imported", "created": created, "failed": len(errors), "errors": errors[:25]}


@app.put("/api/claims/{claim_id}")
async def update_claim(claim_id: int, payload: ClaimWriteRequest, request: Request):
    _ensure_claims_schema()
    existing = fetch_one("SELECT nclaims_id, cstatus FROM tbl_claims WHERE nclaims_id = %s LIMIT 1", (claim_id,))
    if not existing:
        raise HTTPException(status_code=404, detail="Claim not found")
    data = payload.model_dump()
    # Agents may edit claim details but never the CRC decision — keep the existing
    # status when an agent saves.
    if (getattr(request.state, "employee", None) or {}).get("role") == "agent":
        data["cstatus"] = existing.get("cstatus")
    values = _claim_write_values(data)
    set_clause = ", ".join(f"{c} = %s" for c in _CLAIM_WRITE_COLUMNS)
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(f"UPDATE tbl_claims SET {set_clause} WHERE nclaims_id = %s", tuple(values + [claim_id]))
        conn.commit()
    return {"status": "updated", "nclaims_id": claim_id}


@app.delete("/api/claims/{claim_id}")
async def delete_claim(claim_id: int):
    _ensure_claims_schema()
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM tbl_crc WHERE nclaims_id = %s", (claim_id,))
            cur.execute("DELETE FROM tbl_claims WHERE nclaims_id = %s", (claim_id,))
            deleted = cur.rowcount
        conn.commit()
    if not deleted:
        raise HTTPException(status_code=404, detail="Claim not found")
    return {"status": "deleted", "nclaims_id": claim_id}


def _assert_can_decide_claims(request: Request) -> None:
    """The CRC decision (APPROVED/DENIED) is a committee action — agents may file
    claims but never record a decision."""
    if (getattr(request.state, "employee", None) or {}).get("role") == "agent":
        raise HTTPException(status_code=403, detail="Agents cannot record CRC decisions")


@app.post("/api/claims/crc")
async def create_crc_review(payload: ClaimReviewRequest, request: Request):
    _assert_can_decide_claims(request)
    return _save_crc_review(payload)


@app.put("/api/claims/crc/{claim_id}")
async def update_crc_review(claim_id: int, payload: ClaimReviewRequest, request: Request):
    _assert_can_decide_claims(request)
    if claim_id != payload.nclaims_id:
        raise HTTPException(status_code=400, detail="Claim ID mismatch")
    return _save_crc_review(payload)


def _save_crc_review(payload: ClaimReviewRequest):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            claim = fetch_one(
                """
                SELECT nclaims_id, claimsnumber, ccase_number, cstatus, crc_remarks
                FROM tbl_claims
                WHERE nclaims_id = %s
                LIMIT 1
                """,
                (payload.nclaims_id,),
            )

            if not claim:
                raise HTTPException(status_code=404, detail="Claim not found")

            ccase_number = (payload.ccase_number or claim["ccase_number"] or "").strip()
            if not ccase_number:
                # Auto-assign a case number when the reviewer leaves it blank.
                ccase_number = _next_serial(cur, "tbl_crc", "ccase_number", f"CASE-{date.today().year}-", 5)
            cstatus = (payload.cstatus or claim["cstatus"] or "").strip().upper() or "PENDING"
            crc_remarks = payload.crc_remarks or claim["crc_remarks"] or ""
            ddate_crc_receive = _resolve_date_text(payload.ddate_crc_receive, "CRC receive date", default_today=True)
            ddate_order_generation = _resolve_date_text(payload.ddate_order_generation, "CRC order generation date", default_today=True)
            reviewer_id = payload.reviewer_id or 1

            existing_crc = fetch_one(
                "SELECT ncrc_id FROM tbl_crc WHERE nclaims_id = %s LIMIT 1",
                (payload.nclaims_id,),
            )

            if existing_crc:
                cur.execute(
                    """
                    UPDATE tbl_crc
                    SET ccase_number = %s,
                        cstatus = %s,
                        ddate_crc_receive = %s::date,
                        ddate_order_generation = %s::date,
                        crc_remarks = %s,
                        id = %s
                    WHERE nclaims_id = %s
                    """,
                    (
                        ccase_number,
                        cstatus,
                        ddate_crc_receive,
                        ddate_order_generation,
                        crc_remarks,
                        reviewer_id,
                        payload.nclaims_id,
                    ),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO tbl_crc (
                        ddate_crc_receive,
                        ccase_number,
                        cstatus,
                        ddate_order_generation,
                        crc_remarks,
                        nclaims_id,
                        id
                    ) VALUES (%s::date, %s, %s, %s::date, %s, %s, %s)
                    """,
                    (
                        ddate_crc_receive,
                        ccase_number,
                        cstatus,
                        ddate_order_generation,
                        crc_remarks,
                        payload.nclaims_id,
                        reviewer_id,
                    ),
                )

            cur.execute(
                """
                UPDATE tbl_claims
                SET ccase_number = %s,
                    cstatus = %s,
                    ddate_crc_receive = %s::date,
                    ddate_order_generation = %s::date,
                    crc_remarks = %s
                WHERE nclaims_id = %s
                """,
                (
                    ccase_number,
                    cstatus,
                    ddate_crc_receive,
                    ddate_order_generation,
                    crc_remarks,
                    payload.nclaims_id,
                ),
            )

        conn.commit()

    return {
        "status": "saved",
        "nclaims_id": payload.nclaims_id,
        "cstatus": cstatus,
        "ccase_number": ccase_number,
    }


@app.get("/api/members/recent")
async def recent_members(
    request: Request,
    limit: int = Query(default=20, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    membership_type: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    approval: Optional[str] = Query(default=None),
    payment_status: Optional[str] = Query(default=None),
):
    owner = _agent_owner_id(request)
    clauses = []
    lead: list = []
    if owner is not None:
        clauses.append("m.id = %s")
        lead.append(owner)
    # 'old' / 'new'. Legacy rows may be NULL or blank, which the app treats as
    # 'old' everywhere else, so match that here rather than dropping them.
    wanted_type = (membership_type or "").strip().lower()
    if wanted_type == "new":
        clauses.append("LOWER(COALESCE(m.cmem_membership_type, '')) = 'new'")
    elif wanted_type == "old":
        clauses.append("LOWER(COALESCE(NULLIF(m.cmem_membership_type, ''), 'old')) = 'old'")
    # Plan status. Anchored on the prefix so 'unrendered' cannot be swallowed by
    # a 'rendered' match, and so 'Rendered'/'Unrendered' variants all land.
    wanted_status = (status or "").strip().lower()
    if wanted_status == "rendered":
        clauses.append("COALESCE(m.cmem_status,'') ILIKE 'rendered%%'")
    elif wanted_status == "unrendered":
        clauses.append("COALESCE(m.cmem_status,'') ILIKE 'unrendered%%'")
    # Approval state, so the office can work the queue of field enrolments.
    wanted_approval = (approval or "").strip().lower()
    if wanted_approval in ("pending", "approved", "declined"):
        clauses.append("LOWER(COALESCE(m.cmem_approval_status, 'approved')) = %s")
        lead.append(wanted_approval)
    wanted_payment = (payment_status or "").strip().lower()
    paid_expression = "COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE nmem_id = m.nmem_id), 0)"
    if wanted_payment == "fully_paid":
        clauses.append(f"COALESCE(p.npackage_price, 0) > 0 AND {paid_expression} + 0.005 >= COALESCE(p.npackage_price, 0)")
    elif wanted_payment == "not_fully_paid":
        clauses.append(f"(COALESCE(p.npackage_price, 0) <= 0 OR {paid_expression} + 0.005 < COALESCE(p.npackage_price, 0))")
    owner_clause = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    params = lead + [limit, offset]
    return fetch_all(
        f"""
        SELECT
            m.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(m.cmem_gender, 'N/A') AS gender,
            COALESCE(m.cmem_civilstatus, 'N/A') AS civil_status,
            COALESCE(to_char(m.dmem_dateofmembership, 'YYYY-MM-DD'), '') AS membership_date,
            COALESCE(to_char(m.dmem_birhdate, 'YYYY-MM-DD'), '') AS birthdate,
            COALESCE(m.cmem_status, 'N/A') AS status,
            COALESCE(m.cmem_membership_type, 'old') AS membership_type,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            COALESCE(m.ncommission, '0') AS commission,
            -- Agent the member is booked under (tbl_member.id -> "user").
            m.id AS agent_user_id,
            NULLIF(TRIM(CONCAT(COALESCE(a.first_name,''), ' ', COALESCE(a.last_name,''))), '') AS agent_name,
            -- Office staff show as their collection table, agents by name.
            NULLIF(TRIM({_AGENT_LABEL_SQL}), '') AS agent_label,
            COALESCE(ap.cpost_name,'') AS agent_position,
            -- When the package was actually used. dstatus_date is a generic
            -- "status changed on" date, so it is only meaningful as a rendered
            -- date when the member is in fact Rendered.
            CASE WHEN COALESCE(m.cmem_status,'') ILIKE 'rendered%%'
                 THEN to_char(m.dstatus_date, 'YYYY-MM-DD') END AS rendered_date,
            COALESCE(m.cmem_series_no, '') AS series_no,
            COALESCE(m.cmem_approval_status, 'Approved') AS approval_status,
            -- Age in whole years, derived so it can never drift out of date the
            -- way a stored number would.
            CASE WHEN m.dmem_birhdate IS NOT NULL
                 THEN date_part('year', age(m.dmem_birhdate))::int END AS age
        FROM tbl_member m
        LEFT JOIN tbl_package p ON p.npackage_id = m.npackage_id
        LEFT JOIN "user" a ON a.id = m.id
        LEFT JOIN tbl_position ap ON ap.npost_id = a.npost_id
        {owner_clause}
        ORDER BY m.dmem_dateofmembership DESC NULLS LAST, m.nmem_id DESC
        LIMIT %s OFFSET %s
        """,
        tuple(params),
    )


@app.get("/api/members/search")
async def search_members(
    request: Request,
    q: str = Query(default=""),
    limit: int = Query(default=20, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    membership_type: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    approval: Optional[str] = Query(default=None),
    payment_status: Optional[str] = Query(default=None),
):
    query_text = f"%{q.strip()}%"
    owner = _agent_owner_id(request)
    # name, nmem_id, series (as stored), series (unpadded), status, package
    params = [query_text, query_text, query_text, query_text, query_text, query_text]
    extra = []
    if owner is not None:
        extra.append("m.id = %s")
        params.append(owner)
    wanted_type = (membership_type or "").strip().lower()
    if wanted_type == "new":
        extra.append("LOWER(COALESCE(m.cmem_membership_type, '')) = 'new'")
    elif wanted_type == "old":
        extra.append("LOWER(COALESCE(NULLIF(m.cmem_membership_type, ''), 'old')) = 'old'")
    # Plan status, anchored on the prefix (see recent_members).
    wanted_status = (status or "").strip().lower()
    if wanted_status == "rendered":
        extra.append("COALESCE(m.cmem_status,'') ILIKE 'rendered%%'")
    elif wanted_status == "unrendered":
        extra.append("COALESCE(m.cmem_status,'') ILIKE 'unrendered%%'")
    # Approval state (see recent_members).
    wanted_approval = (approval or "").strip().lower()
    if wanted_approval in ("pending", "approved", "declined"):
        extra.append("LOWER(COALESCE(m.cmem_approval_status, 'approved')) = %s")
        params.append(wanted_approval)
    wanted_payment = (payment_status or "").strip().lower()
    paid_expression = "COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE nmem_id = m.nmem_id), 0)"
    if wanted_payment == "fully_paid":
        extra.append(f"COALESCE(p.npackage_price, 0) > 0 AND {paid_expression} + 0.005 >= COALESCE(p.npackage_price, 0)")
    elif wanted_payment == "not_fully_paid":
        extra.append(f"(COALESCE(p.npackage_price, 0) <= 0 OR {paid_expression} + 0.005 < COALESCE(p.npackage_price, 0))")
    owner_clause = ("AND " + " AND ".join(extra)) if extra else ""
    params.append(limit)
    params.append(offset)

    return fetch_all(
        f"""
        SELECT
            m.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(m.cmem_gender, 'N/A') AS gender,
            COALESCE(m.cmem_civilstatus, 'N/A') AS civil_status,
            COALESCE(to_char(m.dmem_dateofmembership, 'YYYY-MM-DD'), '') AS membership_date,
            COALESCE(to_char(m.dmem_birhdate, 'YYYY-MM-DD'), '') AS birthdate,
            COALESCE(m.cmem_status, 'N/A') AS status,
            COALESCE(m.cmem_membership_type, 'old') AS membership_type,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            COALESCE(m.ncommission, '0') AS commission,
            -- Agent the member is booked under (tbl_member.id -> "user").
            m.id AS agent_user_id,
            NULLIF(TRIM(CONCAT(COALESCE(a.first_name,''), ' ', COALESCE(a.last_name,''))), '') AS agent_name,
            -- Office staff show as their collection table, agents by name.
            NULLIF(TRIM({_AGENT_LABEL_SQL}), '') AS agent_label,
            COALESCE(ap.cpost_name,'') AS agent_position,
            -- Only meaningful as a rendered date when the member is Rendered.
            CASE WHEN COALESCE(m.cmem_status,'') ILIKE 'rendered%%'
                 THEN to_char(m.dstatus_date, 'YYYY-MM-DD') END AS rendered_date,
            COALESCE(m.cmem_series_no, '') AS series_no,
            COALESCE(m.cmem_approval_status, 'Approved') AS approval_status,
            -- Age in whole years, derived so it can never drift out of date the
            -- way a stored number would.
            CASE WHEN m.dmem_birhdate IS NOT NULL
                 THEN date_part('year', age(m.dmem_birhdate))::int END AS age
        FROM tbl_member m
        LEFT JOIN tbl_package p ON p.npackage_id = m.npackage_id
        LEFT JOIN "user" a ON a.id = m.id
        LEFT JOIN tbl_position ap ON ap.npost_id = a.npost_id
        WHERE
            (CONCAT(
                COALESCE(m.cmem_fname, ''),
                ' ',
                COALESCE(m.cmem_mname, ''),
                ' ',
                COALESCE(m.cmem_lname, ''),
                ' ',
                COALESCE(m.cmem_suffix, '')
            ) ILIKE %s
            OR CAST(m.nmem_id AS TEXT) ILIKE %s
            -- Series number, both as stored ("000311") and without the padding
            -- ("311"), so either way of typing it finds the member.
            OR COALESCE(m.cmem_series_no, '') ILIKE %s
            OR LTRIM(COALESCE(m.cmem_series_no, ''), '0') ILIKE %s
            OR COALESCE(m.cmem_status, '') ILIKE %s
            OR COALESCE(p.cpackage_name, '') ILIKE %s)
            {owner_clause}
        ORDER BY m.dmem_dateofmembership DESC NULLS LAST, m.nmem_id DESC
        LIMIT %s OFFSET %s
        """,
        tuple(params),
    )


@app.get("/api/members/next-id")
async def next_member_id():
    """Preview the id a member would get if the form's Member ID is left blank.

    Declared before /api/members/{member_id} routes so the literal path wins.
    This is a preview, not a reservation: two people adding a member at the same
    moment see the same number, and whoever saves second gets the following one.
    """
    # Predict what the SEQUENCE will hand out, not merely max+1: the two can
    # drift apart (setval is not rolled back by a transaction, so a stray call
    # leaves the sequence permanently ahead), and a hint that disagrees with the
    # id actually assigned is worse than no hint.
    row = fetch_one(
        """
        SELECT GREATEST(
                 (SELECT COALESCE(MAX(nmem_id), 0) FROM tbl_member),
                 (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END
                    FROM tbl_member_nmem_id_seq)
               ) + 1 AS next_id
        """
    )
    return {"next_id": int(row["next_id"]) if row and row.get("next_id") is not None else 1}


@app.post("/api/members")
async def create_member(payload: MemberWriteRequest, request: Request):
    birthdate = _resolve_date_text(payload.dmem_birhdate, "birth date")
    if birthdate is None:
        raise HTTPException(status_code=400, detail="Birth date is required")

    membership_date = _resolve_date_text(
        payload.dmem_dateofmembership, "membership date", default_today=True
    )

    # Who the member is booked under. An explicit agent wins (the office enrols
    # a member an agent brought in); left blank it falls back to whoever is
    # signed in, so a member is never filed under an unrelated account.
    session_employee = getattr(request.state, "employee", None)
    recorded_by_hint = payload.agent_user_id
    if recorded_by_hint is None:
        recorded_by_hint = (session_employee or {}).get("id")
    if recorded_by_hint is None:
        recorded_by_hint = payload.recorded_by

    if payload.agent_user_id is not None:
        if not fetch_one('SELECT 1 FROM "user" WHERE id = %s LIMIT 1', (payload.agent_user_id,)):
            raise HTTPException(status_code=400, detail="That agent account does not exist.")

    # A member enrolled in the field is a request, not a finished record: the
    # office checks the paperwork before it counts. Enrolments taken at the desk
    # by an employee or admin are approved as they are saved.
    caller_role = (session_employee or {}).get("role")
    approval_status = "Pending" if caller_role in ("agent", "agent_collector") else "Approved"

    # A blank member id lets the sequence pick the next one. A supplied id is
    # used verbatim, which is how an old member keeps their original number.
    requested_id = payload.nmem_id
    if requested_id is not None and requested_id <= 0:
        raise HTTPException(status_code=400, detail="Member ID must be a positive whole number.")

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        recorded_by = _resolve_recording_user_id(conn, recorded_by_hint)

        with conn.cursor() as cur:
            if requested_id is not None:
                cur.execute("SELECT 1 FROM tbl_member WHERE nmem_id = %s", (requested_id,))
                if cur.fetchone():
                    raise HTTPException(
                        status_code=409,
                        detail=f"Member ID {requested_id} is already taken. Leave it blank to auto-assign.",
                    )

            # Series number is scoped to the membership type, so "000001" may
            # legitimately exist once as an old member and once as a new one.
            membership_type = (payload.cmem_membership_type or "old").strip() or "old"
            series = (payload.cmem_series_no or "").strip()
            if series:
                cur.execute(
                    """
                    SELECT nmem_id, cmem_fname || ' ' || cmem_lname AS name
                    FROM tbl_member
                    WHERE cmem_series_no = %s
                      AND LOWER(COALESCE(NULLIF(cmem_membership_type,''),'old')) = LOWER(%s)
                    LIMIT 1
                    """,
                    (series, membership_type),
                )
                clash = cur.fetchone()
                if clash:
                    raise HTTPException(
                        status_code=409,
                        detail=(f"Series {series} is already used by {clash['name']} "
                                f"(#{clash['nmem_id']}) in the {membership_type} series."),
                    )
            else:
                series = _next_member_series(cur, membership_type)

            id_column = "nmem_id, " if requested_id is not None else ""
            id_value = "%s, " if requested_id is not None else ""
            lead_params = [requested_id] if requested_id is not None else []

            cur.execute(
                f"""
                INSERT INTO tbl_member (
                    {id_column}cmem_fname, cmem_mname, cmem_lname, cmem_suffix,
                    cmem_gender, cmem_civilstatus, dmem_birhdate,
                    dmem_dateofmembership, dmem_daterecorded, cmem_placeofbirth,
                    cmem_contactnumber1, cmem_contactnumber2, cmem_height, cmem_weight,
                    cmem_houseblocknumber, cmem_street, cmem_sub_village,
                    cmem_brgy, cmem_city, cmem_province, cmem_zipcode,
                    id, npackage_id, cmem_mode_payment, cmem_status, ncommission, cmem_membership_type,
                    cmem_series_no, cmem_approval_status
                ) VALUES (
                    {id_value}%s, %s, %s, %s,
                    %s, %s, %s,
                    %s, CURRENT_DATE, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s, %s, %s
                )
                RETURNING nmem_id, cmem_series_no, cmem_approval_status
                """,
                tuple(lead_params + [
                    payload.cmem_fname, payload.cmem_mname, payload.cmem_lname, payload.cmem_suffix,
                    payload.cmem_gender, payload.cmem_civilstatus, birthdate,
                    membership_date, payload.cmem_placeofbirth,
                    payload.cmem_contactnumber1, payload.cmem_contactnumber2, payload.cmem_height, payload.cmem_weight,
                    payload.cmem_houseblocknumber, payload.cmem_street, payload.cmem_sub_village,
                    payload.cmem_brgy, payload.cmem_city, payload.cmem_province, payload.cmem_zipcode,
                    recorded_by, payload.npackage_id, payload.cmem_mode_payment, payload.cmem_status, payload.ncommission,
                    membership_type,
                    series,
                    approval_status,
                ]),
            )

            if requested_id is not None:
                # An explicit id bypasses the sequence, so realign it to the
                # highest id present. Without this, typing the very id the
                # sequence was about to hand out makes the NEXT auto-assigned
                # member fail on a duplicate primary key.
                cur.execute(
                    "SELECT setval(pg_get_serial_sequence('tbl_member', 'nmem_id'),"
                    " GREATEST((SELECT MAX(nmem_id) FROM tbl_member), 1), true)"
                )
            created = _require_row(cur.fetchone(), "Member")
            # A member owns packages via tbl_member_package — create the first one
            # from the package chosen at signup (if any).
            if payload.npackage_id:
                cur.execute(
                    """
                    INSERT INTO tbl_member_package
                        (nmem_id, npackage_id, cmem_status, dmem_dateofmembership, dstatus_date, cmem_mode_payment, ncommission, recorded_by)
                    VALUES (%s, %s, %s, %s::date, %s::date, %s, %s, %s)
                    """,
                    (created["nmem_id"], payload.npackage_id, (payload.cmem_status or "Active"),
                     membership_date, membership_date, payload.cmem_mode_payment, payload.ncommission, recorded_by),
                )
                # A newly registered lay-away is a new account for collectors to service.
                pkg = fetch_one("SELECT cpackage_name FROM tbl_package WHERE npackage_id = %s", (payload.npackage_id,))
                new_name = " ".join(p for p in [payload.cmem_fname, payload.cmem_lname] if p) or f"Member {created['nmem_id']}"
                _notify_staff(
                    cur,
                    "collector",
                    "member",
                    "New member to collect",
                    f"New member {new_name} registered with the {(pkg or {}).get('cpackage_name', 'a')} package.",
                    "members.html",
                )
        conn.commit()

    return {
        "status": "created",
        "nmem_id": created["nmem_id"],
        "cmem_series_no": created.get("cmem_series_no"),
    }


@app.put("/api/members/{member_id}")
async def update_member(member_id: int, payload: MemberWriteRequest):
    birthdate = _resolve_date_text(payload.dmem_birhdate, "birth date")
    if birthdate is None:
        raise HTTPException(status_code=400, detail="Birth date is required")

    membership_date = _resolve_date_text(payload.dmem_dateofmembership, "membership date")
    rendered_date = _resolve_date_text(payload.dstatus_date, "rendered date")

    existing = fetch_one(
        "SELECT nmem_id, cmem_membership_type, cmem_series_no FROM tbl_member WHERE nmem_id = %s LIMIT 1", (member_id,)
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Member not found")

    membership_type = (payload.cmem_membership_type or existing.get("cmem_membership_type") or "old").strip() or "old"
    series = (payload.cmem_series_no or "").strip() or None
    if series:
        clash = fetch_one(
            """
            SELECT nmem_id, cmem_fname || ' ' || cmem_lname AS name
            FROM tbl_member
            WHERE cmem_series_no = %s
              AND LOWER(COALESCE(NULLIF(cmem_membership_type,''),'old')) = LOWER(%s)
              AND nmem_id <> %s
            LIMIT 1
            """,
            (series, membership_type, member_id),
        )
        if clash:
            raise HTTPException(
                status_code=409,
                detail=(f"Reference ID {series} is already used by {clash['name']} "
                        f"(#{clash['nmem_id']}) in the {membership_type} series."),
            )

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE tbl_member SET
                    cmem_fname = %s, cmem_mname = %s, cmem_lname = %s, cmem_suffix = %s,
                    cmem_gender = %s, cmem_civilstatus = %s, dmem_birhdate = %s,
                    dmem_dateofmembership = %s, cmem_placeofbirth = %s,
                    dstatus_date = %s,
                    cmem_contactnumber1 = %s, cmem_contactnumber2 = %s, cmem_height = %s, cmem_weight = %s,
                    cmem_houseblocknumber = %s, cmem_street = %s, cmem_sub_village = %s,
                    cmem_brgy = %s, cmem_city = %s, cmem_province = %s, cmem_zipcode = %s,
                    npackage_id = %s, cmem_mode_payment = %s, cmem_status = %s, ncommission = %s,
                    cmem_membership_type = COALESCE(%s, cmem_membership_type),
                    cmem_series_no = %s
                WHERE nmem_id = %s
                RETURNING nmem_id
                """,
                (
                    payload.cmem_fname, payload.cmem_mname, payload.cmem_lname, payload.cmem_suffix,
                    payload.cmem_gender, payload.cmem_civilstatus, birthdate,
                    membership_date, payload.cmem_placeofbirth, rendered_date,
                    payload.cmem_contactnumber1, payload.cmem_contactnumber2, payload.cmem_height, payload.cmem_weight,
                    payload.cmem_houseblocknumber, payload.cmem_street, payload.cmem_sub_village,
                    payload.cmem_brgy, payload.cmem_city, payload.cmem_province, payload.cmem_zipcode,
                    payload.npackage_id, payload.cmem_mode_payment, payload.cmem_status, payload.ncommission,
                    payload.cmem_membership_type,
                    series,
                    member_id,
                ),
            )
            updated = _require_row(cur.fetchone(), "Member")
        conn.commit()

    return {"status": "updated", "nmem_id": updated["nmem_id"]}


class MemberApprovalRequest(BaseModel):
    status: str  # "Approved" or "Declined"


@app.put("/api/members/{member_id}/approval")
async def update_member_approval(member_id: int, payload: MemberApprovalRequest, request: Request):
    """Approve or decline a member an agent enrolled in the field.

    Only the office decides this. Field roles cannot reach the route at all --
    _field_role_write_block refuses every write outside their allowlist -- and
    the check here means the rule holds even if that allowlist ever widens.
    """
    status = (payload.status or "").strip().title()
    if status not in ("Approved", "Declined"):
        raise HTTPException(status_code=400, detail="Status must be Approved or Declined")

    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if caller.get("role") in ("agent", "agent_collector", "collector"):
        raise HTTPException(
            status_code=403,
            detail="Only a regular employee or an administrator can approve a member.",
        )

    existing = fetch_one(
        "SELECT nmem_id, COALESCE(cmem_approval_status,'Approved') AS approval_status"
        " FROM tbl_member WHERE nmem_id = %s LIMIT 1",
        (member_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Member not found")

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE tbl_member SET cmem_approval_status = %s, dmem_approved_at = now(),"
                " nmem_approved_by = %s WHERE nmem_id = %s"
                " RETURNING nmem_id, cmem_approval_status",
                (status, caller.get("id"), member_id),
            )
            updated = _require_row(cur.fetchone(), "Member")
        conn.commit()
    return {
        "status": "updated",
        "id": updated["nmem_id"],
        "approval_status": updated["cmem_approval_status"],
        "previous": existing["approval_status"],
    }


@app.put("/api/members/{member_id}/status")
async def update_member_status(member_id: int, payload: MemberStatusRequest):
    status_date = _resolve_date_text(payload.dstatus_date, "status date", default_today=True)

    existing = fetch_one(
        "SELECT nmem_id FROM tbl_member WHERE nmem_id = %s LIMIT 1", (member_id,)
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Member not found")

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE tbl_member
                SET cmem_status = %s, dstatus_date = %s
                WHERE nmem_id = %s
                RETURNING nmem_id
                """,
                (payload.cmem_status, status_date, member_id),
            )
            updated = _require_row(cur.fetchone(), "Member")
        conn.commit()

    return {"status": "updated", "nmem_id": updated["nmem_id"], "cmem_status": payload.cmem_status}


def _member_dependent_tables(cur) -> list:
    """Base tables holding nmem_id that a FK will NOT clean up.

    Only tbl_collection and tbl_beneficiaries cascade; everything else (sessions,
    certificates, claims, packages, notifications, the member PDS sections)
    would be left pointing at a member that no longer exists. Discovered rather
    than hard-coded so a table added later is not silently missed. Views are
    excluded -- the claims views are read-only projections of tbl_claims.
    """
    cur.execute(
        """
        SELECT c.table_name
        FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'nmem_id'
          AND t.table_type = 'BASE TABLE'
          AND c.table_name NOT IN ('tbl_member', 'tbl_collection', 'tbl_beneficiaries')
        ORDER BY c.table_name
        """
    )
    return [r["table_name"] if isinstance(r, dict) else r[0] for r in cur.fetchall()]


@app.get("/api/members/{member_id}/delete-impact")
async def member_delete_impact(member_id: int):
    """What deleting this member would destroy, so the confirmation can say so
    in concrete terms instead of a generic 'are you sure'."""
    row = fetch_one(
        """
        SELECT m.nmem_id,
               TRIM(CONCAT(COALESCE(m.cmem_fname,''),' ',COALESCE(m.cmem_lname,''))) AS member_name,
               (SELECT COUNT(*) FROM tbl_collection c WHERE c.nmem_id = m.nmem_id) AS payments,
               (SELECT COALESCE(SUM(ncol_amount),0) FROM tbl_collection c WHERE c.nmem_id = m.nmem_id) AS amount,
               (SELECT COUNT(*) FROM tbl_beneficiaries b WHERE b.nmem_id = m.nmem_id) AS beneficiaries,
               (SELECT COUNT(*) FROM tbl_member_package p WHERE p.nmem_id = m.nmem_id) AS packages
        FROM tbl_member m WHERE m.nmem_id = %s LIMIT 1
        """,
        (member_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="Member not found")
    return {
        "nmem_id": row["nmem_id"],
        "member_name": row["member_name"],
        "payments": int(row["payments"]),
        "amount": float(row["amount"] or 0),
        "beneficiaries": int(row["beneficiaries"]),
        "packages": int(row["packages"]),
    }


@app.delete("/api/members/{member_id}")
async def delete_member(member_id: int):
    """Delete a member and everything hanging off them.

    A CSV of the member and every payment is written to logs/ first: this
    destroys financial history that two foreign keys cascade away silently, and
    a file on disk is the only way back.
    """
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM tbl_member WHERE nmem_id = %s LIMIT 1", (member_id,))
            member = cur.fetchone()
            if not member:
                raise HTTPException(status_code=404, detail="Member not found")

            cur.execute(
                "SELECT * FROM tbl_collection WHERE nmem_id = %s ORDER BY ccol_or_number",
                (member_id,),
            )
            payments = cur.fetchall()

            # ---- backup before anything is removed -------------------------
            import csv as _csv
            log_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "..", "logs")
            log_dir = os.path.abspath(log_dir)
            os.makedirs(log_dir, exist_ok=True)
            backup = os.path.join(
                log_dir, f"deleted_member_{member_id}_{date.today().isoformat()}.csv"
            )
            with open(backup, "w", newline="", encoding="utf-8") as fh:
                w = _csv.writer(fh)
                w.writerow(["section", "field", "value"])
                for k, v in member.items():
                    w.writerow(["member", k, v])
                if payments:
                    w.writerow([])
                    w.writerow(["payments"] + list(payments[0].keys()))
                    for p in payments:
                        w.writerow(["payment"] + [p[k] for k in payments[0].keys()])

            # ---- rows no foreign key would clean up -------------------------
            removed = {}
            for table in _member_dependent_tables(cur):
                cur.execute(f"DELETE FROM {table} WHERE nmem_id = %s", (member_id,))
                if cur.rowcount:
                    removed[table] = cur.rowcount

            # tbl_collection and tbl_beneficiaries go with the member (ON DELETE CASCADE)
            cur.execute("DELETE FROM tbl_member WHERE nmem_id = %s", (member_id,))
        conn.commit()

    name = f"{member.get('cmem_fname') or ''} {member.get('cmem_lname') or ''}".strip()
    return {
        "status": "deleted",
        "nmem_id": member_id,
        "member_name": name,
        "payments_removed": len(payments),
        "amount_removed": float(sum(_coerce_float(p["ncol_amount"]) for p in payments)),
        "related_rows_removed": removed,
        "backup_file": backup,
    }


@app.get("/api/member-beneficiaries/{member_id}")
async def member_beneficiaries(member_id: int, request: Request):
    _assert_member_access(request, member_id)
    return fetch_all(
        """
        SELECT
            nbeneficiaries_id,
            cben_fname,
            cben_mname,
            cben_clname,
            cben_suffix,
            cben_age,
            cben_ageindicator,
            cben_relationship,
            cben_contact
        FROM tbl_beneficiaries
        WHERE nmem_id = %s
        ORDER BY nbeneficiaries_id ASC
        """,
        (member_id,),
    )


@app.get("/api/member-claims/{member_id}")
async def member_claims(member_id: int, request: Request):
    """A member's PhilHealth claims, linked to their record via tbl_claims.nmem_id.
    Scoped like the other member endpoints — a member sees only their own, an
    agent only their recruits'. Empty until claims are entered/linked to a member."""
    _assert_member_access(request, member_id)
    return fetch_all(
        _claim_select_sql("tbl_claims")
        + " WHERE c.nmem_id = %s ORDER BY c.ddate_bas_received DESC NULLS LAST, c.nclaims_id DESC",
        (member_id,),
    )


@app.get("/api/member-packages/{member_id}")
async def member_packages(member_id: int, request: Request):
    """All packages a member owns, each with its own status, price, total paid and
    remaining balance. Scoped like the other member endpoints."""
    _assert_member_access(request, member_id)
    rows = fetch_all(
        """
        SELECT
            mp.nmp_id, mp.nmem_id, mp.npackage_id,
            COALESCE(mp.cmem_status, 'Active') AS cmem_status,
            to_char(mp.dmem_dateofmembership, 'YYYY-MM-DD') AS dmem_dateofmembership,
            to_char(mp.dstatus_date, 'YYYY-MM-DD') AS dstatus_date,
            mp.cmem_mode_payment,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            COALESCE(p.npackage_price, 0) AS package_price,
            COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE nmp_id = mp.nmp_id), 0) AS total_paid
        FROM tbl_member_package mp
        LEFT JOIN tbl_package p ON p.npackage_id = mp.npackage_id
        WHERE mp.nmem_id = %s
        ORDER BY mp.nmp_id ASC
        """,
        (member_id,),
    )
    for r in rows:
        price = _coerce_float(r["package_price"])
        paid = _coerce_float(r["total_paid"])
        r["package_price"] = price
        r["total_paid"] = paid
        r["balance"] = max(price - paid, 0)
    return rows


@app.post("/api/member-packages")
async def add_member_package(payload: MemberPackageRequest, request: Request):
    """Give an EXISTING member an additional package (the 'inquire new package'
    flow) — does not create a new member."""
    session_employee = getattr(request.state, "employee", None)
    recorded_by = session_employee.get("id") if session_employee else None

    member = fetch_one("SELECT nmem_id, npackage_id FROM tbl_member WHERE nmem_id = %s LIMIT 1", (payload.nmem_id,))
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")

    membership_date = _resolve_date_text(payload.dmem_dateofmembership, "membership date", default_today=True)
    status = (payload.cmem_status or "").strip() or "Active"

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO tbl_member_package
                    (nmem_id, npackage_id, cmem_status, dmem_dateofmembership, dstatus_date, cmem_mode_payment, ncommission, recorded_by)
                VALUES (%s, %s, %s, %s::date, %s::date, %s, %s, %s)
                RETURNING nmp_id
                """,
                (payload.nmem_id, payload.npackage_id, status, membership_date, membership_date,
                 payload.cmem_mode_payment, payload.ncommission, recorded_by),
            )
            created = _require_row(cur.fetchone(), "Member package")
            # Keep tbl_member.npackage_id pointing at a package for legacy queries
            # if the member somehow had none.
            if not member.get("npackage_id"):
                cur.execute("UPDATE tbl_member SET npackage_id = %s WHERE nmem_id = %s", (payload.npackage_id, payload.nmem_id))
        conn.commit()
    return {"status": "created", "nmp_id": created["nmp_id"]}


@app.put("/api/member-packages/{nmp_id}/status")
async def update_member_package_status(nmp_id: int, payload: MemberPackageStatusRequest, request: Request):
    """Update one package's status (e.g. mark it Rendered / Completed)."""
    status_date = _resolve_date_text(payload.dstatus_date, "status date", default_today=True)
    existing = fetch_one(
        """
        SELECT mp.nmp_id, mp.nmem_id, COALESCE(p.cpackage_name, 'your package') AS package_name
        FROM tbl_member_package mp
        LEFT JOIN tbl_package p ON p.npackage_id = mp.npackage_id
        WHERE mp.nmp_id = %s LIMIT 1
        """,
        (nmp_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Package not found")
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE tbl_member_package SET cmem_status = %s, dstatus_date = %s::date WHERE nmp_id = %s RETURNING nmp_id",
                (payload.cmem_status, status_date, nmp_id),
            )
            _notify_member(
                cur,
                existing["nmem_id"],
                "package",
                f"Package {payload.cmem_status.lower()}",
                f"Your {existing['package_name']} package has been marked {payload.cmem_status}.",
                "#packages",
            )
        conn.commit()
    return {"status": "updated", "nmp_id": nmp_id, "cmem_status": payload.cmem_status}


@app.delete("/api/member-packages/{nmp_id}")
async def delete_member_package(nmp_id: int, request: Request):
    """Remove a member's package (and detach its payments)."""
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE tbl_collection SET nmp_id = NULL WHERE nmp_id = %s", (nmp_id,))
            cur.execute("DELETE FROM tbl_member_package WHERE nmp_id = %s", (nmp_id,))
            deleted = cur.rowcount
        conn.commit()
    if not deleted:
        raise HTTPException(status_code=404, detail="Package not found")
    return {"status": "deleted", "nmp_id": nmp_id}


@app.get("/api/member-collections/{member_id}")
async def member_collections(member_id: int, request: Request):
    _assert_member_access(request, member_id)
    return fetch_all(
        """
        SELECT
            c.ccol_or_number,
            c.ncol_amount,
            to_char(c.dcol_or_date, 'YYYY-MM-DD') AS dcol_or_date,
            COALESCE(c.c_comstatus, 'N/A') AS c_comstatus,
            COALESCE(c.isrecieved, 'N/A') AS isrecieved,
            COALESCE(NULLIF(c.payment_type, ''), 'Contribution') AS payment_type,
            c.nmp_id,
            COALESCE(p.cpackage_name, 'N/A') AS package_name,
            -- The member's e-signature captured at the point of payment, so the
            -- Statement of Account can show proof they handed the money over.
            c.member_signature,
            to_char(c.dsignature_at, 'YYYY-MM-DD') AS signed_at,
            -- New payments store the recording user in collector_user_id;
            -- legacy rows carry it in c.id, which is also a user id.
            COALESCE(cu.first_name, u.first_name, '') AS first_name,
            COALESCE(cu.middle_name, u.middle_name, '') AS middle_name,
            COALESCE(cu.last_name, u.last_name, '') AS last_name,
            COALESCE(cu.suffix, u.suffix, '') AS suffix,
            """ + _COLLECTOR_LABEL_SQL + """ AS collector_label
        FROM tbl_collection c
        LEFT JOIN tbl_member_package mp ON mp.nmp_id = c.nmp_id
        LEFT JOIN tbl_package p ON p.npackage_id = mp.npackage_id
        LEFT JOIN "user" cu ON cu.id = c.collector_user_id
        LEFT JOIN "user" u ON u.id = c.id""" + _COLLECTOR_LABEL_JOIN + """
        WHERE c.nmem_id = %s
        ORDER BY c.dcol_or_date DESC, c.ccol_or_number DESC
        """,
        (member_id,),
    )


@app.get("/api/beneficiaries/summary")
async def beneficiaries_summary():
    row = fetch_one(
        """
        SELECT
            COUNT(*) AS total_beneficiaries,
            COUNT(DISTINCT nmem_id) AS member_count,
            COALESCE(SUM(CASE WHEN COALESCE(cben_relationship, '') <> '' THEN 1 ELSE 0 END), 0) AS categorized_beneficiaries
        FROM tbl_beneficiaries
        """
    )
    return row or {}


@app.get("/api/beneficiaries/recent")
async def recent_beneficiaries(limit: int = Query(default=25, ge=1, le=500), offset: int = Query(default=0, ge=0), member_id: Optional[int] = Query(default=None)):
    filters = []
    params = []

    if member_id is not None:
        filters.append("b.nmem_id = %s")
        params.append(member_id)

    where_clause = f"WHERE {' AND '.join(filters)}" if filters else ""

    return fetch_all(
        f"""
        SELECT
            b.nbeneficiaries_id,
            b.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(m.cmem_gender, 'N/A') AS member_gender,
            COALESCE(m.cmem_status, 'N/A') AS member_status,
            b.cben_fname,
            b.cben_mname,
            b.cben_clname,
            b.cben_suffix,
            b.cben_age,
            b.cben_ageindicator,
            b.cben_relationship,
            b.cben_contact
        FROM tbl_beneficiaries b
        LEFT JOIN tbl_member m ON m.nmem_id = b.nmem_id
        {where_clause}
        ORDER BY b.nbeneficiaries_id DESC
        LIMIT %s OFFSET %s
        """,
        (*params, limit, offset),
    )


@app.get("/api/beneficiaries/search")
async def search_beneficiaries(q: str = Query(default=""), limit: int = Query(default=25, ge=1, le=500), offset: int = Query(default=0, ge=0), member_id: Optional[int] = Query(default=None)):
    query_text = f"%{q.strip()}%"
    filters = []
    params = []

    if query_text != "%%":
        filters.append(
            """
            (
                CONCAT(
                    COALESCE(b.cben_fname, ''),
                    ' ',
                    COALESCE(b.cben_mname, ''),
                    ' ',
                    COALESCE(b.cben_clname, ''),
                    ' ',
                    COALESCE(b.cben_suffix, '')
                ) ILIKE %s
                OR CAST(b.nbeneficiaries_id AS TEXT) ILIKE %s
                OR CAST(b.nmem_id AS TEXT) ILIKE %s
                OR COALESCE(b.cben_relationship, '') ILIKE %s
                OR COALESCE(b.cben_contact, '') ILIKE %s
                OR CONCAT(
                    COALESCE(m.cmem_fname, ''),
                    ' ',
                    COALESCE(m.cmem_mname, ''),
                    ' ',
                    COALESCE(m.cmem_lname, ''),
                    ' ',
                    COALESCE(m.cmem_suffix, '')
                ) ILIKE %s
            )
            """
        )
        params.extend([query_text, query_text, query_text, query_text, query_text, query_text])

    if member_id is not None:
        filters.append("b.nmem_id = %s")
        params.append(member_id)

    where_clause = f"WHERE {' AND '.join(filters)}" if filters else ""

    return fetch_all(
        f"""
        SELECT
            b.nbeneficiaries_id,
            b.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(m.cmem_gender, 'N/A') AS member_gender,
            COALESCE(m.cmem_status, 'N/A') AS member_status,
            b.cben_fname,
            b.cben_mname,
            b.cben_clname,
            b.cben_suffix,
            b.cben_age,
            b.cben_ageindicator,
            b.cben_relationship,
            b.cben_contact
        FROM tbl_beneficiaries b
        LEFT JOIN tbl_member m ON m.nmem_id = b.nmem_id
        {where_clause}
        ORDER BY b.nbeneficiaries_id DESC
        LIMIT %s OFFSET %s
        """,
        (*params, limit, offset),
    )


@app.get("/api/beneficiaries/{beneficiary_id}")
async def beneficiary_detail(beneficiary_id: int):
    row = fetch_one(
        """
        SELECT
            b.nbeneficiaries_id,
            b.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname, ''),
                CASE WHEN COALESCE(m.cmem_mname, '') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ',
                COALESCE(m.cmem_lname, ''),
                CASE WHEN COALESCE(m.cmem_suffix, '') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(m.cmem_gender, 'N/A') AS member_gender,
            COALESCE(m.cmem_status, 'N/A') AS member_status,
            b.cben_fname,
            b.cben_mname,
            b.cben_clname,
            b.cben_suffix,
            b.cben_age,
            b.cben_ageindicator,
            b.cben_relationship,
            b.cben_contact
        FROM tbl_beneficiaries b
        LEFT JOIN tbl_member m ON m.nmem_id = b.nmem_id
        WHERE b.nbeneficiaries_id = %s
        LIMIT 1
        """,
        (beneficiary_id,),
    )

    if not row:
        raise HTTPException(status_code=404, detail="Beneficiary not found")

    return _beneficiary_row_to_summary(row)


@app.post("/api/beneficiaries")
async def create_beneficiary(payload: BeneficiaryWriteRequest):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO tbl_beneficiaries (
                    nmem_id,
                    cben_clname,
                    cben_mname,
                    cben_fname,
                    cben_suffix,
                    cben_age,
                    cben_ageindicator,
                    cben_relationship,
                    cben_contact
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING nbeneficiaries_id
                """,
                (
                    payload.nmem_id,
                    payload.cben_clname,
                    payload.cben_mname,
                    payload.cben_fname,
                    payload.cben_suffix,
                    payload.cben_age,
                    payload.cben_ageindicator,
                    payload.cben_relationship,
                    payload.cben_contact,
                ),
            )
            created = _require_row(cur.fetchone(), "Beneficiary")
        conn.commit()

    return {"status": "created", "nbeneficiaries_id": created["nbeneficiaries_id"]}


@app.put("/api/beneficiaries/{beneficiary_id}")
async def update_beneficiary(beneficiary_id: int, payload: BeneficiaryWriteRequest):
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            existing = fetch_one(
                "SELECT nbeneficiaries_id FROM tbl_beneficiaries WHERE nbeneficiaries_id = %s LIMIT 1",
                (beneficiary_id,),
            )

            if not existing:
                raise HTTPException(status_code=404, detail="Beneficiary not found")

            cur.execute(
                """
                UPDATE tbl_beneficiaries
                SET nmem_id = %s,
                    cben_clname = %s,
                    cben_mname = %s,
                    cben_fname = %s,
                    cben_suffix = %s,
                    cben_age = %s,
                    cben_ageindicator = %s,
                    cben_relationship = %s,
                    cben_contact = %s
                WHERE nbeneficiaries_id = %s
                RETURNING nbeneficiaries_id
                """,
                (
                    payload.nmem_id,
                    payload.cben_clname,
                    payload.cben_mname,
                    payload.cben_fname,
                    payload.cben_suffix,
                    payload.cben_age,
                    payload.cben_ageindicator,
                    payload.cben_relationship,
                    payload.cben_contact,
                    beneficiary_id,
                ),
            )
            updated = _require_row(cur.fetchone(), "Beneficiary")
        conn.commit()

    return {"status": "updated", "nbeneficiaries_id": updated["nbeneficiaries_id"]}


@app.get("/api/member-profile/latest")
async def latest_member_profile():
    latest_member = fetch_one(
        """
        SELECT nmem_id
        FROM tbl_member
        ORDER BY dmem_dateofmembership DESC NULLS LAST, nmem_id DESC
        LIMIT 1
        """
    )

    if not latest_member:
        raise HTTPException(status_code=404, detail="Member not found")

    return get_member_profile(int(latest_member["nmem_id"]))


@app.get("/api/member-profile/{member_id}")
async def member_profile_by_id(member_id: int, request: Request):
    _assert_member_access(request, member_id)
    return get_member_profile(member_id)


@app.get("/api/collections/member-context/{member_id}")
async def collection_member_context(member_id: int):
    """Member + package payment context for the collections form: name, package,
    monthly/quarterly/annual amounts, total paid, and outstanding balance —
    used to auto-fill the member name and suggest the next payment amount."""
    row = fetch_one(
        """
        SELECT
            m.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname,''),
                CASE WHEN COALESCE(m.cmem_mname,'')<>'' THEN ' '||m.cmem_mname ELSE '' END,
                ' ', COALESCE(m.cmem_lname,''),
                CASE WHEN COALESCE(m.cmem_suffix,'')<>'' THEN ' '||m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(m.cmem_status,'') AS status,
            COALESCE(m.cmem_mode_payment,'') AS mode_payment,
            COALESCE(p.cpackage_name,'') AS package_name,
            COALESCE(p.npackage_price,0) AS package_price,
            COALESCE(p.cpackage_monthly_amount,'0') AS monthly_amount,
            COALESCE(p.cpackage_quarterly_amount,'0') AS quarterly_amount,
            COALESCE(p.cpackage_annual_amount,'0') AS annual_amount,
            COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE nmem_id = m.nmem_id),0) AS total_paid
        FROM tbl_member m
        LEFT JOIN tbl_package p ON p.npackage_id = m.npackage_id
        WHERE m.nmem_id = %s
        LIMIT 1
        """,
        (member_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="Member not found")

    price = _coerce_float(row["package_price"])
    paid = _coerce_float(row["total_paid"])
    mode = (row["mode_payment"] or "").strip().lower()
    if mode.startswith("quarter"):
        suggested = _coerce_float(row["quarterly_amount"])
    elif mode.startswith("annual") or mode.startswith("year"):
        suggested = _coerce_float(row["annual_amount"])
    else:
        suggested = _coerce_float(row["monthly_amount"])

    return {
        "nmem_id": row["nmem_id"],
        "member_name": (row["member_name"] or "").strip(),
        "status": row["status"],
        "mode_payment": row["mode_payment"],
        "package_name": row["package_name"],
        "package_price": price,
        "monthly_amount": _coerce_float(row["monthly_amount"]),
        "quarterly_amount": _coerce_float(row["quarterly_amount"]),
        "annual_amount": _coerce_float(row["annual_amount"]),
        "total_paid": paid,
        "balance": max(price - paid, 0),
        "suggested_amount": suggested,
    }


@app.post("/api/certificates")
async def issue_certificate(payload: CertificateRequest, request: Request):
    _ensure_certificate_table()
    ctype = (payload.ctype or "").strip().lower()
    if ctype not in ("coverage", "fullpayment"):
        raise HTTPException(status_code=400, detail="ctype must be 'coverage' or 'fullpayment'")

    member = fetch_one(
        """
        SELECT m.nmem_id,
            CONCAT(COALESCE(m.cmem_fname,''),' ',COALESCE(m.cmem_lname,'')) AS member_name,
            COALESCE(p.cpackage_name,'') AS package_name,
            COALESCE(p.npackage_price,0) AS package_price,
            COALESCE((SELECT SUM(ncol_amount) FROM tbl_collection WHERE nmem_id=m.nmem_id),0) AS total_paid,
            to_char(m.dmem_dateofmembership,'YYYY-MM-DD') AS membership_date
        FROM tbl_member m LEFT JOIN tbl_package p ON p.npackage_id=m.npackage_id
        WHERE m.nmem_id=%s LIMIT 1
        """,
        (payload.member_id,),
    )
    if not member:
        raise HTTPException(status_code=404, detail="Member not found")

    # A Certificate of Full Payment states the contract is settled, so it may
    # only be issued once it actually is. Without this the office could hand a
    # member a certificate that contradicts their own balance.
    if ctype == "fullpayment":
        outstanding = _coerce_float(member["package_price"]) - _coerce_float(member["total_paid"])
        if outstanding > 0.005:  # a fraction of a centavo is rounding, not a debt
            raise HTTPException(
                status_code=400,
                detail=(
                    f"{(member['member_name'] or 'This member').strip()} still owes "
                    f"PHP {outstanding:,.2f}. A Certificate of Full Payment can only be "
                    "issued once the contract is fully paid."
                ),
            )

    prefix = f"{'COC' if ctype == 'coverage' else 'COF'}-{date.today().year}-"
    session_employee = getattr(request.state, "employee", None)
    issued_by = session_employee.get("id") if session_employee else None

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cert_no = _next_serial(cur, "tbl_certificate", "cert_no", prefix, 5)
            cur.execute(
                "INSERT INTO tbl_certificate (cert_no, nmem_id, ctype, dissued, issued_by) "
                "VALUES (%s,%s,%s,CURRENT_DATE,%s) RETURNING cert_id, to_char(dissued,'YYYY-MM-DD') AS dissued",
                (cert_no, payload.member_id, ctype, issued_by),
            )
            created = _require_row(cur.fetchone(), "Certificate")
        conn.commit()

    price = _coerce_float(member["package_price"])
    paid = _coerce_float(member["total_paid"])
    return {
        "cert_no": cert_no,
        "cert_id": created["cert_id"],
        "dissued": created["dissued"],
        "ctype": ctype,
        "member_id": member["nmem_id"],
        "member_name": (member["member_name"] or "").strip(),
        "package_name": member["package_name"],
        "package_price": price,
        "total_paid": paid,
        "balance": max(price - paid, 0),
        "membership_date": member["membership_date"],
    }


# ---------------------------------------------------------------------------
# Employee (user account) management
# ---------------------------------------------------------------------------
@app.get("/api/dashboard/top-packages")
async def dashboard_top_packages(limit: int = Query(default=6, ge=1, le=20)):
    return fetch_all(
        """
        SELECT p.cpackage_name AS label, COUNT(m.nmem_id) AS value
        FROM tbl_package p
        LEFT JOIN tbl_member m ON m.npackage_id = p.npackage_id
        GROUP BY p.cpackage_name
        ORDER BY value DESC
        LIMIT %s
        """,
        (limit,),
    )


@app.get("/api/positions")
async def list_positions():
    return fetch_all("SELECT npost_id, cpost_name, cpos_code FROM tbl_position ORDER BY cpost_name ASC")


@app.get("/api/sections")
async def list_sections():
    return fetch_all(
        "SELECT nsection_id, cbranch_name, cabrev, cbranch_address FROM tbl_section ORDER BY cbranch_name ASC"
    )


@app.get("/api/inclusion-categories")
async def list_inclusion_categories():
    """Distinct package-inclusion categories, so the packages screen's category
    picker is driven by live data instead of a hardcoded list. The three standard
    groupings are always offered even if none exist yet, and any new category an
    office adds shows up automatically."""
    rows = fetch_all(
        "SELECT DISTINCT cinclusion_category AS category FROM tbl_inclusion "
        "WHERE COALESCE(cinclusion_category, '') <> '' ORDER BY cinclusion_category ASC"
    )
    categories = [r["category"] for r in rows]
    for standard in ("Program Feature", "Burial Benefits", "Freebies"):
        if standard not in categories:
            categories.append(standard)
    categories.sort()
    return {"categories": categories}


@app.get("/api/employees/summary")
async def employees_summary():
    return fetch_one(
        """
        SELECT
            (SELECT COUNT(*) FROM "user") AS total_employees,
            (SELECT COUNT(*) FROM "user" WHERE COALESCE(status, '') = '10') AS active_employees,
            (SELECT COUNT(DISTINCT npost_id) FROM "user" WHERE npost_id IS NOT NULL) AS distinct_positions
        """
    ) or {}


@app.get("/api/employees/recent")
async def employees_recent(
    q: str = Query(default=""),
    position: Optional[str] = Query(default=None),
    exclude_position: Optional[str] = Query(default=None),
    limit: int = Query(default=25, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    filters = []
    params: list = []
    if q.strip():
        like = f"%{q.strip()}%"
        filters.append(
            "(u.username ILIKE %s "
            "OR CONCAT(COALESCE(u.first_name,''),' ',COALESCE(u.last_name,'')) ILIKE %s "
            "OR COALESCE(po.cpost_name,'') ILIKE %s)"
        )
        params += [like, like, like]
    if position:
        filters.append("COALESCE(po.cpost_name,'') ILIKE %s")
        params.append(f"%{position.strip()}%")
    if exclude_position:
        filters.append("COALESCE(po.cpost_name,'') NOT ILIKE %s")
        params.append(f"%{exclude_position.strip()}%")
    where = ("WHERE " + " AND ".join(filters)) if filters else ""
    params += [limit, offset]
    return fetch_all(
        f"""
        SELECT
            u.id, u.username,
            CONCAT(COALESCE(u.first_name,''),
                   CASE WHEN COALESCE(u.middle_name,'')<>'' THEN ' '||u.middle_name ELSE '' END,
                   ' ', COALESCE(u.last_name,''),
                   CASE WHEN COALESCE(u.suffix,'')<>'' THEN ' '||u.suffix ELSE '' END) AS full_name,
            COALESCE(po.cpost_name,'N/A') AS position,
            COALESCE(s.cbranch_name,'N/A') AS branch,
            COALESCE(u.status,'') AS status,
            COALESCE(u.email,'') AS email,
            -- Which table this person works when collecting (e.g. "Table 1").
            COALESCE(u.collection_table,'') AS collection_table,
            -- Drives the role editor: an admin row is never editable there, and
            -- the office/agent choice is preselected from the current position.
            EXISTS (SELECT 1 FROM auth_assignment a
                     WHERE a.user_id = u.id AND a.item_name = 'Admin') AS is_admin,
            EXISTS (SELECT 1 FROM auth_assignment a
                     WHERE a.user_id = u.id AND a.item_name = 'Register User') AS can_manage_accounts,
            COALESCE(po.cpost_name,'') AS position_name
        FROM "user" u
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        LEFT JOIN tbl_section s ON s.nsection_id = u.nsection_id
        {where}
        ORDER BY u.id DESC
        LIMIT %s OFFSET %s
        """,
        tuple(params),
    )


@app.get("/api/employees/{employee_id}/members")
async def employee_members(
    employee_id: int,
    request: Request,
    q: str = Query(default=""),
    membership_type: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    approval: Optional[str] = Query(default=None),
    limit: int = Query(default=500, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    """List members booked under one employee for the admin employee view."""
    caller = _caller_identity(request)
    if not caller or caller["role"] != "admin":
        raise HTTPException(status_code=403, detail="Only administrators can view employee member lists")

    employee = fetch_one('SELECT id FROM "user" WHERE id = %s LIMIT 1', (employee_id,))
    if not employee:
        raise HTTPException(status_code=404, detail="Employee not found")

    clauses = ["m.id = %s"]
    params: list = [employee_id]
    query_text = q.strip()
    if query_text:
        like = f"%{query_text}%"
        clauses.append(
            "(CONCAT(COALESCE(m.cmem_fname,''),' ',COALESCE(m.cmem_mname,''),' ',"
            "COALESCE(m.cmem_lname,''),' ',COALESCE(m.cmem_suffix,'')) ILIKE %s "
            "OR CAST(m.nmem_id AS TEXT) ILIKE %s "
            "OR COALESCE(m.cmem_series_no,'') ILIKE %s "
            "OR COALESCE(p.cpackage_name,'') ILIKE %s)"
        )
        params.extend([like, like, like, like])

    wanted_type = (membership_type or "").strip().lower()
    if wanted_type == "new":
        clauses.append("LOWER(COALESCE(m.cmem_membership_type,'')) = 'new'")
    elif wanted_type == "old":
        clauses.append("LOWER(COALESCE(NULLIF(m.cmem_membership_type,''),'old')) = 'old'")

    wanted_status = (status or "").strip().lower()
    if wanted_status in ("rendered", "unrendered"):
        clauses.append("COALESCE(m.cmem_status,'') ILIKE %s")
        params.append(f"{wanted_status}%")

    wanted_approval = (approval or "").strip().lower()
    if wanted_approval in ("pending", "approved", "declined"):
        clauses.append("LOWER(COALESCE(m.cmem_approval_status,'approved')) = %s")
        params.append(wanted_approval)

    params.extend([limit, offset])
    return fetch_all(
        f"""
        SELECT
            m.nmem_id,
            CONCAT(
                COALESCE(m.cmem_fname,''),
                CASE WHEN COALESCE(m.cmem_mname,'') <> '' THEN ' ' || m.cmem_mname ELSE '' END,
                ' ', COALESCE(m.cmem_lname,''),
                CASE WHEN COALESCE(m.cmem_suffix,'') <> '' THEN ' ' || m.cmem_suffix ELSE '' END
            ) AS member_name,
            COALESCE(to_char(m.dmem_dateofmembership,'YYYY-MM-DD'),'') AS membership_date,
            COALESCE(m.cmem_membership_type,'old') AS membership_type,
            COALESCE(p.cpackage_name,'N/A') AS package_name,
            COALESCE(m.cmem_status,'N/A') AS status,
            COALESCE(m.cmem_approval_status,'Approved') AS approval_status,
            COALESCE(m.cmem_series_no,'') AS series_no
        FROM tbl_member m
        LEFT JOIN tbl_package p ON p.npackage_id = m.npackage_id
        WHERE {' AND '.join(clauses)}
        ORDER BY m.dmem_dateofmembership DESC NULLS LAST, m.nmem_id DESC
        LIMIT %s OFFSET %s
        """,
        tuple(params),
    )


@app.get("/api/employees/{employee_id}")
async def employee_detail(employee_id: int):
    row = fetch_one(
        """
        SELECT u.id, u.username, u.first_name, u.middle_name, u.last_name, u.suffix,
               u.email, u.idnumber, u.cgender, u.npost_id, u.nsection_id,
               u.cemployment_status, COALESCE(u.status,'') AS status,
               po.cpost_name AS position, s.cbranch_name AS branch
        FROM "user" u
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        LEFT JOIN tbl_section s ON s.nsection_id = u.nsection_id
        WHERE u.id = %s LIMIT 1
        """,
        (employee_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="Employee not found")
    return row


@app.delete("/api/employees/{employee_id}")
async def delete_employee(employee_id: int, request: Request):
    """Permanently remove a user account.

    Refused when the account owns operational history. tbl_collection.id and
    tbl_member.id both point here with ON DELETE NO ACTION, so PostgreSQL would
    reject the delete anyway — but it would surface as a raw foreign-key error.
    Counting first lets the UI say exactly what is in the way and steer the admin
    to Disable, which keeps the audit trail intact.

    The account's own personal records (PDS, education, references, RBAC rows)
    are removed with it: those tables cascade, and they are meaningless without
    the user.
    """
    caller = _caller_identity(request)
    if caller and int(caller["id"]) == int(employee_id):
        raise HTTPException(status_code=400, detail="You cannot delete your own account")

    target = fetch_one('SELECT id, username FROM "user" WHERE id = %s LIMIT 1', (employee_id,))
    if not target:
        raise HTTPException(status_code=404, detail="User account not found")

    links = fetch_one(
        """
        SELECT
          (SELECT COUNT(*) FROM tbl_collection WHERE id = %s) AS payments,
          (SELECT COUNT(*) FROM tbl_member     WHERE id = %s) AS members,
          (SELECT COUNT(*) FROM tbl_records    WHERE n_user_id = %s) AS records
        """,
        (employee_id, employee_id, employee_id),
    ) or {}

    blocking = {k: int(v or 0) for k, v in links.items() if int(v or 0) > 0}
    if blocking:
        parts = ", ".join(f"{count} {name}" for name, count in blocking.items())
        raise HTTPException(
            status_code=409,
            detail=(
                f"{target['username']} still has {parts} on record. "
                "Deleting would break that history — disable the account instead."
            ),
        )

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute('DELETE FROM "user" WHERE id = %s', (employee_id,))
        conn.commit()

    return {"status": "deleted", "id": employee_id, "username": target["username"]}


# Starting permissions for a newly created account. Without one of these an
# account can sign in but every action 403s, because permissions live in
# auth_assignment and nothing used to write a row there at creation time.
ACCESS_LEVEL_PERMISSIONS = {
    # Office staff: full member and payment desk work.
    "staff": (
        "Dashboard", "PDS", "Change Password", "Employee Details", "View Package",
        "Add Member", "Update Member", "Delete Member",
        "Add Payment", "Update Payment", "Delete Payment",
    ),
    # Staff who may also open accounts for new hires.
    "accounts": (
        "Dashboard", "PDS", "Change Password", "Employee Details", "View Package",
        "Add Member", "Update Member", "Delete Member",
        "Add Payment", "Update Payment", "Delete Payment",
        "Register User", "View User Account", "Update User Account",
        ACCOUNT_STATUS_PERMISSION,
    ),
    # Field agents/collectors: enrol members and take payments, no deletions.
    "agent": (
        "Dashboard", "PDS", "Change Password", "View Package",
        "Add Member", "Update Member", "Add Payment", "Update Payment",
    ),
    "admin": ("Admin",),
    "none": (),
}
DEFAULT_ACCESS_LEVEL = "staff"


def _grant_access_level(cur, user_id: int, level: str) -> list:
    """Write the bundle's permissions into auth_assignment. Only item names that
    actually exist in auth_item are granted, so a renamed legacy item can never
    leave a dangling assignment."""
    wanted = ACCESS_LEVEL_PERMISSIONS.get(level, ())
    if not wanted:
        return []
    cur.execute(
        "SELECT name FROM auth_item WHERE name = ANY(%s)",
        (list(wanted),),
    )
    valid = [row["name"] for row in cur.fetchall()]
    for item in valid:
        cur.execute(
            """
            INSERT INTO auth_assignment (item_name, user_id, created_at)
            SELECT %s, %s, %s
            WHERE NOT EXISTS (
                SELECT 1 FROM auth_assignment WHERE item_name = %s AND user_id = %s
            )
            """,
            (item, user_id, str(int(time.time())), item, user_id),
        )
    return valid


@app.post("/api/employees")
async def create_employee(payload: EmployeeWriteRequest, request: Request):
    username = payload.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="Username is required")
    if not payload.password:
        raise HTTPException(status_code=400, detail="A password is required for new accounts")

    existing = fetch_one('SELECT id FROM "user" WHERE LOWER(username) = LOWER(%s) LIMIT 1', (username,))
    if existing:
        raise HTTPException(status_code=409, detail="That username is already taken")

    level = (payload.access_level or DEFAULT_ACCESS_LEVEL).strip().lower()
    if level not in ACCESS_LEVEL_PERMISSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Access level must be one of {', '.join(sorted(ACCESS_LEVEL_PERMISSIONS))}",
        )
    # Only an admin may mint another admin, otherwise anyone holding "Register
    # User" could grant themselves the run of the system through a new account.
    caller = getattr(request.state, "employee", None) or {}
    if level == "admin" and caller.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Only an administrator can create an administrator account")

    password_hash = bcrypt.hashpw(payload.password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")
    auth_key = secrets.token_hex(16)

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            # Self-heal the id sequence in case it drifted behind the table's max id
            # (common after a bulk data import), so the DEFAULT nextval() won't collide.
            cur.execute('SELECT setval(pg_get_serial_sequence(\'"user"\', \'id\'), (SELECT COALESCE(MAX(id), 0) FROM "user"))')
            cur.execute(
                """
                INSERT INTO "user" (username, password_hash, auth_key, status,
                    first_name, middle_name, last_name, suffix, email, idnumber,
                    cgender, npost_id, nsection_id, cemployment_status, collection_table)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                RETURNING id
                """,
                (username, password_hash, auth_key, payload.status or "10",
                 payload.first_name, payload.middle_name, payload.last_name, payload.suffix,
                 payload.email, payload.idnumber, payload.cgender,
                 payload.npost_id, payload.nsection_id, payload.cemployment_status,
                 payload.collection_table),
            )
            created = _require_row(cur.fetchone(), "Employee")
            granted = _grant_access_level(cur, created["id"], level)
        conn.commit()
    return {"status": "created", "id": created["id"], "access_level": level, "permissions": granted}


# The only roles the office may assign. Admin is deliberately absent: it is not
# offered in the UI and is rejected here, so nobody can promote themselves or a
# colleague to administrator through the account screen.
ASSIGNABLE_ROLES = {
    "employee": {
        "label": "Office staff",
        # Bundle depends on whether they may also open accounts (see below).
        "levels": ("staff", "accounts"),
    },
    "agent": {
        "label": "Agent",
        "levels": ("agent",),
        "position": AGENT_POSITION,
    },
}

# Every permission this screen manages. A role change clears these and re-grants
# the new bundle, leaving any permission outside the bundles untouched.
_MANAGED_PERMISSIONS = sorted({
    item
    for level in ("staff", "accounts", "agent")
    for item in ACCESS_LEVEL_PERMISSIONS[level]
})


class EmployeeRoleRequest(BaseModel):
    role: str  # "employee" or "agent" -- never "admin"
    # Office staff only: whether they may open and manage accounts themselves.
    can_manage_accounts: bool = False


@app.put("/api/employees/{employee_id}/role")
async def update_employee_role(employee_id: int, payload: EmployeeRoleRequest, request: Request):
    """Move an account between Office staff and Agent.

    Changing the role rewrites two things: the position that _derive_role reads,
    and the permission bundle in auth_assignment. Admin is not assignable here,
    an administrator's role may only be changed by another administrator, and
    nobody may change their own role (which would let office staff quietly
    reshape their own access)."""
    role = (payload.role or "").strip().lower()
    if role not in ASSIGNABLE_ROLES:
        raise HTTPException(
            status_code=400,
            detail=f"Role must be one of: {', '.join(sorted(ASSIGNABLE_ROLES))}",
        )

    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    caller_permissions = get_user_permissions(int(caller["id"]))
    caller_is_admin = "Admin" in caller_permissions
    if not caller_is_admin and "Update User Account" not in caller_permissions:
        raise HTTPException(status_code=403, detail='Your account lacks the "Update User Account" permission')

    target = fetch_one(
        'SELECT u.id, u.username, u.npost_id, po.cpost_name AS position '
        'FROM "user" u LEFT JOIN tbl_position po ON po.npost_id = u.npost_id '
        'WHERE u.id = %s LIMIT 1',
        (employee_id,),
    )
    if not target:
        raise HTTPException(status_code=404, detail="Employee not found")

    if int(caller["id"]) == int(employee_id):
        raise HTTPException(status_code=400, detail="You cannot change your own role")

    if not caller_is_admin and "Admin" in get_user_permissions(int(employee_id)):
        raise HTTPException(
            status_code=403,
            detail="Only an administrator can change an administrator's role",
        )

    level = "accounts" if (role == "employee" and payload.can_manage_accounts) else ASSIGNABLE_ROLES[role]["levels"][0]

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            if role == "agent":
                cur.execute("SELECT npost_id FROM tbl_position WHERE cpost_name = %s LIMIT 1", (AGENT_POSITION,))
                position = cur.fetchone()
                if not position:
                    raise HTTPException(status_code=500, detail=f'The "{AGENT_POSITION}" position is missing')
                cur.execute('UPDATE "user" SET npost_id = %s WHERE id = %s', (position["npost_id"], employee_id))
            else:
                # Only clear a position that would still derive a field role --
                # a Cashier I or Data Encoder already reads as office staff, and
                # blanking their job title would lose real information.
                current = (target.get("position") or "").strip()
                if current and _derive_role(current, False) != "employee":
                    cur.execute('UPDATE "user" SET npost_id = NULL WHERE id = %s', (employee_id,))

            cur.execute(
                "DELETE FROM auth_assignment WHERE user_id = %s AND item_name = ANY(%s)",
                (employee_id, _MANAGED_PERMISSIONS),
            )
            granted = _grant_access_level(cur, employee_id, level)
        conn.commit()

    return {
        "status": "updated",
        "id": employee_id,
        "username": target["username"],
        "role": role,
        "access_level": level,
        "permissions": granted,
    }


@app.put("/api/employees/{employee_id}")
async def update_employee(employee_id: int, payload: EmployeeWriteRequest):
    existing = fetch_one('SELECT id FROM "user" WHERE id = %s LIMIT 1', (employee_id,))
    if not existing:
        raise HTTPException(status_code=404, detail="Employee not found")

    dup = fetch_one(
        'SELECT id FROM "user" WHERE LOWER(username) = LOWER(%s) AND id <> %s LIMIT 1',
        (payload.username.strip(), employee_id),
    )
    if dup:
        raise HTTPException(status_code=409, detail="That username is already taken")

    fields = [
        "username = %s", "first_name = %s", "middle_name = %s", "last_name = %s",
        "suffix = %s", "email = %s", "idnumber = %s", "cgender = %s",
        "npost_id = %s", "nsection_id = %s", "cemployment_status = %s", "status = %s",
        "collection_table = %s",
    ]
    values = [
        payload.username.strip(), payload.first_name, payload.middle_name, payload.last_name,
        payload.suffix, payload.email, payload.idnumber, payload.cgender,
        payload.npost_id, payload.nsection_id, payload.cemployment_status, payload.status or "10",
        payload.collection_table,
    ]
    if payload.password:
        fields.append("password_hash = %s")
        values.append(bcrypt.hashpw(payload.password.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8"))

    values.append(employee_id)
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(f'UPDATE "user" SET {", ".join(fields)} WHERE id = %s', tuple(values))
        conn.commit()
    return {"status": "updated", "id": employee_id}


# ---------------------------------------------------------------------------
# Commission report (derived from collections x member commission rate)
# ---------------------------------------------------------------------------
@app.get("/api/commission/report")
async def commission_report(
    request: Request,
    date_from: Optional[str] = Query(default=None),
    date_to: Optional[str] = Query(default=None),
    collector_id: Optional[int] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    # Agents may only see their own commission, regardless of requested collector_id.
    agent = _agent_owner_id(request)
    if agent is not None:
        collector_id = agent
    filters = []
    params: list = []
    if date_from:
        filters.append("c.dcol_or_date >= %s")
        params.append(_resolve_date_text(date_from, "date_from"))
    if date_to:
        filters.append("c.dcol_or_date <= %s")
        params.append(_resolve_date_text(date_to, "date_to"))
    if collector_id is not None:
        filters.append("c.id = %s")
        params.append(collector_id)
    where = f"WHERE {' AND '.join(filters)}" if filters else ""
    params.append(limit)
    params.append(offset)

    rows = fetch_all(
        f"""
        SELECT
            c.id AS collector_id,
            CONCAT(COALESCE(u.first_name,''),' ',COALESCE(u.last_name,'')) AS collector_name,
            COALESCE(po.cpost_name,'N/A') AS position,
            COUNT(*) AS receipts,
            COALESCE(SUM(c.ncol_amount),0) AS total_collected,
            COALESCE(SUM(c.ncol_amount * COALESCE(NULLIF(substring(COALESCE(m.ncommission,'') from '[0-9]*\\.?[0-9]+'),'')::numeric,0)),0) AS office_commission,
            COALESCE(SUM(c.ncol_amount * COALESCE(c.nagent_commission,0)),0) AS agent_commission
        FROM tbl_collection c
        LEFT JOIN "user" u ON u.id = c.id
        LEFT JOIN tbl_position po ON po.npost_id = u.npost_id
        LEFT JOIN tbl_member m ON m.nmem_id = c.nmem_id
        {where}
        GROUP BY c.id, u.first_name, u.last_name, po.cpost_name
        ORDER BY total_collected DESC
        LIMIT %s OFFSET %s
        """,
        tuple(params),
    )
    return rows


@app.get("/api/commission/summary")
async def commission_summary(
    request: Request,
    date_from: Optional[str] = Query(default=None),
    date_to: Optional[str] = Query(default=None),
):
    filters = []
    params: list = []
    agent = _agent_owner_id(request)
    if agent is not None:
        filters.append("c.id = %s")
        params.append(agent)
    if date_from:
        filters.append("c.dcol_or_date >= %s")
        params.append(_resolve_date_text(date_from, "date_from"))
    if date_to:
        filters.append("c.dcol_or_date <= %s")
        params.append(_resolve_date_text(date_to, "date_to"))
    where = f"WHERE {' AND '.join(filters)}" if filters else ""
    return fetch_one(
        f"""
        SELECT
            COUNT(*) AS receipts,
            COALESCE(SUM(c.ncol_amount),0) AS total_collected,
            COALESCE(SUM(c.ncol_amount * COALESCE(NULLIF(substring(COALESCE(m.ncommission,'') from '[0-9]*\\.?[0-9]+'),'')::numeric,0)),0) AS office_commission,
            COALESCE(SUM(c.ncol_amount * COALESCE(c.nagent_commission,0)),0) AS agent_commission,
            COUNT(DISTINCT c.id) AS collectors
        FROM tbl_collection c
        LEFT JOIN tbl_member m ON m.nmem_id = c.nmem_id
        {where}
        """,
        tuple(params),
    ) or {}


# ---------------------------------------------------------------------------
# Purchase Order (PO) module
# ---------------------------------------------------------------------------
def _ensure_collection_columns():
    """Per-payment agent commission rate, and the user.id of whoever recorded the
    payment (so the collector name shown is the person who actually added it —
    legacy rows resolve the old way via tbl_employee)."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute("ALTER TABLE tbl_collection ADD COLUMN IF NOT EXISTS nagent_commission NUMERIC(8,4)")
            cur.execute("ALTER TABLE tbl_collection ADD COLUMN IF NOT EXISTS collector_user_id INTEGER")
            # What kind of payment this is. Blank/NULL legacy rows are treated as a
            # regular "Contribution"; the office also offers embalming services.
            cur.execute("ALTER TABLE tbl_collection ADD COLUMN IF NOT EXISTS payment_type TEXT")
            # Member's e-signature captured at the point of payment (PNG data URL),
            # proving they acknowledged handing the money to the collector.
            cur.execute("ALTER TABLE tbl_collection ADD COLUMN IF NOT EXISTS member_signature TEXT")
            cur.execute("ALTER TABLE tbl_collection ADD COLUMN IF NOT EXISTS dsignature_at TIMESTAMPTZ")
        conn.commit()


def _ensure_member_columns():
    """Membership type old/new. Existing members are all 'old'; new members
    pick 'old' or 'new' at creation."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute("ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS cmem_membership_type VARCHAR(10)")
            cur.execute("UPDATE tbl_member SET cmem_membership_type = 'old' WHERE COALESCE(cmem_membership_type, '') = ''")
            # Real member auth: a bcrypt password hash the member sets on first login.
            # NULL means "not set yet" -> the member bootstraps with their birthdate
            # once and is then forced to choose a password.
            cur.execute("ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS password_hash TEXT")
            # Random, server-stored member session tokens (replaces the guessable
            # mem-<id> format so a token can't be forged from a member id).
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS member_session (
                    token TEXT PRIMARY KEY,
                    nmem_id INTEGER NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_member_session_nmem ON member_session(nmem_id)")
            # Members may edit their own Personal Data Sheet only once a month.
            cur.execute("ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS mem_pds_last_edited TIMESTAMPTZ")
            # Part I (Personal Information) fields to match the employee PDS.
            for col in (
                "ccitizenship", "cbloodtype", "cgsis_no", "cpagibig_no",
                "cphilhealth_no", "csss_no", "ctin_no",
            ):
                cur.execute(f"ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS {col} VARCHAR(120)")
        conn.commit()


# Member PDS Parts II-IV: same structure as the employee PDS, but member-scoped
# in their own tables so there is zero risk of colliding with employee PDS rows.
# key -> table, PK, plain text columns, and DATE columns (stored as real dates).
_MEMBER_PDS_SECTIONS = {
    "family": {
        "table": "tbl_member_pds_family", "pk": "nid", "part": "II",
        "cols": ["csurname", "cfname", "cmname", "csuffix", "crelationship",
                 "coccupation", "cemployer_busines_name", "cbusiness_address", "ctelephone_number"],
        "dates": ["dbirthdate"],
    },
    "education": {
        "table": "tbl_member_pds_education", "pk": "nid", "part": "III",
        "cols": ["clevel_name", "cschool_name", "ceducation_degree", "nyear_graduated",
                 "chonor_received", "nunit_earn"],
        "dates": ["dfrom", "dto"],
    },
    "eligibility": {
        "table": "tbl_member_pds_eligibility", "pk": "nid", "part": "IV",
        "cols": ["celigibility", "nrating", "cplace_exam", "clicense_no"],
        "dates": ["ddate_exam", "clicense_datevalidity"],
    },
    "work": {
        "table": "tbl_member_pds_work", "pk": "nid", "part": "IV",
        "cols": ["cposition_title", "compony_name", "nmonthly_salary", "csalary_grade",
                 "cstatus_appointment", "cisgoverment_service"],
        "dates": ["ddate_from", "ddate_to"],
    },
    "voluntary": {
        "table": "tbl_member_pds_voluntary", "pk": "nid", "part": "IV",
        "cols": ["corganization_address", "corg_position", "norg_numhours"],
        "dates": ["dorg_datefrom", "dorg_dateto"],
    },
    "training": {
        "table": "tbl_member_pds_training", "pk": "nid", "part": "IV",
        "cols": ["ctraining_description", "ctraining_conducted", "ctraining_numberhours", "ctraining_type"],
        "dates": ["dtraining_datefrom", "dtraining_dateto"],
    },
    "otherinfo": {
        "table": "tbl_member_pds_other", "pk": "nid", "part": "IV",
        "cols": ["cspecialskills", "cnonacademic", "corganization"],
        "dates": [],
    },
    "references": {
        "table": "tbl_member_pds_reference", "pk": "nid", "part": "IV",
        "cols": ["crefname", "crefmname", "creflname", "csuffix", "caddress", "ccontact_number"],
        "dates": [],
    },
    "govid": {
        "table": "tbl_member_pds_govid", "pk": "nid", "part": "IV",
        "cols": ["cgov_issued_iddesc", "cgov_idnumber", "dpalce_issuance"],
        "dates": [],
    },
}


def _ensure_member_pds_tables():
    """Create the member-scoped PDS Parts II-IV tables (family, education,
    eligibility, work, voluntary, training, other info, references, gov ID)."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            for key, d in _MEMBER_PDS_SECTIONS.items():
                text_cols = ", ".join(f"{c} TEXT" for c in d["cols"])
                date_cols = ", ".join(f"{c} DATE" for c in d["dates"])
                extra = (", " + date_cols) if date_cols else ""
                cur.execute(
                    f"""
                    CREATE TABLE IF NOT EXISTS {d['table']} (
                        {d['pk']} SERIAL PRIMARY KEY,
                        nmem_id INTEGER NOT NULL,
                        {text_cols}{extra},
                        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                    )
                    """
                )
                cur.execute(
                    f"CREATE INDEX IF NOT EXISTS idx_{d['table']}_mem ON {d['table']}(nmem_id)"
                )
        conn.commit()


def _ensure_package_request_table():
    """Package inquiry requests raised by members from the portal. Staff review
    them (Pending -> Contacted -> Approved/Declined); approving links the package
    to the member via tbl_member_package (the same 'inquire new package' flow)."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_package_request (
                    nreq_id SERIAL PRIMARY KEY,
                    nmem_id INTEGER NOT NULL,
                    npackage_id INTEGER NOT NULL,
                    cmode_payment VARCHAR(50),
                    cmessage TEXT,
                    cstatus VARCHAR(20) NOT NULL DEFAULT 'Pending',
                    reviewed_by INTEGER,
                    dreviewed TIMESTAMPTZ,
                    nmp_id INTEGER,
                    dcreated TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_package_request_mem ON tbl_package_request(nmem_id)")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_package_request_status ON tbl_package_request(cstatus)")
        conn.commit()


def _ensure_member_notification_table():
    """Per-member notifications for the processes a member actually has: payments,
    package inquiry requests, and package status changes."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_member_notification (
                    nnotif_id SERIAL PRIMARY KEY,
                    nmem_id INTEGER NOT NULL,
                    ccategory VARCHAR(30) NOT NULL,
                    ctitle TEXT NOT NULL,
                    cmessage TEXT,
                    clink VARCHAR(60),
                    is_read BOOLEAN NOT NULL DEFAULT FALSE,
                    dcreated TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_member_notif_mem ON tbl_member_notification(nmem_id)")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_member_notif_unread ON tbl_member_notification(nmem_id, is_read)")
        conn.commit()


def _notify_member(cur, member_id, category, title, message=None, link=None):
    """Insert a member notification on an existing cursor (same transaction as the
    action that triggered it). Best-effort — never let a notification break the
    underlying write."""
    if not member_id:
        return
    try:
        cur.execute(
            """
            INSERT INTO tbl_member_notification (nmem_id, ccategory, ctitle, cmessage, clink)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (member_id, category, title, message, link),
        )
    except Exception as exc:  # pragma: no cover - notifications must never break a write
        print(f"member notification warning: {exc}")


def _ensure_staff_notification_table():
    """Role-targeted notifications for staff. Each row is aimed at a role
    (collector / employee / agent / admin) so a signed-in staff member sees only
    the notifications dedicated to their role."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_staff_notification (
                    nnotif_id SERIAL PRIMARY KEY,
                    target_role VARCHAR(20) NOT NULL,
                    ccategory VARCHAR(30) NOT NULL,
                    ctitle TEXT NOT NULL,
                    cmessage TEXT,
                    clink VARCHAR(80),
                    is_read BOOLEAN NOT NULL DEFAULT FALSE,
                    dcreated TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_staff_notif_role ON tbl_staff_notification(target_role, is_read)")
        conn.commit()


def _notify_staff(cur, target_role, category, title, message=None, link=None):
    """Insert a role-targeted staff notification on an existing cursor (same
    transaction as the triggering action). Best-effort — never breaks the write."""
    if not target_role:
        return
    try:
        cur.execute(
            """
            INSERT INTO tbl_staff_notification (target_role, ccategory, ctitle, cmessage, clink)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (target_role, category, title, message, link),
        )
    except Exception as exc:  # pragma: no cover - notifications must never break a write
        print(f"staff notification warning: {exc}")


def _ensure_user_security_columns():
    """Force every employee off the shared 'default123' password: a
    must_change_password flag defaulting TRUE, so existing accounts are prompted
    to set their own password on next login."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute('ALTER TABLE "user" ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT TRUE')
            cur.execute('UPDATE "user" SET must_change_password = TRUE WHERE must_change_password IS NULL')
            # PDS may be edited only once a month by the owner (admins are exempt).
            cur.execute("ALTER TABLE tbl_employee ADD COLUMN IF NOT EXISTS pds_last_edited TIMESTAMPTZ")
        conn.commit()


def _ensure_member_package_schema():
    """A member can own MULTIPLE packages, each an independent record with its own
    status and payments. tbl_member_package holds those, and every payment
    (tbl_collection) points at the specific package it paid via nmp_id.

    Legacy data is migrated once: each member's single tbl_member.npackage_id
    becomes one tbl_member_package row, and existing payments are attached to it.
    tbl_member.npackage_id is kept as the member's 'primary' package for
    backward-compatible queries."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_member_package (
                    nmp_id SERIAL PRIMARY KEY,
                    nmem_id INTEGER NOT NULL,
                    npackage_id INTEGER,
                    cmem_status VARCHAR(30),
                    dmem_dateofmembership DATE,
                    dstatus_date DATE,
                    cmem_mode_payment VARCHAR(50),
                    ncommission TEXT,
                    recorded_by INTEGER,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_member_package_mem ON tbl_member_package(nmem_id)")
            cur.execute("ALTER TABLE tbl_collection ADD COLUMN IF NOT EXISTS nmp_id INTEGER")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_collection_nmp ON tbl_collection(nmp_id)")

            # One-time backfill: each member's legacy package -> a member_package row.
            cur.execute("SELECT COUNT(*) FROM tbl_member_package")
            if cur.fetchone()[0] == 0:
                cur.execute(
                    """
                    INSERT INTO tbl_member_package
                        (nmem_id, npackage_id, cmem_status, dmem_dateofmembership,
                         dstatus_date, cmem_mode_payment, ncommission, recorded_by)
                    SELECT nmem_id, npackage_id, cmem_status, dmem_dateofmembership,
                           dstatus_date, cmem_mode_payment, ncommission, id
                    FROM tbl_member
                    WHERE npackage_id IS NOT NULL
                    """
                )

            # One-time backfill: attach existing payments to the member's package.
            cur.execute("SELECT 1 FROM tbl_collection WHERE nmp_id IS NULL LIMIT 1")
            if cur.fetchone():
                cur.execute(
                    """
                    UPDATE tbl_collection c
                    SET nmp_id = mp.nmp_id
                    FROM (
                        SELECT DISTINCT ON (nmem_id) nmem_id, nmp_id
                        FROM tbl_member_package
                        ORDER BY nmem_id, nmp_id ASC
                    ) mp
                    WHERE c.nmem_id = mp.nmem_id AND c.nmp_id IS NULL
                    """
                )
        conn.commit()


def _ensure_plan_assignment_table():
    """Plan transfers between members. 'assigned' = the target is deceased and
    the plan is used for them; 'transferrable' = the target is alive."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_plan_assignment (
                    nassign_id SERIAL PRIMARY KEY,
                    source_member_id INTEGER NOT NULL,
                    target_member_id INTEGER NOT NULL,
                    target_deceased BOOLEAN NOT NULL DEFAULT FALSE,
                    status VARCHAR(20) NOT NULL,
                    remarks TEXT,
                    recorded_by INTEGER,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            # The package that was moved + how many payments followed it (for the record).
            cur.execute("ALTER TABLE tbl_plan_assignment ADD COLUMN IF NOT EXISTS package_id INTEGER")
            cur.execute("ALTER TABLE tbl_plan_assignment ADD COLUMN IF NOT EXISTS moved_payments INTEGER")
        conn.commit()


def _ensure_po_tables():
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_po (
                    po_id SERIAL PRIMARY KEY,
                    po_no VARCHAR(20) NOT NULL,
                    description VARCHAR(100)
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_po_item (
                    item_id SERIAL PRIMARY KEY,
                    po_id INTEGER REFERENCES tbl_po(po_id) ON DELETE CASCADE,
                    item_no VARCHAR(10) NOT NULL,
                    quantity INTEGER NOT NULL
                )
                """
            )
            # Unit of measurement per line item (added after the table's first version).
            cur.execute("ALTER TABLE tbl_po_item ADD COLUMN IF NOT EXISTS unit VARCHAR(20)")
            # Order date, so purchases can be tracked by week/month/year.
            cur.execute("ALTER TABLE tbl_po ADD COLUMN IF NOT EXISTS po_date DATE")
            cur.execute("UPDATE tbl_po SET po_date = CURRENT_DATE WHERE po_date IS NULL")
        conn.commit()


def _ensure_claims_schema():
    """The legacy claims tables/views were never migrated to the modern DB.
    Create empty structures matching the queries so the Claims CRC page connects
    (it shows empty states until claims data is imported)."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_hospital (
                    chospital_pmcc_no VARCHAR(50) PRIMARY KEY,
                    chospital_name VARCHAR(500)
                )
                """
            )
            # PhilHealth reference lookups migrated from the legacy DB, used by the
            # Claims CRC form pickers (illness/ICD codes and denial reasons).
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_illness (
                    cillness_code VARCHAR(50) PRIMARY KEY,
                    cillness_desc TEXT
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_denial (
                    ndenial_code VARCHAR(50) PRIMARY KEY,
                    cdenial_desc TEXT
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_claims (
                    nclaims_id SERIAL PRIMARY KEY,
                    claimsnumber VARCHAR(50),
                    cseries_number VARCHAR(50),
                    cmembers_pin VARCHAR(50),
                    cmembers_name VARCHAR(150),
                    cmembers_mname VARCHAR(150),
                    cmembers_lname VARCHAR(150),
                    cpatients_name VARCHAR(150),
                    cpatients_mname VARCHAR(150),
                    cpatients_lname VARCHAR(150),
                    chospital_pmcc_no VARCHAR(50),
                    ddate_admission DATE,
                    ddate_discharge DATE,
                    cillness_code VARCHAR(50),
                    ndenial_code VARCHAR(50),
                    cclaims_type VARCHAR(50),
                    cstatus VARCHAR(30),
                    crc_remarks TEXT,
                    ddate_bas_received DATE,
                    ddate_crc_receive DATE,
                    ddate_order_generation DATE,
                    namount NUMERIC(20,2),
                    chitp_partner VARCHAR(150),
                    ccase_number VARCHAR(50),
                    ncol_amount NUMERIC(20,2),
                    ccol_or_number VARCHAR(50),
                    dcol_or_date DATE,
                    dcol_date_reg DATE,
                    id INTEGER,
                    isrecieved VARCHAR(30),
                    c_comstatus VARCHAR(30),
                    ncrc_id INTEGER,
                    nmem_id INTEGER,
                    endorsed_by INTEGER
                )
                """
            )
            # `endorsed_by` = the user.id who endorsed the claim to the CRC (added
            # after the table's first version, so ALTER covers existing databases).
            cur.execute("ALTER TABLE tbl_claims ADD COLUMN IF NOT EXISTS endorsed_by INTEGER")
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_crc (
                    ncrc_id SERIAL PRIMARY KEY,
                    nclaims_id INTEGER,
                    ccase_number VARCHAR(50),
                    cstatus VARCHAR(30),
                    ddate_crc_receive DATE,
                    ddate_order_generation DATE,
                    crc_remarks TEXT,
                    id INTEGER
                )
                """
            )
            # Status-bucket views the endpoints read from.
            cur.execute("CREATE OR REPLACE VIEW tbl_claims_approved AS SELECT * FROM tbl_claims WHERE UPPER(COALESCE(cstatus,'')) = 'APPROVED'")
            cur.execute("CREATE OR REPLACE VIEW tbl_claims_denied AS SELECT * FROM tbl_claims WHERE UPPER(COALESCE(cstatus,'')) = 'DENIED'")
            cur.execute("CREATE OR REPLACE VIEW tbl_claims_endorsed_no_status AS SELECT * FROM tbl_claims WHERE ddate_bas_received IS NOT NULL AND UPPER(COALESCE(cstatus,'')) NOT IN ('APPROVED','DENIED')")
            cur.execute("CREATE OR REPLACE VIEW tbl_claims_not_yet_endorsed AS SELECT * FROM tbl_claims WHERE ddate_bas_received IS NULL")
        conn.commit()


def _ensure_certificate_table():
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_certificate (
                    cert_id SERIAL PRIMARY KEY,
                    cert_no VARCHAR(30) NOT NULL,
                    nmem_id INTEGER,
                    ctype VARCHAR(20) NOT NULL,
                    dissued DATE NOT NULL,
                    issued_by INTEGER
                )
                """
            )
        conn.commit()


def _ensure_employee_pds_columns():
    """Real civil-status column for the employee PDS.

    tbl_employee never had one, so the PDS form was pointed at `status` -- the
    account enable/disable flag. Section I therefore showed "10" as the civil
    status, and saving would have written free text into it.
    """
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute("ALTER TABLE tbl_employee ADD COLUMN IF NOT EXISTS ccivil_status VARCHAR(30)")
            # Anything already sitting in `status` that is clearly a civil
            # status rather than '10'/'0' is moved across, then reset.
            cur.execute(
                """
                UPDATE tbl_employee
                SET ccivil_status = status, status = '10'
                WHERE COALESCE(status,'') NOT IN ('', '0', '10')
                """
            )
        conn.commit()


MEMBER_APPROVAL_STATES = ("Approved", "Pending", "Declined")


def _ensure_member_approval_schema():
    """Agent-enrolled members arrive as a request the office checks.

    An agent works in the field and cannot verify the paperwork, so a member they
    enrol lands as Pending and an employee approves or declines it. Everything
    already in the table predates this and is treated as Approved, so no existing
    member disappears from the office's lists.
    """
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS cmem_approval_status VARCHAR(12)"
            )
            cur.execute(
                "ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS dmem_approved_at TIMESTAMP"
            )
            cur.execute(
                "ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS nmem_approved_by INTEGER"
            )
            # Backfill only the NULLs, so re-running never overwrites a decision.
            cur.execute(
                "UPDATE tbl_member SET cmem_approval_status = 'Approved'"
                " WHERE cmem_approval_status IS NULL OR cmem_approval_status = ''"
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS idx_member_approval_status"
                " ON tbl_member (cmem_approval_status)"
            )
        conn.commit()


def _ensure_member_series_schema():
    """Series number, kept SEPARATE from nmem_id.

    nmem_id is the primary key, so it can only ever hold one member #1. The
    office numbers old and new members in independent series, and both may hold
    000001. That needs its own column plus a uniqueness rule scoped to the
    membership type, rather than the global one the primary key enforces.
    """
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute("ALTER TABLE tbl_member ADD COLUMN IF NOT EXISTS cmem_series_no VARCHAR(20)")
            cur.execute(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS idx_member_series_per_type
                ON tbl_member (LOWER(COALESCE(NULLIF(cmem_membership_type,''),'old')), cmem_series_no)
                WHERE cmem_series_no IS NOT NULL AND cmem_series_no <> ''
                """
            )
        conn.commit()


def _next_member_series(cur, membership_type: str) -> str:
    """Lowest unused series number within this membership type, 6 digits."""
    cur.execute(
        """
        SELECT COALESCE(MAX(CAST(cmem_series_no AS BIGINT)), 0) + 1 AS next
        FROM tbl_member
        WHERE LOWER(COALESCE(NULLIF(cmem_membership_type,''),'old')) = LOWER(%s)
          AND cmem_series_no ~ '^[0-9]+$'
        """,
        (membership_type,),
    )
    row = cur.fetchone()
    nxt = (row["next"] if isinstance(row, dict) else row[0]) or 1
    return str(int(nxt)).zfill(6)


def _ensure_member_id_sequence():
    """Pull tbl_member's id sequence back in line with the table at startup.

    The sequence can end up far ahead of the real data -- setval is NOT undone
    by a ROLLBACK, so a single stray call (a dry run, a bulk import script)
    leaves it permanently advanced and new members get wild ids. max+1 is always
    free, so lowering it to max() is safe; it is only raised, never lowered,
    past a real row.
    """
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT setval(pg_get_serial_sequence('tbl_member', 'nmem_id'),"
                " GREATEST((SELECT COALESCE(MAX(nmem_id), 0) FROM tbl_member), 1), true)"
            )
        conn.commit()


def _ensure_staff_assignment_schema():
    """Where a staff member sits when collecting (e.g. "Table 1"), and the
    Agent / Collector position that grants agent write access without an
    agent's read scoping."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute('ALTER TABLE "user" ADD COLUMN IF NOT EXISTS collection_table VARCHAR(50)')
            cur.execute(
                """
                INSERT INTO tbl_position (cpost_name, cpos_code)
                SELECT %s, %s
                WHERE NOT EXISTS (SELECT 1 FROM tbl_position WHERE LOWER(cpost_name) = LOWER(%s))
                """,
                (AGENT_COLLECTOR_POSITION, "Agent/Collector", AGENT_COLLECTOR_POSITION),
            )
        conn.commit()


def _ensure_account_status_permission():
    """Register the permission that lets non-admins enable/disable accounts.

    Enabling and disabling used to be hardcoded to admin. It is now a grantable
    legacy permission so the office can suspend a departing employee's login
    without holding the admin password. The item is created if the legacy
    auth_item table does not already carry it."""
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO auth_item (name, type, description)
                SELECT %s, 1, 'Enable or disable a user account'
                WHERE NOT EXISTS (SELECT 1 FROM auth_item WHERE name = %s)
                """,
                (ACCOUNT_STATUS_PERMISSION, ACCOUNT_STATUS_PERMISSION),
            )
        conn.commit()


@app.on_event("startup")
def _bootstrap_optional_schema():
    for ensure in (_ensure_account_status_permission, _ensure_member_approval_schema, _ensure_po_tables, _ensure_claims_schema, _ensure_certificate_table, _ensure_activity_log_table, _ensure_collection_columns, _ensure_member_columns, _ensure_member_pds_tables, _ensure_package_request_table, _ensure_member_notification_table, _ensure_staff_notification_table, _ensure_user_security_columns, _ensure_member_package_schema, _ensure_plan_assignment_table, _ensure_legality_table, _ensure_staff_assignment_schema, _ensure_member_id_sequence, _ensure_member_series_schema, _ensure_employee_pds_columns):
        try:
            ensure()
        except Exception as exc:  # pragma: no cover - defensive
            print(f"schema bootstrap warning ({ensure.__name__}): {exc}")


def _po_date_filter(date_from: Optional[str], date_to: Optional[str]):
    """Build the shared PO date WHERE fragments/params for filtering by period."""
    clauses = []
    params: list = []
    if date_from:
        clauses.append("p.po_date >= %s")
        params.append(_resolve_date_text(date_from, "date_from"))
    if date_to:
        clauses.append("p.po_date <= %s")
        params.append(_resolve_date_text(date_to, "date_to"))
    return clauses, params


@app.get("/api/po/summary")
async def po_summary(date_from: Optional[str] = Query(default=None), date_to: Optional[str] = Query(default=None)):
    _ensure_po_tables()
    clauses, params = _po_date_filter(date_from, date_to)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    return fetch_one(
        f"""
        SELECT
            COUNT(DISTINCT p.po_id) AS total_po,
            COUNT(i.item_id) AS total_items,
            COALESCE(SUM(i.quantity), 0) AS total_quantity
        FROM tbl_po p
        LEFT JOIN tbl_po_item i ON i.po_id = p.po_id
        {where}
        """,
        tuple(params),
    ) or {}


@app.get("/api/po/recent")
async def po_recent(
    q: str = Query(default=""),
    date_from: Optional[str] = Query(default=None),
    date_to: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    _ensure_po_tables()
    clauses, params = _po_date_filter(date_from, date_to)
    if q.strip():
        clauses.append("(p.po_no ILIKE %s OR COALESCE(p.description,'') ILIKE %s)")
        like = f"%{q.strip()}%"
        params += [like, like]
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params += [limit, offset]
    return fetch_all(
        f"""
        SELECT p.po_id, p.po_no, COALESCE(p.description,'') AS description,
               to_char(p.po_date, 'YYYY-MM-DD') AS po_date,
               COALESCE((SELECT COUNT(*) FROM tbl_po_item i WHERE i.po_id = p.po_id),0) AS item_count,
               COALESCE((SELECT SUM(quantity) FROM tbl_po_item i WHERE i.po_id = p.po_id),0) AS total_quantity
        FROM tbl_po p
        {where}
        ORDER BY p.po_date DESC NULLS LAST, p.po_id DESC
        LIMIT %s OFFSET %s
        """,
        tuple(params),
    )


@app.get("/api/po/{po_id}")
async def po_detail(po_id: int):
    _ensure_po_tables()
    po = fetch_one("SELECT po_id, po_no, COALESCE(description,'') AS description, to_char(po_date,'YYYY-MM-DD') AS po_date FROM tbl_po WHERE po_id = %s", (po_id,))
    if not po:
        raise HTTPException(status_code=404, detail="PO not found")
    po["items"] = fetch_all(
        "SELECT item_id, po_id, item_no, quantity, COALESCE(unit,'') AS unit FROM tbl_po_item WHERE po_id = %s ORDER BY item_id ASC",
        (po_id,),
    )
    return po


@app.post("/api/po")
async def create_po(payload: PoWriteRequest):
    _ensure_po_tables()
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            po_no = (payload.po_no or "").strip()
            if not po_no:
                po_no = _next_serial(cur, "tbl_po", "po_no", f"PO-{date.today().year}-", 5)
            po_date = _resolve_date_text(payload.po_date, "PO date", default_today=True)
            cur.execute(
                "INSERT INTO tbl_po (po_no, description, po_date) VALUES (%s,%s,%s::date) RETURNING po_id, po_no",
                (po_no, payload.description, po_date),
            )
            created = _require_row(cur.fetchone(), "Purchase order")
            po_id = created["po_id"]

            # Insert the PO's line items in the same transaction (the PO IS its list).
            items_added = 0
            for line in (payload.items or []):
                quantity = line.quantity
                if quantity is None or int(quantity) <= 0:
                    continue  # skip blank rows
                item_no = (line.item_no or "").strip()
                if not item_no:
                    cur.execute(
                        "SELECT COALESCE(MAX(NULLIF(regexp_replace(item_no, '\\D', '', 'g'), '')::int), 0) + 1 AS n "
                        "FROM tbl_po_item WHERE po_id = %s",
                        (po_id,),
                    )
                    item_no = str(cur.fetchone()["n"]).zfill(3)
                cur.execute(
                    "INSERT INTO tbl_po_item (po_id, item_no, quantity, unit) VALUES (%s,%s,%s,%s)",
                    (po_id, item_no, int(quantity), (line.unit or "").strip() or None),
                )
                items_added += 1
        conn.commit()
    return {"status": "created", "po_id": po_id, "po_no": created["po_no"], "items_added": items_added}


@app.put("/api/po/{po_id}")
async def update_po(po_id: int, payload: PoWriteRequest):
    _ensure_po_tables()
    existing = fetch_one("SELECT po_id, po_no FROM tbl_po WHERE po_id = %s", (po_id,))
    if not existing:
        raise HTTPException(status_code=404, detail="PO not found")
    # Preserve the existing PO number if the field is left blank on edit.
    po_no = (payload.po_no or "").strip() or existing["po_no"]
    po_date = _resolve_date_text(payload.po_date, "PO date") if payload.po_date else None
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE tbl_po SET po_no = %s, description = %s, po_date = COALESCE(%s::date, po_date) WHERE po_id = %s",
                (po_no, payload.description, po_date, po_id),
            )
        conn.commit()
    return {"status": "updated", "po_id": po_id, "po_no": po_no}


@app.delete("/api/po/{po_id}")
async def delete_po(po_id: int):
    _ensure_po_tables()
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM tbl_po WHERE po_id = %s", (po_id,))
            deleted = cur.rowcount
        conn.commit()
    if not deleted:
        raise HTTPException(status_code=404, detail="PO not found")
    return {"status": "deleted", "po_id": po_id}


@app.post("/api/po/{po_id}/items")
async def create_po_item(po_id: int, payload: PoItemWriteRequest):
    _ensure_po_tables()
    po = fetch_one("SELECT po_id FROM tbl_po WHERE po_id = %s", (po_id,))
    if not po:
        raise HTTPException(status_code=404, detail="PO not found")
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            item_no = (payload.item_no or "").strip()
            if not item_no:
                # Auto-number line items sequentially within this PO (001, 002, ...).
                cur.execute(
                    "SELECT COALESCE(MAX(NULLIF(regexp_replace(item_no, '\\D', '', 'g'), '')::int), 0) + 1 AS n "
                    "FROM tbl_po_item WHERE po_id = %s",
                    (po_id,),
                )
                item_no = str(cur.fetchone()["n"]).zfill(3)
            cur.execute(
                "INSERT INTO tbl_po_item (po_id, item_no, quantity, unit) VALUES (%s,%s,%s,%s) RETURNING item_id, item_no",
                (po_id, item_no, payload.quantity, (payload.unit or "").strip() or None),
            )
            created = _require_row(cur.fetchone(), "Purchase order item")
        conn.commit()
    return {"status": "created", "item_id": created["item_id"], "item_no": created["item_no"]}


@app.delete("/api/po/items/{item_id}")
async def delete_po_item(item_id: int):
    _ensure_po_tables()
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM tbl_po_item WHERE item_id = %s", (item_id,))
            deleted = cur.rowcount
        conn.commit()
    if not deleted:
        raise HTTPException(status_code=404, detail="PO item not found")
    return {"status": "deleted", "item_id": item_id}


def _pds_target_belongs_to(target_id: int, caller_uid: int, id_kind: str = "any") -> bool:
    """Does this PDS target (an emp_id OR a nuser_id) belong to this caller?

    Asked as a direct question rather than by resolving the target to a single
    owner first. The two id-spaces overlap badly -- 135 employees have an emp_id
    that is also somebody else's nuser_id -- so "resolve then compare" picked the
    wrong row and refused people access to their OWN sheet: asking for emp_id 691
    (Rechiel Nalam, owner 812) matched ANN MARIE GARCIA, whose nuser_id is 691.

    A single row that ties the target to the caller is unambiguous, and cannot
    grant access to anyone else's sheet.
    """
    if id_kind == "emp":
        sql = "SELECT 1 AS ok FROM tbl_employee WHERE nuser_id = %s AND emp_id = %s LIMIT 1"
        args = (caller_uid, target_id)
    elif id_kind == "user":
        sql = "SELECT 1 AS ok FROM tbl_employee WHERE nuser_id = %s AND nuser_id = %s LIMIT 1"
        args = (caller_uid, target_id)
    else:
        # Reads accept either id-space, which is how the PDS page loads a sheet.
        sql = ("SELECT 1 AS ok FROM tbl_employee"
               " WHERE nuser_id = %s AND (emp_id = %s OR nuser_id = %s) LIMIT 1")
        args = (caller_uid, target_id, target_id)
    return bool(fetch_one(sql, args))


def _assert_pds_access(request: Request, target_id: int, id_kind: str = "any") -> None:
    """PDS is personal: a non-admin may only read/write their OWN sheet, while
    admins may access anyone's.

    id_kind says which id-space target_id is in. Writes pass 'emp' or 'user' so
    the check is exact -- accepting either space lets the two overlap, and one
    user's id happening to equal another's emp_id would otherwise open that
    person's sheet (user 690 vs emp_id 690 did exactly that).
    """
    caller = _caller_identity(request)
    if caller is None:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if caller["role"] == "admin":
        return
    if not _pds_target_belongs_to(target_id, caller["id"], id_kind):
        raise HTTPException(status_code=403, detail="You can only view or edit your own PDS")


def _assert_pds_row_access(request: Request, config: dict, row_id: int) -> None:
    """Owner check for a single sub-section row (identified by its own pk). The
    row's `id` column holds the owning related_id (nuser_id/emp_id)."""
    caller = _caller_identity(request)
    if caller is None:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if caller["role"] == "admin":
        return
    row = fetch_one(
        f"SELECT id FROM {config['table']} WHERE {config['pk']} = %s LIMIT 1",
        (row_id,),
    )
    owner = row.get("id") if row else None
    if owner is None or not _pds_target_belongs_to(int(owner), caller["id"]):
        raise HTTPException(status_code=403, detail="You can only edit your own PDS")


@app.get("/api/pds/me")
async def my_pds(request: Request):
    """The signed-in employee's OWN Personal Data Sheet. This is what the
    "My Account" page loads by default. get_pds_payload accepts the user id
    (nuser_id) directly, so no emp_id lookup is needed here."""
    caller = _account_from_token(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    return get_pds_payload(int(caller["id"]))


@app.get("/api/pds/latest")
async def latest_pds(request: Request):
    # Browsing "the latest employee" is an admin-only convenience — ordinary
    # staff should only ever see their own sheet (via /api/pds/me).
    caller = _caller_identity(request)
    if not caller or caller["role"] != "admin":
        raise HTTPException(status_code=403, detail="Only administrators can browse other employees' PDS")

    latest_employee = fetch_one(
        """
        SELECT emp_id, nuser_id
        FROM tbl_employee
        ORDER BY emp_id DESC
        LIMIT 1
        """
    )

    if not latest_employee:
        raise HTTPException(status_code=404, detail="PDS profile not found")

    # Pass the nuser_id when present so get_pds_payload's nuser-preferring lookup
    # resolves to this exact employee (emp_id alone can collide with a user id).
    target = latest_employee.get("nuser_id") or latest_employee.get("emp_id")
    return get_pds_payload(int(target))


@app.get("/api/pds/{member_id}")
async def pds_by_member_id(member_id: int, request: Request):
    _assert_pds_access(request, member_id)
    return get_pds_payload(member_id)


# Column order used by the Section I (personal information) update.
_PDS_PERSONAL_COLUMNS = [
    "first_name", "middle_name", "last_name", "suffix",
    # ccivil_status, NOT status: the PDS form's Civil Status was wired to the
    # employee's ACCOUNT status column, so the sheet displayed "10" and saving
    # it wrote "Married" into a field that is meant to hold '10'/'0'.
    "cgender", "ccivil_status", "ccitizenship", "cplaceofbirth",
    "cheight", "cweight", "cbloodtype",
    "cgsis_no", "cpagibig_no", "cphilhealth_no", "csss_no", "ctin_no",
    "cmobile_no", "ctelephone_no",
    "resident_houseblocklotno", "cresident_street", "resident_sub_villagge",
    "resident_brgy", "resident_city", "resident_province", "cresidential_zipcode",
    "permanent_house_block_lot_no", "permanent_street", "permanent_sub_village",
    "permanent_brgy", "permanent_city", "permanent_province", "cpermanent_zipcode",
]


# Config-driven CRUD for the repeating PDS sub-sections. Each links to the owning
# user via its `id` column (the value used to load the PDS = nuser_id or emp_id).
_PDS_SECTIONS = {
    "family": {
        "table": "tbl_family_background", "pk": "nfamily_id",
        "fields": ["csurname", "cfname", "cmname", "csuffix", "coccupation",
                   "cemployer_busines_name", "cbusiness_address", "ctelephone_number",
                   "crelationship", "dbirthdate"],
        "dates": ["dbirthdate"],
        "required": ["csurname", "cfname", "crelationship", "dbirthdate"],
    },
    "education": {
        "table": "tbl_education", "pk": "neduc_id",
        "fields": ["clevel_name", "cschool_name", "ceducation_degree", "dfrom", "dto",
                   "nyear_graduated", "chonor_received", "nunit_earn"],
        "dates": ["dfrom", "dto"],
        "required": ["clevel_name", "cschool_name", "ceducation_degree", "dfrom", "dto"],
    },
    "eligibility": {
        "table": "tbl_eligibility", "pk": "neligibility_no",
        "fields": ["celigibility", "nrating", "ddate_exam", "cplace_exam",
                   "clicense_no", "clicense_datevalidity"],
        "dates": ["ddate_exam", "clicense_datevalidity"],
        "required": ["celigibility"],
    },
    "work": {
        "table": "tbl_workexperience", "pk": "nwork_id",
        "fields": ["ddate_from", "ddate_to", "cposition_title", "compony_name",
                   "nmonthly_salary", "csalary_grade", "cstatus_appointment", "cisgoverment_service"],
        "dates": ["ddate_from", "ddate_to"],
        "required": ["ddate_from", "cposition_title", "compony_name", "cstatus_appointment", "cisgoverment_service"],
    },
    "voluntary": {
        "table": "tbl_volunter", "pk": "nvolunter_id",
        "fields": ["corganization_address", "dorg_datefrom", "dorg_dateto", "norg_numhours", "corg_position"],
        "dates": ["dorg_datefrom", "dorg_dateto"],
        "required": ["corganization_address", "dorg_datefrom", "corg_position"],
    },
    "training": {
        "table": "tbl_training", "pk": "ntraining_id",
        "fields": ["ctraining_description", "dtraining_datefrom", "dtraining_dateto",
                   "ctraining_numberhours", "ctraining_type", "ctraining_conducted"],
        "dates": ["dtraining_datefrom", "dtraining_dateto"],
        "required": ["ctraining_description", "dtraining_datefrom", "ctraining_conducted"],
    },
    "otherinfo": {
        "table": "tbl_otherinfo", "pk": "notherid",
        "fields": ["cspecialskills", "cnonacademic", "corganization"],
        "dates": [],
        "required": [],
    },
    "references": {
        "table": "tbl_characterref", "pk": "nrefid",
        "fields": ["crefname", "crefmname", "creflname", "csuffix", "caddress", "ccontact_number"],
        "dates": [],
        "required": ["crefname", "creflname"],
    },
    "govid": {
        "table": "tbl_govissuedid", "pk": "nissued_id",
        "fields": ["cgov_issued_iddesc", "cgov_idnumber", "dpalce_issuance"],
        "dates": [],
        "required": ["cgov_issued_iddesc", "cgov_idnumber", "dpalce_issuance"],
    },
}


def _pds_section(section: str) -> dict:
    config = _PDS_SECTIONS.get(section)
    if not config:
        raise HTTPException(status_code=404, detail="Unknown PDS section")
    return config


def _pds_section_values(config: dict, payload: dict) -> list:
    values = []
    for column in config["fields"]:
        raw = payload.get(column)
        if column in config["dates"]:
            values.append(_resolve_date_text(raw, column))
            continue
        if isinstance(raw, str):
            raw = raw.strip() or None
        if raw in ("", None):
            if column in config["required"]:
                raise HTTPException(status_code=400, detail=f"{column} is required")
            values.append(None)
        else:
            values.append(raw)
    return values


@app.get("/api/pds/{user_id}/sections/{section}")
async def list_pds_section(user_id: int, section: str, request: Request):
    _assert_pds_access(request, user_id)
    config = _pds_section(section)
    return fetch_all(
        f"SELECT {config['pk']}, {', '.join(config['fields'])} FROM {config['table']} "
        f"WHERE id = %s ORDER BY {config['pk']} ASC",
        (user_id,),
    )


@app.post("/api/pds/{user_id}/sections/{section}")
async def create_pds_section(user_id: int, section: str, payload: dict, request: Request):
    _assert_pds_access(request, user_id, id_kind="user")
    config = _pds_section(section)
    values = _pds_section_values(config, payload)
    columns = config["fields"] + ["id"]
    placeholders = ", ".join(["%s"] * len(columns))
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"INSERT INTO {config['table']} ({', '.join(columns)}) VALUES ({placeholders}) "
                f"RETURNING {config['pk']}",
                tuple(values + [user_id]),
            )
            created = _require_row(cur.fetchone(), "PDS entry")
        conn.commit()
    return {"status": "created", "id": created[config["pk"]]}


@app.put("/api/pds/sections/{section}/{row_id}")
async def update_pds_section(section: str, row_id: int, payload: dict, request: Request):
    config = _pds_section(section)
    _assert_pds_row_access(request, config, row_id)
    existing = fetch_one(
        f"SELECT {config['pk']} FROM {config['table']} WHERE {config['pk']} = %s LIMIT 1",
        (row_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="Record not found")
    values = _pds_section_values(config, payload)
    set_clause = ", ".join(f"{column} = %s" for column in config["fields"])
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"UPDATE {config['table']} SET {set_clause} WHERE {config['pk']} = %s",
                tuple(values + [row_id]),
            )
        conn.commit()
    return {"status": "updated", "id": row_id}


@app.delete("/api/pds/sections/{section}/{row_id}")
async def delete_pds_section(section: str, row_id: int, request: Request):
    config = _pds_section(section)
    _assert_pds_row_access(request, config, row_id)
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(f"DELETE FROM {config['table']} WHERE {config['pk']} = %s", (row_id,))
            deleted = cur.rowcount
        conn.commit()
    if not deleted:
        raise HTTPException(status_code=404, detail="Record not found")
    return {"status": "deleted", "id": row_id}


@app.put("/api/pds/{emp_id}/personal")
async def update_pds_personal(emp_id: int, payload: PdsPersonalRequest, request: Request):
    _assert_pds_access(request, emp_id, id_kind="emp")
    existing = fetch_one(
        """
        SELECT emp_id,
               to_char(pds_last_edited, 'YYYY-MM-DD') AS last_edited,
               (pds_last_edited IS NOT NULL AND pds_last_edited > now() - interval '1 month') AS locked
        FROM tbl_employee WHERE emp_id = %s LIMIT 1
        """,
        (emp_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="PDS profile not found")

    # A PDS can be edited only once a month by its owner; admins are exempt.
    caller = _caller_identity(request)
    is_admin = bool(caller and caller["role"] == "admin")
    if existing.get("locked") and not is_admin:
        raise HTTPException(
            status_code=429,
            detail=f"Your PDS can only be edited once a month (last edited {existing.get('last_edited')}).",
        )

    data = payload.model_dump()
    birthdate = _resolve_date_text(data.get("birthdate"), "birth date")

    set_fragments = [f"{column} = %s" for column in _PDS_PERSONAL_COLUMNS] + ["birthdate = %s::date", "pds_last_edited = now()"]
    values = [
        (data.get(column).strip() if isinstance(data.get(column), str) else data.get(column))
        or None
        for column in _PDS_PERSONAL_COLUMNS
    ]
    values.append(birthdate)
    values.append(emp_id)

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"UPDATE tbl_employee SET {', '.join(set_fragments)} WHERE emp_id = %s RETURNING emp_id",
                tuple(values),
            )
            updated = _require_row(cur.fetchone(), "Employee PDS")
        conn.commit()

    return {"status": "updated", "emp_id": updated["emp_id"]}


# ---------------------------------------------------------------------------
# Legality documents (permits and certificates shown on the landing page)
#
# These were hard-coded into landing.html, so renewing a permit meant editing
# markup and rebuilding both apps. They now live here, with the scan stored as
# bytes, so an admin can update them from Master Data and every installed copy
# picks the change up on next load.
# ---------------------------------------------------------------------------
LEGALITY_SEED = [
    ("Mata Memorial Chapel", "Funeral parlor & services", "LGU", "Mayor's Business Permit",
     "Funeral parlor & services, coffin retail and manufacture - City of Butuan",
     "Permit No. 2025-15278", "Issued 24 Apr 2025 · revised 27 Aug 2025", "2025-12-31",
     "business-permit-mata-memorial.jpg", 1),
    ("Mata Memorial Chapel", "Funeral parlor & services", "BFP", "Fire Safety Inspection",
     "Bureau of Fire Protection - classified as Business Occupancy",
     "FSIC R13-ADN-25-04-13,175", "Issued 23 Apr 2025 · valid until 23 Apr 2026", "2026-04-23",
     "fire-safety-mata-memorial.jpg", 2),
    ("Mata Memorial Chapel", "Funeral parlor & services", "CHO", "Sanitary Permit",
     "City Health Office - to operate a funeral parlor / funeral services",
     "Permit No. 2025-16411", "Issued 12 Feb 2025 · valid until 31 Dec 2025", "2025-12-31",
     "sanitary-permit-mata-memorial.jpg", 3),
    ("Mata Memorial Chapel", "Funeral parlor & services", "CENRO", "Environmental Clearance",
     "City Environment & Natural Resources Department, Butuan City",
     "EC No. BXU-04-16302-2025", "Issued 24 Apr 2025", None,
     "environmental-clearance-mata-memorial.jpg", 4),
    ("Mar Mata Funeral Lay-Away", "Pre-need life plans", "LGU", "Mayor's Business Permit",
     "Pre-need life plan - City of Butuan",
     "Permit No. 2025-15279", "Issued 24 Apr 2025", "2025-12-31",
     "business-permit-mar-mata.jpg", 5),
    ("Mar Mata Funeral Lay-Away", "Pre-need life plans", "DTI", "Business Name Registration",
     "Department of Trade & Industry - Region 13 (Caraga)",
     "Cert. No. 05871028", "Registered 26 Feb 2019 · valid until 26 Feb 2024", "2024-02-26",
     "dti-business-name-mar-mata.jpg", 6),
    ("Mar Mata Funeral Lay-Away", "Pre-need life plans", "BFP", "Fire Safety Inspection",
     "Bureau of Fire Protection - classified as Business Occupancy",
     "FSIC R13-ADN-25-03-13,174", "Issued 23 Apr 2025 · valid until 23 Apr 2026", "2026-04-23",
     "fire-safety-mar-mata.jpg", 7),
    ("Mar Mata Funeral Lay-Away", "Pre-need life plans", "DOH", "Embalmer's Licence",
     "Committee of Examiners for Undertakers & Embalmers - held by the proprietor",
     "Licence No. 2080", "Renewed 16 May 2022 · valid until 13 Apr 2025", "2025-04-13",
     "embalmer-license-mata.jpg", 8),
]


def _ensure_legality_table():
    with psycopg.connect(get_db_url()) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS tbl_legality (
                    nlegal_id    SERIAL PRIMARY KEY,
                    centity      VARCHAR(120) NOT NULL,
                    centity_note VARCHAR(160),
                    cbadge       VARCHAR(24),
                    ctitle       VARCHAR(160) NOT NULL,
                    cdescription TEXT,
                    creference   VARCHAR(120),
                    cvalidity    VARCHAR(200),
                    dexpiry      DATE,
                    image_data   BYTEA,
                    image_mime   VARCHAR(60),
                    nsort        INTEGER NOT NULL DEFAULT 0,
                    is_active    BOOLEAN NOT NULL DEFAULT TRUE
                )
                """
            )
            cur.execute("SELECT COUNT(*) FROM tbl_legality")
            if cur.fetchone()[0] == 0:
                # First run: import the eight cards that were baked into the page,
                # loading each scan from www/assets/img/certs so nothing is lost.
                certs_dir = os.path.join(
                    os.path.dirname(__file__), os.pardir, os.pardir, "www", "assets", "img", "certs"
                )
                for row in LEGALITY_SEED:
                    (entity, note, badge, title, desc, ref, validity, expiry, filename, sort) = row
                    blob = None
                    try:
                        with open(os.path.join(certs_dir, filename), "rb") as fh:
                            blob = fh.read()
                    except OSError:
                        pass
                    cur.execute(
                        """
                        INSERT INTO tbl_legality
                            (centity, centity_note, cbadge, ctitle, cdescription, creference,
                             cvalidity, dexpiry, image_data, image_mime, nsort, is_active)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,TRUE)
                        """,
                        (entity, note, badge, title, desc, ref, validity, expiry,
                         blob, "image/jpeg" if blob else None, sort),
                    )
        conn.commit()


class LegalityWriteRequest(BaseModel):
    centity: str
    centity_note: Optional[str] = None
    cbadge: Optional[str] = None
    ctitle: str
    cdescription: Optional[str] = None
    creference: Optional[str] = None
    cvalidity: Optional[str] = None
    dexpiry: Optional[str] = None
    nsort: Optional[int] = 0
    is_active: Optional[bool] = True
    image_base64: Optional[str] = None   # data URL or bare base64; replaces the scan


def _require_admin(request: Request) -> dict:
    caller = _caller_identity(request)
    if not caller:
        raise HTTPException(status_code=401, detail="Employee authentication required")
    if "Admin" not in get_user_permissions(int(caller["id"])):
        raise HTTPException(status_code=403, detail="Admin access required")
    return caller


def _decode_image(value: Optional[str]):
    """Accept either a data: URL or bare base64. Returns (bytes, mime) or (None, None)."""
    if not value:
        return None, None
    mime = "image/jpeg"
    payload = value
    if value.startswith("data:"):
        header, _, payload = value.partition(",")
        if ";" in header:
            mime = header[5:header.index(";")] or mime
    try:
        blob = base64.b64decode(payload, validate=False)
    except Exception:
        raise HTTPException(status_code=400, detail="The image could not be read.")
    if len(blob) > 4 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Image is too large (max 4 MB).")
    return blob, mime


_LEGALITY_COLUMNS = (
    "nlegal_id, centity, centity_note, cbadge, ctitle, cdescription, creference, "
    "cvalidity, to_char(dexpiry, 'YYYY-MM-DD') AS dexpiry, nsort, is_active, "
    "(image_data IS NOT NULL) AS has_image"
)


@app.get("/api/public/legalities")
async def public_legalities():
    """Read-only feed for the landing page, which renders before anyone signs in."""
    return fetch_all(
        f"SELECT {_LEGALITY_COLUMNS} FROM tbl_legality WHERE is_active ORDER BY nsort, nlegal_id"
    )


@app.get("/api/public/legalities/{legal_id}/image")
async def public_legality_image(legal_id: int):
    row = fetch_one("SELECT image_data, image_mime FROM tbl_legality WHERE nlegal_id = %s", (legal_id,))
    if not row or not row.get("image_data"):
        raise HTTPException(status_code=404, detail="No scan on file for this document")
    return Response(
        content=bytes(row["image_data"]),
        media_type=row.get("image_mime") or "image/jpeg",
        headers={"Cache-Control": "public, max-age=300"},
    )


@app.get("/api/legalities")
async def list_legalities(request: Request):
    _require_admin(request)
    return fetch_all(f"SELECT {_LEGALITY_COLUMNS} FROM tbl_legality ORDER BY nsort, nlegal_id")


@app.post("/api/legalities")
async def create_legality(payload: LegalityWriteRequest, request: Request):
    _require_admin(request)
    blob, mime = _decode_image(payload.image_base64)
    row = fetch_one(
        """
        INSERT INTO tbl_legality
            (centity, centity_note, cbadge, ctitle, cdescription, creference,
             cvalidity, dexpiry, image_data, image_mime, nsort, is_active)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
        RETURNING nlegal_id
        """,
        (payload.centity, payload.centity_note, payload.cbadge, payload.ctitle,
         payload.cdescription, payload.creference, payload.cvalidity,
         payload.dexpiry or None, blob, mime, payload.nsort or 0,
         True if payload.is_active is None else payload.is_active),
    )
    return {"status": "created", "id": row["nlegal_id"]}


@app.put("/api/legalities/{legal_id}")
async def update_legality(legal_id: int, payload: LegalityWriteRequest, request: Request):
    _require_admin(request)
    existing = fetch_one("SELECT nlegal_id FROM tbl_legality WHERE nlegal_id = %s", (legal_id,))
    if not existing:
        raise HTTPException(status_code=404, detail="Document not found")

    fields = [
        "centity = %s", "centity_note = %s", "cbadge = %s", "ctitle = %s",
        "cdescription = %s", "creference = %s", "cvalidity = %s", "dexpiry = %s",
        "nsort = %s", "is_active = %s",
    ]
    values = [
        payload.centity, payload.centity_note, payload.cbadge, payload.ctitle,
        payload.cdescription, payload.creference, payload.cvalidity,
        payload.dexpiry or None, payload.nsort or 0,
        True if payload.is_active is None else payload.is_active,
    ]
    # Only replace the scan when a new one was actually supplied.
    blob, mime = _decode_image(payload.image_base64)
    if blob is not None:
        fields += ["image_data = %s", "image_mime = %s"]
        values += [blob, mime]
    values.append(legal_id)

    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute(f"UPDATE tbl_legality SET {', '.join(fields)} WHERE nlegal_id = %s", tuple(values))
        conn.commit()
    return {"status": "updated", "id": legal_id}


@app.delete("/api/legalities/{legal_id}")
async def delete_legality(legal_id: int, request: Request):
    _require_admin(request)
    with psycopg.connect(get_db_url(), row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM tbl_legality WHERE nlegal_id = %s", (legal_id,))
            removed = cur.rowcount
        conn.commit()
    if not removed:
        raise HTTPException(status_code=404, detail="Document not found")
    return {"status": "deleted", "id": legal_id}
