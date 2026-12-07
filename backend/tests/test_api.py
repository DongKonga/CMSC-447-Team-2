"""
test_api.py - Automatic tests for the API

WHAT IS AN AUTOMATED TEST?
Instead of clicking around the /docs page every time we change
something, we write small functions that call the API and check the
answer is right. One command runs them all. If a change breaks
something, a test fails and tells us exactly what.

These tests can also go straight into our Testing Document (SCRUM-57).

HOW TO RUN THEM:
With the back end running (docker compose up), open a SECOND PowerShell
window in the backend folder and run:

    docker compose exec api pytest -v

"exec api" means "run this command inside the api container".
"-v" means "verbose", so it lists every test by name.

HOW A TEST WORKS:
pytest runs every function whose name starts with "test_".
Inside, "assert" means "this must be true". If it's false, the test fails.

NOTE: These tests save real rows into the database. That's fine for
local testing. Use "docker compose down -v" to wipe it clean afterward.
"""

# TestClient lets us call our API from Python as if we were a browser,
# without needing to start a real web server.
from fastapi.testclient import TestClient

from app.main import app

# One client for all the tests to share.
client = TestClient(app)


# A sample valid inspection we can reuse. Each test copies it with
# dict(...) so changing the copy doesn't change the original.
VALID_INSPECTION = {
    "bmp_id": "TEST-BMP-1",
    "inspector_name": "Test Inspector",
    "status": "Pass",
    "condition_notes": "Looks good.",
}


def get_auth_headers(username: str = "UMBCAdmin", password: str = "Admin123!") -> dict:
    """Authenticate and return Authorization Bearer header for API calls."""
    res = client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200
    token = res.json()["token"]
    return {"Authorization": f"Bearer {token}"}


# ---------- Health ----------

def test_health_check_reports_ok():
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"api": "ok", "database": "ok"}


# ---------- Inspections ----------

def test_passing_inspection_is_saved_without_email():
    headers = get_auth_headers()
    response = client.post("/api/v1/inspections", json=VALID_INSPECTION, headers=headers)

    # 201 means "Created".
    assert response.status_code == 201
    body = response.json()
    assert body["bmp_id"] == "TEST-BMP-1"
    assert body["status"] == "Pass"
    # Passing inspections should NOT send an email.
    assert body["email_sent"] is False
    # The database should have given it an ID.
    assert body["report_id"] > 0


def test_failed_inspection_sends_email():
    headers = get_auth_headers()
    failed = dict(VALID_INSPECTION)
    failed["status"] = "Fail"

    response = client.post("/api/v1/inspections", json=failed, headers=headers)

    assert response.status_code == 201
    # Failed inspections SHOULD send an email.
    assert response.json()["email_sent"] is True


def test_inspection_with_bad_status_is_rejected():
    headers = get_auth_headers()
    bad = dict(VALID_INSPECTION)
    bad["status"] = "Kinda Okay"  # not one of Pass / Needs Repair / Fail

    response = client.post("/api/v1/inspections", json=bad, headers=headers)

    # 422 means "the data you sent breaks the rules".
    assert response.status_code == 422


def test_inspection_missing_bmp_id_is_rejected():
    headers = get_auth_headers()
    bad = dict(VALID_INSPECTION)
    del bad["bmp_id"]  # remove a required field

    response = client.post("/api/v1/inspections", json=bad, headers=headers)
    assert response.status_code == 422


def test_inspection_with_impossible_latitude_is_rejected():
    headers = get_auth_headers()
    bad = dict(VALID_INSPECTION)
    bad["latitude"] = 500  # latitude can only be -90 to 90

    response = client.post("/api/v1/inspections", json=bad, headers=headers)
    assert response.status_code == 422


def test_can_get_inspection_by_id():
    headers = get_auth_headers()
    created = client.post("/api/v1/inspections", json=VALID_INSPECTION, headers=headers).json()

    response = client.get(f"/api/v1/inspections/{created['report_id']}", headers=headers)

    assert response.status_code == 200
    assert response.json()["report_id"] == created["report_id"]


def test_missing_inspection_returns_404():
    headers = get_auth_headers()
    response = client.get("/api/v1/inspections/999999", headers=headers)
    assert response.status_code == 404


def test_filter_inspections_by_bmp_id():
    headers = get_auth_headers()
    unique = dict(VALID_INSPECTION)
    unique["bmp_id"] = "FILTER-TEST-BMP"
    client.post("/api/v1/inspections", json=unique, headers=headers)

    response = client.get("/api/v1/inspections", params={"bmp_id": "FILTER-TEST-BMP"}, headers=headers)

    assert response.status_code == 200
    results = response.json()
    assert len(results) >= 1
    # Every result should be for the BMP we asked about. We check them
    # one at a time with an index-based while loop.
    index = 0
    while index < len(results):
        assert results[index]["bmp_id"] == "FILTER-TEST-BMP"
        index = index + 1


# ---------- Work orders ----------

def test_work_order_is_saved_and_emailed():
    headers = get_auth_headers()
    order = {
        "bmp_id": "TEST-BMP-1",
        "requested_by": "Test Requester",
        "description": "Clear debris from inlet grate.",
        "priority": "High",
    }
    response = client.post("/api/v1/work-orders", json=order, headers=headers)

    assert response.status_code == 201
    body = response.json()
    assert body["priority"] == "High"
    assert body["email_sent"] is True


def test_work_order_priority_defaults_to_normal():
    headers = get_auth_headers()
    order = {
        "bmp_id": "TEST-BMP-1",
        "requested_by": "Test Requester",
        "description": "Check the outlet.",
    }
    response = client.post("/api/v1/work-orders", json=order, headers=headers)

    assert response.status_code == 201
    assert response.json()["priority"] == "Normal"


def test_missing_work_order_returns_404():
    headers = get_auth_headers()
    response = client.get("/api/v1/work-orders/999999", headers=headers)
    assert response.status_code == 404


# ---------- Inspection PDFs (Cross-Device Storage) ----------

def test_upload_and_download_inspection_pdf():
    headers = get_auth_headers()
    # 1. Create an inspection report
    created = client.post("/api/v1/inspections", json=VALID_INSPECTION, headers=headers).json()
    report_id = created["report_id"]

    # 2. Upload dummy PDF binary
    fake_pdf = b"%PDF-1.4 test binary data for inspection"
    upload_res = client.post(
        f"/api/v1/inspections/{report_id}/pdf?filename=Test_Report_{report_id}.pdf",
        content=fake_pdf,
        headers={"Content-Type": "application/pdf", **headers},
    )
    assert upload_res.status_code == 201
    upload_data = upload_res.json()
    assert upload_data["status"] == "uploaded"
    assert upload_data["report_id"] == report_id
    assert upload_data["size_bytes"] == len(fake_pdf)

    # 3. Verify get_inspection reflects has_pdf = True
    insp_res = client.get(f"/api/v1/inspections/{report_id}", headers=headers)
    assert insp_res.status_code == 200
    assert insp_res.json()["has_pdf"] is True

    # 4. Download PDF (inline)
    dl_res = client.get(f"/api/v1/inspections/{report_id}/pdf", headers=headers)
    assert dl_res.status_code == 200
    assert dl_res.content == fake_pdf
    assert dl_res.headers["content-type"] == "application/pdf"
    assert "inline" in dl_res.headers["content-disposition"]

    # 5. Download PDF (attachment via header and via ?token= query param)
    dl_att = client.get(f"/api/v1/inspections/{report_id}/pdf?download=true", headers=headers)
    assert dl_att.status_code == 200
    assert dl_att.content == fake_pdf
    assert dl_att.headers["content-type"] == "application/octet-stream"
    assert "attachment" in dl_att.headers["content-disposition"]

    raw_token = headers["Authorization"].split(" ", 1)[1]
    dl_query = client.get(f"/api/v1/inspections/{report_id}/pdf?download=true&token={raw_token}")
    assert dl_query.status_code == 200
    assert dl_query.content == fake_pdf
    assert dl_query.headers["content-type"] == "application/octet-stream"
    assert "attachment" in dl_query.headers["content-disposition"]


def test_upload_pdf_nonexistent_inspection_returns_404():
    headers = get_auth_headers()
    res = client.post(
        "/api/v1/inspections/999999/pdf",
        content=b"%PDF-1.4 dummy",
        headers={"Content-Type": "application/pdf", **headers},
    )
    assert res.status_code == 404


def test_get_missing_pdf_returns_404():
    headers = get_auth_headers()
    res = client.get("/api/v1/inspections/999999/pdf", headers=headers)
    assert res.status_code == 404


# ---------- Authentication & User Management Tests ----------

def test_umbcadmin_login_success():
    res = client.post("/api/v1/auth/login", json={"username": "UMBCAdmin", "password": "Admin123!"})
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["user"]["username"] == "UMBCAdmin"
    assert data["user"]["role"] == "admin"
    assert data["token"]


def test_login_with_invalid_credentials_returns_401():
    res = client.post("/api/v1/auth/login", json={"username": "UMBCAdmin", "password": "WrongPassword"})
    assert res.status_code == 401
    assert "Invalid username or password" in res.json()["detail"]


def test_login_nonexistent_user_returns_401():
    res = client.post("/api/v1/auth/login", json={"username": "nonexistent_user", "password": "AnyPassword"})
    assert res.status_code == 401


def test_user_lifecycle_create_update_delete():
    admin_headers = get_auth_headers()

    # Ensure clean slate if leftover exists
    users_list = client.get("/api/v1/users", headers=admin_headers).json()
    leftover = next((u for u in users_list if u["username"] == "test_employee_447"), None)
    if leftover:
        client.delete(f"/api/v1/users/{leftover['user_id']}", headers=admin_headers)

    # 1. Create a new employee account
    test_user = {
        "username": "test_employee_447",
        "password": "EmpPassword123",
        "role": "employee",
        "full_name": "Test Field Employee",
    }
    create_res = client.post("/api/v1/users", json=test_user, headers=admin_headers)
    assert create_res.status_code == 201
    user_data = create_res.json()
    user_id = user_data["user_id"]
    assert user_data["username"] == "test_employee_447"
    assert user_data["role"] == "employee"

    # 2. Login as the newly created employee
    login_res = client.post(
        "/api/v1/auth/login",
        json={"username": "test_employee_447", "password": "EmpPassword123"},
    )
    assert login_res.status_code == 200
    assert login_res.json()["user"]["role"] == "employee"

    # 3. Duplicate username should be rejected
    dup_res = client.post("/api/v1/users", json=test_user, headers=admin_headers)
    assert dup_res.status_code == 400

    # 4. Update the user (demote to normal user, change name)
    upd_res = client.put(
        f"/api/v1/users/{user_id}",
        json={"role": "user", "full_name": "Updated Normal User"},
        headers=admin_headers,
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["role"] == "user"
    assert upd_res.json()["full_name"] == "Updated Normal User"

    # 5. Delete the test user
    del_res = client.delete(f"/api/v1/users/{user_id}", headers=admin_headers)
    assert del_res.status_code == 200
    assert del_res.json()["status"] == "deleted"


def test_umbcadmin_safeguards_prevent_deletion_and_demotion():
    admin_headers = get_auth_headers()
    users_res = client.get("/api/v1/users", headers=admin_headers)
    assert users_res.status_code == 200
    admin_user = next((u for u in users_res.json() if u["username"].lower() == "umbcadmin"), None)
    assert admin_user is not None

    admin_id = admin_user["user_id"]

    # Attempting to delete UMBCAdmin must fail
    del_res = client.delete(f"/api/v1/users/{admin_id}", headers=admin_headers)
    assert del_res.status_code == 400
    assert "cannot be deleted" in del_res.json()["detail"]

    # Attempting to demote UMBCAdmin must fail
    demote_res = client.put(f"/api/v1/users/{admin_id}", json={"role": "employee"}, headers=admin_headers)
    assert demote_res.status_code == 400
    assert "cannot be demoted" in demote_res.json()["detail"]


def test_deleted_admin_session_cannot_resurrect_or_access_endpoints():
    admin_headers = get_auth_headers()

    # Cleanup any previous run
    users_list = client.get("/api/v1/users", headers=admin_headers).json()
    existing = next((u for u in users_list if u["username"] == "temp_admin_revoked"), None)
    if existing:
        client.delete(f"/api/v1/users/{existing['user_id']}", headers=admin_headers)

    # 1. Create a second admin account
    create_res = client.post(
        "/api/v1/users",
        json={
            "username": "temp_admin_revoked",
            "password": "TempPassword123!",
            "role": "admin",
            "full_name": "Temporary Admin",
        },
        headers=admin_headers,
    )
    assert create_res.status_code == 201
    temp_id = create_res.json()["user_id"]

    # 2. Second admin logs in and obtains an active session token
    temp_headers = get_auth_headers("temp_admin_revoked", "TempPassword123!")
    me_res = client.get("/api/v1/auth/me", headers=temp_headers)
    assert me_res.status_code == 200

    # 3. Root admin deletes the second admin while they are still logged in
    del_res = client.delete(f"/api/v1/users/{temp_id}", headers=admin_headers)
    assert del_res.status_code == 200

    # 4. Deleted admin's session must immediately be rejected everywhere
    assert client.get("/api/v1/auth/me", headers=temp_headers).status_code == 401
    assert client.get("/api/v1/users", headers=temp_headers).status_code == 401
    assert (
        client.post(
            "/api/v1/users",
            json={
                "username": "temp_admin_revoked",
                "password": "TempPassword123!",
                "role": "admin",
            },
            headers=temp_headers,
        ).status_code
        == 401
    )
    assert client.post("/api/v1/inspections", json=VALID_INSPECTION, headers=temp_headers).status_code == 401


def test_role_enforcement_and_live_demotion():
    admin_headers = get_auth_headers()

    users_list = client.get("/api/v1/users", headers=admin_headers).json()
    existing = next((u for u in users_list if u["username"] == "temp_role_test"), None)
    if existing:
        client.delete(f"/api/v1/users/{existing['user_id']}", headers=admin_headers)

    # Create employee account
    create_res = client.post(
        "/api/v1/users",
        json={
            "username": "temp_role_test",
            "password": "RolePassword123!",
            "role": "employee",
            "full_name": "Role Test User",
        },
        headers=admin_headers,
    )
    assert create_res.status_code == 201
    uid = create_res.json()["user_id"]

    user_headers = get_auth_headers("temp_role_test", "RolePassword123!")

    # Employee cannot access admin users endpoints, but CAN create inspections
    assert client.get("/api/v1/users", headers=user_headers).status_code == 403
    assert client.post("/api/v1/inspections", json=VALID_INSPECTION, headers=user_headers).status_code == 201

    # Demote employee to normal user while logged in
    upd_res = client.put(f"/api/v1/users/{uid}", json={"role": "user"}, headers=admin_headers)
    assert upd_res.status_code == 200

    # Same active token now immediately reflects role="user" and loses inspection access
    me_res = client.get("/api/v1/auth/me", headers=user_headers)
    assert me_res.status_code == 200
    assert me_res.json()["user"]["role"] == "user"
    assert client.post("/api/v1/inspections", json=VALID_INSPECTION, headers=user_headers).status_code == 403
    assert client.get("/api/v1/inspections", headers=user_headers).status_code == 403

    # Cleanup
    client.delete(f"/api/v1/users/{uid}", headers=admin_headers)


def test_deleting_preseeded_sample_account_is_not_recreated():
    admin_headers = get_auth_headers()
    users = client.get("/api/v1/users", headers=admin_headers).json()
    retro_user = next((u for u in users if u["username"].lower() == "retro"), None)

    created_temp = False
    if retro_user is None:
        res = client.post(
            "/api/v1/users",
            json={
                "username": "retro",
                "password": "Employee123!",
                "role": "employee",
                "full_name": "Retro Staff Inspector",
            },
            headers=admin_headers,
        )
        assert res.status_code == 201
        retro_user = res.json()
        created_temp = True

    # Delete retro and verify list_users (which triggers ensure_tables) does NOT recreate it
    del_res = client.delete(f"/api/v1/users/{retro_user['user_id']}", headers=admin_headers)
    assert del_res.status_code == 200

    users_after = client.get("/api/v1/users", headers=admin_headers).json()
    assert not any(u["username"].lower() == "retro" for u in users_after)

    # Restore sample account only if it existed prior to test
    if not created_temp:
        client.post(
            "/api/v1/users",
            json={
                "username": "retro",
                "password": "Employee123!",
                "role": "employee",
                "full_name": "Retro Staff Inspector",
            },
            headers=admin_headers,
        )
