"""
This is the API

WHAT DOES OUR BACK END DO?
The map and its facilities come from ArcGIS Online, so we don't need to
serve those. What ArcGIS can't do for us is handle the two buttons in
each facility's popup:

"Conduct Inspection Report"  ==  save the report, email if it failed
"Create Work Order"      ==  save the work order, email the mailbox

ROUTES IN THIS FILE:
    GET  /api/v1/health                  Is the API and database working?

    POST /api/v1/inspections             Submit a new inspection report
    GET  /api/v1/inspections             List reports (optionally for one BMP)
    GET  /api/v1/inspections/{id}        Get one report

    POST /api/v1/work-orders             Create a new work order
    GET  /api/v1/work-orders             List work orders (optionally for one BMP)
    GET  /api/v1/work-orders/{id}        Get one work order

GET vs POST:
    GET  means "give me data"           (like reading a page)
    POST means "here is new data"       (like submitting a form)
"""

import os
import secrets


from typing import Optional

# FastAPI is the main framework.
# HTTPException lets us send back errors like "404 Not Found" properly.
from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, Request, Response, UploadFile

# CORS middleware
from fastapi.middleware.cors import CORSMiddleware

# Our own helper files.
from app.auth import hash_password, verify_password
from app.db import get_connection
from app.emailer import (
    build_failed_inspection_email,
    build_work_order_email,
    send_email,
)
from app.schemas import (
    InspectionCreate,
    InspectionOut,
    InspectionPdfOut,
    LoginResponse,
    UserCreate,
    UserLogin,
    UserOut,
    UserUpdate,
    WorkOrderCreate,
    WorkOrderOut,
)


# CREATE THE APP
# This is te API. Every route gets attached to it.
# ============================================================
app = FastAPI(
    title="UMBC Stormwater Map API",
    version="0.2.0",
)


#=====================================================================
# CORS Setup: allows local development and mobile devices (iPads/tablets)
# on the local network to communicate with the API.
frontend_origins = os.getenv(
    "FRONTEND_ORIGINS",
    "http://localhost:5173",
).split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # allow any trusted client (desktop, iPad, etc.)
    allow_methods=["*"],
    allow_headers=["*"],
)


def ensure_tables():
    """
    Ensure required tables exist in PostgreSQL and pre-seed UMBCAdmin.
    Safe to call repeatedly; creates tables and indexes if missing so no manual wipe is needed.
    """
    try:
        with get_connection() as conn:
            # Inspection PDFs table
            conn.execute("""
                CREATE TABLE IF NOT EXISTS inspection_pdfs (
                    report_id   INT PRIMARY KEY REFERENCES inspection_reports(report_id) ON DELETE CASCADE,
                    file_name   VARCHAR(255) NOT NULL,
                    pdf_data    BYTEA        NOT NULL,
                    uploaded_at TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS inspection_pdfs_report_idx
                    ON inspection_pdfs (report_id);
            """)

            # Users table
            conn.execute("""
                CREATE TABLE IF NOT EXISTS users (
                    user_id       SERIAL PRIMARY KEY,
                    username      VARCHAR(50)  UNIQUE NOT NULL,
                    password_hash VARCHAR(255) NOT NULL,
                    role          VARCHAR(20)  NOT NULL DEFAULT 'user'
                                  CHECK (role IN ('admin', 'employee', 'user')),
                    full_name     VARCHAR(100),
                    created_at    TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS users_username_idx
                    ON users (username);
            """)

            # User sessions table (ON DELETE CASCADE immediately revokes deleted users)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS user_sessions (
                    session_token VARCHAR(128) PRIMARY KEY,
                    user_id       INT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
                    created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    expires_at    TIMESTAMPTZ NOT NULL
                );
                CREATE INDEX IF NOT EXISTS user_sessions_user_idx
                    ON user_sessions (user_id);
            """)

            user_count_row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
            is_fresh_db = (user_count_row["cnt"] if user_count_row else 0) == 0

            # Always ensure pre-existing root admin "UMBCAdmin" exists (cannot be deleted)
            existing_admin = conn.execute(
                "SELECT user_id FROM users WHERE LOWER(username) = LOWER(%s)",
                ("UMBCAdmin",),
            ).fetchone()

            if not existing_admin:
                admin_hash = hash_password("Admin123!")
                conn.execute(
                    """
                    INSERT INTO users (username, password_hash, role, full_name)
                    VALUES (%s, %s, 'admin', 'UMBC System Administrator')
                    """,
                    ("UMBCAdmin", admin_hash),
                )

            # Only seed optional sample accounts on initial empty database setup.
            # Once initialized, deleting these accounts stays permanent.
            if is_fresh_db:
                retro_hash = hash_password("Employee123!")
                conn.execute(
                    """
                    INSERT INTO users (username, password_hash, role, full_name)
                    VALUES (%s, %s, 'employee', 'Retro Staff Inspector')
                    ON CONFLICT (username) DO NOTHING
                    """,
                    ("retro", retro_hash),
                )

                guest_hash = hash_password("User123!")
                conn.execute(
                    """
                    INSERT INTO users (username, password_hash, role, full_name)
                    VALUES (%s, %s, 'user', 'Standard Campus Visitor')
                    ON CONFLICT (username) DO NOTHING
                    """,
                    ("student_guest", guest_hash),
                )
    except Exception:
        pass


def extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    """Extract token from an 'Authorization: Bearer <token>' header."""
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        token = parts[1].strip()
        return token or None
    return None


def _resolve_user_from_token(token: Optional[str]):
    """
    Validate an opaque session token against PostgreSQL user_sessions JOIN users.
    Immediately rejects with 401 if token is missing/expired or user was deleted.
    """
    ensure_tables()
    if not token:
        raise HTTPException(
            status_code=401,
            detail="Authentication required. Please log in.",
        )

    with get_connection() as conn:
        user_row = conn.execute(
            """
            SELECT u.user_id, u.username, u.role, u.full_name, u.created_at, u.updated_at
            FROM user_sessions s
            JOIN users u ON s.user_id = u.user_id
            WHERE s.session_token = %s
              AND s.expires_at > CURRENT_TIMESTAMP
            """,
            (token,),
        ).fetchone()

    if not user_row:
        raise HTTPException(
            status_code=401,
            detail="Session expired or account no longer exists. Please log in again.",
        )

    return user_row


def get_current_session_user(authorization: Optional[str] = Header(None)):
    """Validate the caller's Bearer session token from the Authorization header."""
    return _resolve_user_from_token(extract_bearer_token(authorization))


def require_staff(current_user: dict = Depends(get_current_session_user)):
    """Restrict access to active Admin or Employee accounts."""
    if current_user["role"] not in ("admin", "employee"):
        raise HTTPException(
            status_code=403,
            detail="Access denied. Staff (Employee or Admin) privileges required.",
        )
    return current_user


def require_admin(current_user: dict = Depends(get_current_session_user)):
    """Restrict access to active Admin accounts."""
    if current_user["role"] != "admin":
        raise HTTPException(
            status_code=403,
            detail="Access denied. Administrator privileges required.",
        )
    return current_user


@app.get("/api/v1/health")
def health_check():
    #If "database" says "unreachable", the problem is the
    #database, not our code.
    
    
    try:
        with get_connection() as conn:
            # The simplest possible query. If this works, the database is up.
            conn.execute("SELECT 1")
        database_status = "ok"
    except Exception:
        database_status = "unreachable"

    # Whatever dictionary we return, FastAPI turns into JSON automatically.
    return {"api": "ok", "database": database_status}



# INSPECTION REPORTS


# "response_model=InspectionOut" tells FastAPI what shape we send back
# "status_code=201" means "Created", the standard answer when a POST
# successfully makes something new.
@app.post("/api/v1/inspections", response_model=InspectionOut, status_code=201)
def create_inspection(
    report: InspectionCreate,
    _staff: dict = Depends(require_staff),
):
    """
    Save a new inspection report. If the result is "Fail", also email
    the work order mailbox.

    The "report:
    FastAPI reads the JSON the front end sent, checks it against the
    rules in schemas.py, and hands us a ready to use object. If the data
    breaks a rule, FastAPI rejects it before this code runs.
    """
    # INSERT adds a new row. The %(name)s parts are placeholders that get
    # filled in with values from the dictionary we pass in.
    #
    # use placeholders, NEVER paste user input straight into SQL text.
    # Placeholders protect us from "SQL injection".
    #
    # "RETURNING *" asks the database to send back the full new row,
    # including the parts it filled in itself (report_id, date, etc.).
    insert_query = """
        INSERT INTO inspection_reports
            (bmp_id, inspector_name, status, condition_notes,
             repairs_needed, latitude, longitude)
        VALUES
            (%(bmp_id)s, %(inspector_name)s, %(status)s, %(condition_notes)s,
             %(repairs_needed)s, %(latitude)s, %(longitude)s)
        RETURNING *
    """

    with get_connection() as conn:
        # report.model_dump() turns the Pydantic object into a plain
        # dictionary, like {"bmp_id": "BMP-101", "status": "Fail", ...}
        saved = conn.execute(insert_query, report.model_dump()).fetchone()

        # Only failed inspections trigger an email.
        if saved["status"] == "Fail":
            subject, body = build_failed_inspection_email(saved)
            if send_email(subject, body):
                # Remember that the email went out.
                conn.execute(
                    "UPDATE inspection_reports SET email_sent = TRUE "
                    "WHERE report_id = %s",
                    (saved["report_id"],),
                )
                saved["email_sent"] = True

    # Leaving the "with" block automatically SAVES (commits) our changes.
    # If anything above had crashed, the changes would be thrown away
    # instead, so we never end up with half-saved data.
    return saved


@app.get("/api/v1/inspections", response_model=list[InspectionOut])
def list_inspections(
    bmp_id: Optional[str] = None,
    _staff: dict = Depends(require_staff),
):
    """
    List inspection reports, newest first. Includes has_pdf indicator.

    "bmp_id" is an optional "query parameter", meaning it goes after a
    question mark in the address:
        /api/v1/inspections               -> every report
        /api/v1/inspections?bmp_id=BMP-101 -> only reports for BMP-101

    This is what the info popup can use to show a facility's past
    inspections (SDD use case UC-3) and what the compiled reports page
    can use (UC-6).
    """
    ensure_tables()
    with get_connection() as conn:
        if bmp_id is None:
            rows = conn.execute(
                """
                SELECT r.*, (p.report_id IS NOT NULL) AS has_pdf
                FROM inspection_reports r
                LEFT JOIN inspection_pdfs p ON r.report_id = p.report_id
                ORDER BY r.inspection_date DESC
                """
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT r.*, (p.report_id IS NOT NULL) AS has_pdf
                FROM inspection_reports r
                LEFT JOIN inspection_pdfs p ON r.report_id = p.report_id
                WHERE r.bmp_id = %s
                ORDER BY r.inspection_date DESC
                """,
                (bmp_id,),  # the comma makes this a one-item tuple
            ).fetchall()
    return rows


# The {report_id} part is a placeholder in the address. Visiting
# /api/v1/inspections/5 runs this function with report_id = 5.
# Writing "report_id: int" makes FastAPI reject things like /inspections/abc.
@app.get("/api/v1/inspections/{report_id}", response_model=InspectionOut)
def get_inspection(
    report_id: int,
    _staff: dict = Depends(require_staff),
):
    """Get one inspection report by its ID, including has_pdf."""
    ensure_tables()
    with get_connection() as conn:
        # fetchone() gets a single row, or None if nothing matched.
        row = conn.execute(
            """
            SELECT r.*, (p.report_id IS NOT NULL) AS has_pdf
            FROM inspection_reports r
            LEFT JOIN inspection_pdfs p ON r.report_id = p.report_id
            WHERE r.report_id = %s
            """,
            (report_id,),
        ).fetchone()

    # If no report has that ID, send a proper "404 Not Found" error.
    if row is None:
        raise HTTPException(status_code=404, detail="Inspection report not found")
    return row


@app.post("/api/v1/inspections/{report_id}/pdf", response_model=InspectionPdfOut, status_code=201)
async def upload_inspection_pdf(
    report_id: int,
    request: Request,
    filename: Optional[str] = None,
    file: Optional[UploadFile] = File(None),
    _staff: dict = Depends(require_staff),
):
    """
    Upload and attach a generated PDF report to an inspection record.
    Supports either:
    1. Direct binary body: POST /api/v1/inspections/{report_id}/pdf?filename=Inspection-123.pdf with Content-Type: application/pdf
    2. Multipart form data: POST /api/v1/inspections/{report_id}/pdf with form-field 'file'
    """
    ensure_tables()

    # 1. Verify inspection report exists
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT report_id, bmp_id FROM inspection_reports WHERE report_id = %s",
            (report_id,),
        ).fetchone()

    if existing is None:
        raise HTTPException(status_code=404, detail="Inspection report not found")

    resolved_filename = filename or f"Inspection_{existing['bmp_id']}_{report_id}.pdf"
    pdf_bytes = b""

    if file is not None:
        pdf_bytes = await file.read()
        if file.filename:
            resolved_filename = file.filename
    else:
        pdf_bytes = await request.body()

    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="Empty PDF file content provided")

    # 2. Insert or update PDF binary in database (upsert)
    upsert_query = """
        INSERT INTO inspection_pdfs (report_id, file_name, pdf_data, uploaded_at)
        VALUES (%s, %s, %s, CURRENT_TIMESTAMP)
        ON CONFLICT (report_id) DO UPDATE
            SET file_name = EXCLUDED.file_name,
                pdf_data = EXCLUDED.pdf_data,
                uploaded_at = CURRENT_TIMESTAMP
        RETURNING report_id, file_name, uploaded_at;
    """

    with get_connection() as conn:
        conn.execute(
            upsert_query,
            (report_id, resolved_filename, pdf_bytes),
        )

    return {
        "status": "uploaded",
        "report_id": report_id,
        "file_name": resolved_filename,
        "size_bytes": len(pdf_bytes),
    }


@app.get("/api/v1/inspections/{report_id}/pdf")
def get_inspection_pdf(
    report_id: int,
    download: bool = False,
    token: Optional[str] = Query(None),
    authorization: Optional[str] = Header(None),
):
    """
    Download or stream the inspection report PDF.
    Accepts Authorization Bearer header or ?token=... query param for direct browser downloads.
    - If download=False (default): Content-Disposition is inline and Content-Type is application/pdf.
    - If download=True: Content-Disposition is attachment and Content-Type is application/octet-stream
      so iPadOS/iOS Safari downloads the file instead of opening an inline preview tab.
    """
    session_token = extract_bearer_token(authorization) or token
    current_user = _resolve_user_from_token(session_token)
    if current_user["role"] not in ("admin", "employee"):
        raise HTTPException(
            status_code=403,
            detail="Access denied. Staff (Employee or Admin) privileges required.",
        )

    ensure_tables()
    with get_connection() as conn:
        row = conn.execute(
            "SELECT file_name, pdf_data FROM inspection_pdfs WHERE report_id = %s",
            (report_id,),
        ).fetchone()

    if row is None:
        raise HTTPException(status_code=404, detail="PDF for this inspection report not found")

    filename = row["file_name"] or f"Inspection_{report_id}.pdf"
    if download:
        return Response(
            content=bytes(row["pdf_data"]),
            media_type="application/octet-stream",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store",
            },
        )

    return Response(
        content=bytes(row["pdf_data"]),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            "Cache-Control": "public, max-age=3600",
        },
    )



# WORK ORDERS


@app.post("/api/v1/work-orders", response_model=WorkOrderOut, status_code=201)
def create_work_order(
    order: WorkOrderCreate,
    _staff: dict = Depends(require_staff),
):
    """Save a new work order and email the work order mailbox about it."""
    insert_query = """
        INSERT INTO work_orders (bmp_id, requested_by, description, priority)
        VALUES (%(bmp_id)s, %(requested_by)s, %(description)s, %(priority)s)
        RETURNING *
    """

    with get_connection() as conn:
        saved = conn.execute(insert_query, order.model_dump()).fetchone()

        # Every new work order gets emailed
        subject, body = build_work_order_email(saved)
        if send_email(subject, body):
            conn.execute(
                "UPDATE work_orders SET email_sent = TRUE "
                "WHERE work_order_id = %s",
                (saved["work_order_id"],),
            )
            saved["email_sent"] = True

    return saved


@app.get("/api/v1/work-orders", response_model=list[WorkOrderOut])
def list_work_orders(
    bmp_id: Optional[str] = None,
    _staff: dict = Depends(require_staff),
):
    """List work orders, newest first. Add ?bmp_id=... to filter."""
    with get_connection() as conn:
        if bmp_id is None:
            rows = conn.execute(
                "SELECT * FROM work_orders ORDER BY created_at DESC"
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM work_orders WHERE bmp_id = %s "
                "ORDER BY created_at DESC",
                (bmp_id,),
            ).fetchall()
    return rows


@app.get("/api/v1/work-orders/{work_order_id}", response_model=WorkOrderOut)
def get_work_order(
    work_order_id: int,
    _staff: dict = Depends(require_staff),
):
    """Get one work order by its ID."""
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM work_orders WHERE work_order_id = %s",
            (work_order_id,),
        ).fetchone()

    if row is None:
        raise HTTPException(status_code=404, detail="Work order not found")
    return row


# ============================================================
# AUTHENTICATION & USER MANAGEMENT (RBAC)
# Roles:
#   - admin: create/update users, work orders, stormwater reports, map
#   - employee: work orders, stormwater reports, map
#   - user: map view only
# ============================================================

@app.post("/api/v1/auth/login", response_model=LoginResponse)
def login_user(creds: UserLogin):
    """
    Authenticate user credentials against PostgreSQL and issue a server-side session token.
    Returns the user object (including role) and opaque bearer token.
    Rejects invalid credentials with 401 Unauthorized.
    """
    ensure_tables()
    with get_connection() as conn:
        user_row = conn.execute(
            "SELECT * FROM users WHERE LOWER(username) = LOWER(%s)",
            (creds.username.strip(),),
        ).fetchone()

        if not user_row or not verify_password(creds.password, user_row["password_hash"]):
            raise HTTPException(
                status_code=401,
                detail="Invalid username or password.",
            )

        # Clean up expired sessions and create a new persistent session token
        conn.execute("DELETE FROM user_sessions WHERE expires_at <= CURRENT_TIMESTAMP")
        session_token = secrets.token_urlsafe(32)
        ttl_hours = 24 * 14 if creds.remember_me else 8
        conn.execute(
            """
            INSERT INTO user_sessions (session_token, user_id, expires_at)
            VALUES (%s, %s, CURRENT_TIMESTAMP + make_interval(hours => %s))
            """,
            (session_token, user_row["user_id"], ttl_hours),
        )

    return {
        "status": "ok",
        "user": user_row,
        "token": session_token,
    }


@app.get("/api/v1/auth/me", response_model=LoginResponse)
def verify_current_session(
    authorization: Optional[str] = Header(None),
    current_user: dict = Depends(get_current_session_user),
):
    """Verify active session and return the user's live DB record & role."""
    token = extract_bearer_token(authorization) or ""
    return {
        "status": "ok",
        "user": current_user,
        "token": token,
    }


@app.post("/api/v1/auth/logout")
def logout_user(authorization: Optional[str] = Header(None)):
    """Invalidate the caller's active session token in PostgreSQL."""
    ensure_tables()
    token = extract_bearer_token(authorization)
    if token:
        with get_connection() as conn:
            conn.execute("DELETE FROM user_sessions WHERE session_token = %s", (token,))
    return {"status": "logged_out"}


@app.get("/api/v1/users", response_model=list[UserOut])
def list_users(_admin: dict = Depends(require_admin)):
    """List all user accounts in the system, ordered by user_id (Admin only)."""
    ensure_tables()
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY user_id ASC").fetchall()
    return rows


@app.post("/api/v1/users", response_model=UserOut, status_code=201)
def create_user(
    user_in: UserCreate,
    _admin: dict = Depends(require_admin),
):
    """
    Create a new user account with role assignment (admin, employee, user).
    Rejects duplicate usernames. Admin only.
    """
    ensure_tables()
    clean_username = user_in.username.strip()

    with get_connection() as conn:
        existing = conn.execute(
            "SELECT user_id FROM users WHERE LOWER(username) = LOWER(%s)",
            (clean_username,),
        ).fetchone()

        if existing:
            raise HTTPException(
                status_code=400,
                detail=f"An account with username '{clean_username}' already exists.",
            )

        pw_hash = hash_password(user_in.password)
        saved = conn.execute(
            """
            INSERT INTO users (username, password_hash, role, full_name)
            VALUES (%s, %s, %s, %s)
            RETURNING *
            """,
            (clean_username, pw_hash, user_in.role, user_in.full_name),
        ).fetchone()

    return saved


@app.put("/api/v1/users/{user_id}", response_model=UserOut)
def update_user(
    user_id: int,
    updates: UserUpdate,
    current_admin: dict = Depends(require_admin),
):
    """
    Update an existing user's role, display name, or password (Admin only).
    Safeguards: The primary UMBCAdmin account cannot be demoted from admin.
    """
    ensure_tables()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM users WHERE user_id = %s",
            (user_id,),
        ).fetchone()

        if not existing:
            raise HTTPException(status_code=404, detail="User account not found.")

        # Safeguard UMBCAdmin from demotion
        if existing["username"].lower() == "umbcadmin" and updates.role and updates.role != "admin":
            raise HTTPException(
                status_code=400,
                detail="The primary UMBCAdmin account cannot be demoted from admin.",
            )

        new_role = updates.role if updates.role is not None else existing["role"]
        new_name = updates.full_name if updates.full_name is not None else existing["full_name"]
        new_hash = hash_password(updates.password) if updates.password else existing["password_hash"]

        updated = conn.execute(
            """
            UPDATE users
            SET role = %s,
                full_name = %s,
                password_hash = %s,
                updated_at = CURRENT_TIMESTAMP
            WHERE user_id = %s
            RETURNING *
            """,
            (new_role, new_name, new_hash, user_id),
        ).fetchone()

        # If another user's password was reset, revoke their existing sessions
        if updates.password and user_id != current_admin["user_id"]:
            conn.execute("DELETE FROM user_sessions WHERE user_id = %s", (user_id,))

    return updated


@app.delete("/api/v1/users/{user_id}")
def delete_user(
    user_id: int,
    _admin: dict = Depends(require_admin),
):
    """
    Delete a user account (Admin only).
    Deleting a user automatically cascades and revokes all of their active sessions.
    Safeguards: The primary UMBCAdmin account cannot be deleted.
    """
    ensure_tables()
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT * FROM users WHERE user_id = %s",
            (user_id,),
        ).fetchone()

        if not existing:
            raise HTTPException(status_code=404, detail="User account not found.")

        if existing["username"].lower() == "umbcadmin":
            raise HTTPException(
                status_code=400,
                detail="The primary UMBCAdmin account cannot be deleted.",
            )

        conn.execute("DELETE FROM users WHERE user_id = %s", (user_id,))

    return {"status": "deleted", "user_id": user_id}

