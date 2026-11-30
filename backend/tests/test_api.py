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


# ---------- Health ----------

def test_health_check_reports_ok():
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"api": "ok", "database": "ok"}


# ---------- Inspections ----------

def test_passing_inspection_is_saved_without_email():
    response = client.post("/api/v1/inspections", json=VALID_INSPECTION)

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
    failed = dict(VALID_INSPECTION)
    failed["status"] = "Fail"

    response = client.post("/api/v1/inspections", json=failed)

    assert response.status_code == 201
    # Failed inspections SHOULD send an email.
    assert response.json()["email_sent"] is True


def test_inspection_with_bad_status_is_rejected():
    bad = dict(VALID_INSPECTION)
    bad["status"] = "Kinda Okay"  # not one of Pass / Needs Repair / Fail

    response = client.post("/api/v1/inspections", json=bad)

    # 422 means "the data you sent breaks the rules".
    assert response.status_code == 422


def test_inspection_missing_bmp_id_is_rejected():
    bad = dict(VALID_INSPECTION)
    del bad["bmp_id"]  # remove a required field

    response = client.post("/api/v1/inspections", json=bad)
    assert response.status_code == 422


def test_inspection_with_impossible_latitude_is_rejected():
    bad = dict(VALID_INSPECTION)
    bad["latitude"] = 500  # latitude can only be -90 to 90

    response = client.post("/api/v1/inspections", json=bad)
    assert response.status_code == 422


def test_can_get_inspection_by_id():
    created = client.post("/api/v1/inspections", json=VALID_INSPECTION).json()

    response = client.get(f"/api/v1/inspections/{created['report_id']}")

    assert response.status_code == 200
    assert response.json()["report_id"] == created["report_id"]


def test_missing_inspection_returns_404():
    response = client.get("/api/v1/inspections/999999")
    assert response.status_code == 404


def test_filter_inspections_by_bmp_id():
    unique = dict(VALID_INSPECTION)
    unique["bmp_id"] = "FILTER-TEST-BMP"
    client.post("/api/v1/inspections", json=unique)

    response = client.get("/api/v1/inspections", params={"bmp_id": "FILTER-TEST-BMP"})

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
    order = {
        "bmp_id": "TEST-BMP-1",
        "requested_by": "Test Requester",
        "description": "Clear debris from inlet grate.",
        "priority": "High",
    }
    response = client.post("/api/v1/work-orders", json=order)

    assert response.status_code == 201
    body = response.json()
    assert body["priority"] == "High"
    assert body["email_sent"] is True


def test_work_order_priority_defaults_to_normal():
    order = {
        "bmp_id": "TEST-BMP-1",
        "requested_by": "Test Requester",
        "description": "Check the outlet.",
    }
    response = client.post("/api/v1/work-orders", json=order)

    assert response.status_code == 201
    assert response.json()["priority"] == "Normal"


def test_missing_work_order_returns_404():
    response = client.get("/api/v1/work-orders/999999")
    assert response.status_code == 404


# ---------- Inspection PDFs (Cross-Device Storage) ----------

def test_upload_and_download_inspection_pdf():
    # 1. Create an inspection report
    created = client.post("/api/v1/inspections", json=VALID_INSPECTION).json()
    report_id = created["report_id"]

    # 2. Upload dummy PDF binary
    fake_pdf = b"%PDF-1.4 test binary data for inspection"
    upload_res = client.post(
        f"/api/v1/inspections/{report_id}/pdf?filename=Test_Report_{report_id}.pdf",
        content=fake_pdf,
        headers={"Content-Type": "application/pdf"},
    )
    assert upload_res.status_code == 201
    upload_data = upload_res.json()
    assert upload_data["status"] == "uploaded"
    assert upload_data["report_id"] == report_id
    assert upload_data["size_bytes"] == len(fake_pdf)

    # 3. Verify get_inspection reflects has_pdf = True
    insp_res = client.get(f"/api/v1/inspections/{report_id}")
    assert insp_res.status_code == 200
    assert insp_res.json()["has_pdf"] is True

    # 4. Download PDF (inline)
    dl_res = client.get(f"/api/v1/inspections/{report_id}/pdf")
    assert dl_res.status_code == 200
    assert dl_res.content == fake_pdf
    assert dl_res.headers["content-type"] == "application/pdf"
    assert "inline" in dl_res.headers["content-disposition"]

    # 5. Download PDF (attachment)
    dl_att = client.get(f"/api/v1/inspections/{report_id}/pdf?download=true")
    assert dl_att.status_code == 200
    assert dl_att.content == fake_pdf
    assert "attachment" in dl_att.headers["content-disposition"]


def test_upload_pdf_nonexistent_inspection_returns_404():
    res = client.post(
        "/api/v1/inspections/999999/pdf",
        content=b"%PDF-1.4 dummy",
        headers={"Content-Type": "application/pdf"},
    )
    assert res.status_code == 404


def test_get_missing_pdf_returns_404():
    res = client.get("/api/v1/inspections/999999/pdf")
    assert res.status_code == 404


# ---------- Authentication & User Management Tests ----------

def test_umbcadmin_login_success():
    res = client.post("/api/v1/auth/login", json={"username": "UMBCAdmin", "password": "Admin123!"})
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "ok"
    assert data["user"]["username"] == "UMBCAdmin"
    assert data["user"]["role"] == "admin"


def test_login_with_invalid_credentials_returns_401():
    res = client.post("/api/v1/auth/login", json={"username": "UMBCAdmin", "password": "WrongPassword"})
    assert res.status_code == 401
    assert "Invalid username or password" in res.json()["detail"]


def test_login_nonexistent_user_returns_401():
    res = client.post("/api/v1/auth/login", json={"username": "nonexistent_user", "password": "AnyPassword"})
    assert res.status_code == 401


def test_user_lifecycle_create_update_delete():
    # 1. Create a new employee account
    test_user = {
        "username": "test_employee_447",
        "password": "EmpPassword123",
        "role": "employee",
        "full_name": "Test Field Employee",
    }
    create_res = client.post("/api/v1/users", json=test_user)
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
    dup_res = client.post("/api/v1/users", json=test_user)
    assert dup_res.status_code == 400

    # 4. Update the user (promote to admin, change name)
    upd_res = client.put(
        f"/api/v1/users/{user_id}",
        json={"role": "user", "full_name": "Updated Normal User"},
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["role"] == "user"
    assert upd_res.json()["full_name"] == "Updated Normal User"

    # 5. Delete the test user
    del_res = client.delete(f"/api/v1/users/{user_id}")
    assert del_res.status_code == 200
    assert del_res.json()["status"] == "deleted"


def test_umbcadmin_safeguards_prevent_deletion_and_demotion():
    # Fetch UMBCAdmin
    users_res = client.get("/api/v1/users")
    assert users_res.status_code == 200
    admin_user = next((u for u in users_res.json() if u["username"].lower() == "umbcadmin"), None)
    assert admin_user is not None

    admin_id = admin_user["user_id"]

    # Attempting to delete UMBCAdmin must fail
    del_res = client.delete(f"/api/v1/users/{admin_id}")
    assert del_res.status_code == 400
    assert "cannot be deleted" in del_res.json()["detail"]

    # Attempting to demote UMBCAdmin must fail
    demote_res = client.put(f"/api/v1/users/{admin_id}", json={"role": "employee"})
    assert demote_res.status_code == 400
    assert "cannot be demoted" in demote_res.json()["detail"]


