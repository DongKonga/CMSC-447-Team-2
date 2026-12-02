import React, { useState, useEffect } from "react";
import { authService, getApiBase } from "../auth/authService";
import "./AdminControl.css";

const OFFLINE_USERS_KEY = "umbc_offline_custom_users";
const OFFLINE_DELETED_DEFAULTS_KEY = "umbc_offline_deleted_defaults";

function getOfflineDeletedDefaults() {
  try {
    const raw = localStorage.getItem(OFFLINE_DELETED_DEFAULTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function addOfflineDeletedDefault(username) {
  try {
    const current = getOfflineDeletedDefaults();
    const lower = username.toLowerCase();
    if (!current.includes(lower)) {
      localStorage.setItem(OFFLINE_DELETED_DEFAULTS_KEY, JSON.stringify([...current, lower]));
    }
  } catch (e) {
    console.warn("Could not persist offline deleted default", e);
  }
}

function getOfflineUsers() {
  try {
    const raw = localStorage.getItem(OFFLINE_USERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveOfflineUsers(list) {
  try {
    localStorage.setItem(OFFLINE_USERS_KEY, JSON.stringify(list));
  } catch (e) {
    console.warn("Could not persist offline users", e);
  }
}

function createHttpError(message, status) {
  const err = new Error(message);
  err.isHttpError = true;
  err.status = status;
  return err;
}

const DEFAULT_USERS = [
  {
    user_id: 1,
    username: "UMBCAdmin",
    role: "admin",
    full_name: "UMBC System Administrator",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    user_id: 2,
    username: "retro",
    role: "employee",
    full_name: "Retro Staff Inspector",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
  {
    user_id: 3,
    username: "student_guest",
    role: "user",
    full_name: "Standard Campus Visitor",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  },
];

export function AdminControl({ currentUser, onBackToMap }) {
  const [users, setUsers] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  // Search & Filter
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");

  // Modals state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [userToDelete, setUserToDelete] = useState(null);

  // Create Form State
  const [createForm, setCreateForm] = useState({
    username: "",
    fullName: "",
    role: "employee",
    password: "",
    confirmPassword: "",
  });
  const [createError, setCreateError] = useState("");
  const [isSubmittingCreate, setIsSubmittingCreate] = useState(false);
  const [showCreatePassword, setShowCreatePassword] = useState(false);

  // Edit Form State
  const [editForm, setEditForm] = useState({
    fullName: "",
    role: "employee",
    password: "",
    confirmPassword: "",
  });
  const [editError, setEditError] = useState("");
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
  const [showEditPassword, setShowEditPassword] = useState(false);

  const [isDeleting, setIsDeleting] = useState(false);

  // Load users from backend
  const fetchUsers = async () => {
    setIsLoading(true);
    setErrorMsg("");
    try {
      const apiBase = getApiBase();
      const res = await fetch(`${apiBase}/api/v1/users`, {
        headers: { ...authService.getAuthHeaders() },
      });
      if (authService.handleUnauthorizedResponse(res)) {
        return;
      }
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw createHttpError(errorData.detail || `Server returned HTTP ${res.status}`, res.status);
      }
      const data = await res.json();
      setUsers(Array.isArray(data) ? data : []);
    } catch (err) {
      if (err.isHttpError) {
        setErrorMsg(err.message);
        return;
      }
      console.warn("Could not fetch users from backend, loading offline fallback:", err);
      const deletedDefaults = getOfflineDeletedDefaults();
      const activeDefaults = DEFAULT_USERS.filter(
        (u) => !deletedDefaults.includes(u.username.toLowerCase())
      );
      const offlineCustom = getOfflineUsers();
      setUsers([...activeDefaults, ...offlineCustom]);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  // Quick notification banner helper
  const showNotification = (msg) => {
    setSuccessMsg(msg);
    setTimeout(() => {
      setSuccessMsg("");
    }, 4500);
  };

  // Open Create Modal
  const handleOpenCreateModal = () => {
    setCreateForm({
      username: "",
      fullName: "",
      role: "employee",
      password: "",
      confirmPassword: "",
    });
    setCreateError("");
    setShowCreatePassword(false);
    setShowCreateModal(true);
  };

  // Submit Create User
  const handleSubmitCreate = async (e) => {
    e.preventDefault();
    setCreateError("");

    const cleanUsername = createForm.username.trim();
    if (!cleanUsername) {
      setCreateError("Username is required.");
      return;
    }
    if (cleanUsername.length < 2) {
      setCreateError("Username must be at least 2 characters.");
      return;
    }
    if (!createForm.password) {
      setCreateError("Password is required.");
      return;
    }
    if (createForm.password.length < 4) {
      setCreateError("Password must be at least 4 characters.");
      return;
    }
    if (createForm.password !== createForm.confirmPassword) {
      setCreateError("Passwords do not match.");
      return;
    }

    setIsSubmittingCreate(true);
    try {
      const apiBase = getApiBase();
      const res = await fetch(`${apiBase}/api/v1/users`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authService.getAuthHeaders(),
        },
        body: JSON.stringify({
          username: cleanUsername,
          password: createForm.password,
          role: createForm.role,
          full_name: createForm.fullName.trim() || null,
        }),
      });

      if (authService.handleUnauthorizedResponse(res)) {
        setShowCreateModal(false);
        return;
      }

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw createHttpError(
          errorData.detail || `Failed to create user (HTTP ${res.status})`,
          res.status
        );
      }

      const createdUser = await res.json();
      setShowCreateModal(false);
      showNotification(`Account "${createdUser.username}" successfully created as ${createdUser.role}.`);
      await fetchUsers();
    } catch (err) {
      // Never fall back to offline storage on server HTTP errors (e.g. 400 duplicate, 401/403 denied)
      if (err.isHttpError) {
        setCreateError(err.message);
        setIsSubmittingCreate(false);
        return;
      }

      // Offline fallback: persist into localStorage so user stays and can log in
      const offlineCustom = getOfflineUsers();
      const exists = [...users, ...offlineCustom].some((u) => u.username.toLowerCase() === cleanUsername.toLowerCase());
      if (exists) {
        setCreateError(`Username "${cleanUsername}" is already taken.`);
        setIsSubmittingCreate(false);
        return;
      }
      const newUser = {
        user_id: Date.now(),
        username: cleanUsername,
        password: createForm.password,
        role: createForm.role,
        full_name: createForm.fullName.trim() || cleanUsername,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      saveOfflineUsers([...offlineCustom, newUser]);
      setUsers((prev) => [newUser, ...prev]);
      setShowCreateModal(false);
      showNotification(`Account "${newUser.username}" created successfully.`);
    } finally {
      setIsSubmittingCreate(false);
    }
  };

  // Open Edit Modal
  const handleOpenEditModal = (user) => {
    setEditingUser(user);
    setEditForm({
      fullName: user.full_name || "",
      role: user.role,
      password: "",
      confirmPassword: "",
    });
    setEditError("");
    setShowEditPassword(false);
  };

  // Submit Edit User
  const handleSubmitEdit = async (e) => {
    e.preventDefault();
    if (!editingUser) return;
    setEditError("");

    if (editForm.password) {
      if (editForm.password.length < 4) {
        setEditError("New password must be at least 4 characters long.");
        return;
      }
      if (editForm.password !== editForm.confirmPassword) {
        setEditError("Passwords do not match.");
        return;
      }
    }

    setIsSubmittingEdit(true);
    try {
      const apiBase = getApiBase();
      const updatePayload = {
        role: editForm.role,
        full_name: editForm.fullName.trim() || null,
      };
      if (editForm.password) {
        updatePayload.password = editForm.password;
      }

      const res = await fetch(`${apiBase}/api/v1/users/${editingUser.user_id}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...authService.getAuthHeaders(),
        },
        body: JSON.stringify(updatePayload),
      });

      if (authService.handleUnauthorizedResponse(res)) {
        setEditingUser(null);
        return;
      }

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw createHttpError(errorData.detail || `Failed to update user (HTTP ${res.status})`, res.status);
      }

      const updated = await res.json();
      setEditingUser(null);
      showNotification(`Account "${updated.username}" updated successfully.`);
      await fetchUsers();
    } catch (err) {
      if (err.isHttpError) {
        setEditError(err.message);
        setIsSubmittingEdit(false);
        return;
      }
      // Offline fallback
      const offlineCustom = getOfflineUsers();
      saveOfflineUsers(
        offlineCustom.map((u) =>
          u.user_id === editingUser.user_id
            ? {
                ...u,
                role: editForm.role,
                full_name: editForm.fullName.trim() || u.full_name,
                password: editForm.password || u.password,
                updated_at: new Date().toISOString(),
              }
            : u
        )
      );

      setUsers((prev) =>
        prev.map((u) =>
          u.user_id === editingUser.user_id
            ? {
                ...u,
                role: editForm.role,
                full_name: editForm.fullName.trim() || u.full_name,
                updated_at: new Date().toISOString(),
              }
            : u
        )
      );
      setEditingUser(null);
      showNotification(`Account "${editingUser.username}" updated successfully.`);
    } finally {
      setIsSubmittingEdit(false);
    }
  };

  // Delete User
  const handleConfirmDelete = async () => {
    if (!userToDelete) return;
    setIsDeleting(true);

    try {
      const apiBase = getApiBase();
      const res = await fetch(`${apiBase}/api/v1/users/${userToDelete.user_id}`, {
        method: "DELETE",
        headers: { ...authService.getAuthHeaders() },
      });

      if (authService.handleUnauthorizedResponse(res)) {
        setUserToDelete(null);
        return;
      }

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw createHttpError(errorData.detail || `Failed to delete user (HTTP ${res.status})`, res.status);
      }

      const deletedUsername = userToDelete.username;
      setUserToDelete(null);
      showNotification(`User account "${deletedUsername}" has been deleted.`);
      await fetchUsers();
    } catch (err) {
      if (err.isHttpError) {
        alert(err.message);
        setUserToDelete(null);
        setIsDeleting(false);
        return;
      }
      // Offline fallback
      const lower = userToDelete.username.toLowerCase();
      if (lower === "retro" || lower === "student_guest") {
        addOfflineDeletedDefault(lower);
      }
      const offlineCustom = getOfflineUsers();
      saveOfflineUsers(offlineCustom.filter((u) => u.user_id !== userToDelete.user_id));
      setUsers((prev) => prev.filter((u) => u.user_id !== userToDelete.user_id));
      const deletedUsername = userToDelete.username;
      setUserToDelete(null);
      showNotification(`User account "${deletedUsername}" deleted.`);
    } finally {
      setIsDeleting(false);
    }
  };

  // Filtered users calculation
  const filteredUsers = users.filter((u) => {
    if (roleFilter !== "all" && u.role !== roleFilter) {
      return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const matchesUsername = u.username.toLowerCase().includes(q);
      const matchesFullName = (u.full_name || "").toLowerCase().includes(q);
      return matchesUsername || matchesFullName;
    }
    return true;
  });

  // Role Counts
  const totalCount = users.length;
  const adminCount = users.filter((u) => u.role === "admin").length;
  const employeeCount = users.filter((u) => u.role === "employee").length;
  const userCount = users.filter((u) => u.role === "user").length;

  return (
    <div className="admin-control-container">
      {/* Top Navbar */}
      <header className="admin-navbar">
        <div className="admin-nav-left">
          <button className="admin-back-btn" onClick={onBackToMap}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="19" y1="12" x2="5" y2="12"></line>
              <polyline points="12 19 5 12 12 5"></polyline>
            </svg>
            Back to Map
          </button>
          <div className="admin-title-wrap">
            <h1 className="admin-title">
              Admin Control Center
              <span className="admin-title-badge">ADMIN ACCESS</span>
            </h1>
            <p className="admin-subtitle">
              User Management & Role-Based Access Control (RBAC)
            </p>
          </div>
        </div>

        <div className="admin-nav-right">
          <div className="admin-current-user-tag">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fdb515" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
              <circle cx="12" cy="7" r="4"></circle>
            </svg>
            <span>
              {currentUser?.displayName || currentUser?.username || "Admin"} (Admin)
            </span>
          </div>
          <button
            className="admin-primary-create-btn"
            onClick={handleOpenCreateModal}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
            Create New User
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="admin-main-content">
        {/* Success / Info Feedback Banner */}
        {successMsg && (
          <div style={{
            backgroundColor: "rgba(16, 185, 129, 0.15)",
            border: "1px solid rgba(16, 185, 129, 0.4)",
            color: "#6ee7b7",
            padding: "12px 18px",
            borderRadius: "8px",
            fontSize: "13px",
            fontWeight: "600",
            display: "flex",
            alignItems: "center",
            gap: "10px",
            boxShadow: "0 4px 12px rgba(0,0,0,0.2)"
          }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
              <polyline points="22 4 12 14.01 9 11.01"></polyline>
            </svg>
            <span>{successMsg}</span>
          </div>
        )}

        {/* Metrics Grid */}
        <section className="admin-metrics-grid">
          <div className="metric-card metric-total">
            <div className="metric-card-info">
              <span className="metric-card-title">Total Accounts</span>
              <span className="metric-card-value">{totalCount}</span>
            </div>
            <div className="metric-card-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
                <circle cx="9" cy="7" r="4"></circle>
                <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
                <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
              </svg>
            </div>
          </div>

          <div className="metric-card metric-admins">
            <div className="metric-card-info">
              <span className="metric-card-title">Administrators</span>
              <span className="metric-card-value">{adminCount}</span>
            </div>
            <div className="metric-card-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 2L2 7l10 5 10-5-10-5z"></path>
                <path d="M2 17l10 5 10-5"></path>
                <path d="M2 12l10 5 10-5"></path>
              </svg>
            </div>
          </div>

          <div className="metric-card metric-employees">
            <div className="metric-card-info">
              <span className="metric-card-title">Employees / Staff</span>
              <span className="metric-card-value">{employeeCount}</span>
            </div>
            <div className="metric-card-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect>
                <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"></path>
              </svg>
            </div>
          </div>

          <div className="metric-card metric-users">
            <div className="metric-card-info">
              <span className="metric-card-title">Standard Users</span>
              <span className="metric-card-value">{userCount}</span>
            </div>
            <div className="metric-card-icon">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                <circle cx="12" cy="12" r="3"></circle>
              </svg>
            </div>
          </div>
        </section>

        {/* Toolbar: Search and Filter Tabs */}
        <div className="admin-toolbar">
          <div className="admin-search-wrapper">
            <span className="admin-search-icon">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
            </span>
            <input
              type="text"
              className="admin-search-input"
              placeholder="Search by username or name..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="admin-filter-tabs">
            <button
              className={`filter-tab ${roleFilter === "all" ? "active" : ""}`}
              onClick={() => setRoleFilter("all")}
            >
              All ({totalCount})
            </button>
            <button
              className={`filter-tab ${roleFilter === "admin" ? "active" : ""}`}
              onClick={() => setRoleFilter("admin")}
            >
              Admins ({adminCount})
            </button>
            <button
              className={`filter-tab ${roleFilter === "employee" ? "active" : ""}`}
              onClick={() => setRoleFilter("employee")}
            >
              Employees ({employeeCount})
            </button>
            <button
              className={`filter-tab ${roleFilter === "user" ? "active" : ""}`}
              onClick={() => setRoleFilter("user")}
            >
              Users ({userCount})
            </button>
          </div>
        </div>

        {/* Users Table */}
        <div className="admin-table-container">
          <table className="users-table">
            <thead>
              <tr>
                <th style={{ width: "26%" }}>User</th>
                <th style={{ width: "16%" }}>Role</th>
                <th style={{ width: "32%" }}>System Permissions</th>
                <th style={{ width: "14%" }}>Created</th>
                <th style={{ width: "12%", textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: "center", padding: "40px", color: "#94a3b8" }}>
                    No user accounts match the current filter or search criteria.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((user) => {
                  const isUMBCAdmin = user.username.toLowerCase() === "umbcadmin";
                  const initial = (user.full_name || user.username || "U").charAt(0).toUpperCase();

                  return (
                    <tr key={user.user_id}>
                      {/* Identity */}
                      <td>
                        <div className="user-identity-cell">
                          <div className={`user-avatar-badge avatar-${user.role}`}>
                            {initial}
                          </div>
                          <div className="user-details">
                            <span className="user-name-title">
                              {user.full_name || user.username}
                              {isUMBCAdmin && (
                                <span style={{
                                  marginLeft: "6px",
                                  fontSize: "10px",
                                  backgroundColor: "#fdb515",
                                  color: "#0f223d",
                                  padding: "1px 5px",
                                  borderRadius: "3px",
                                  fontWeight: "800",
                                }}>
                                  ROOT
                                </span>
                              )}
                            </span>
                            <span className="user-username-sub">@{user.username}</span>
                          </div>
                        </div>
                      </td>

                      {/* Role Badge */}
                      <td>
                        <span className={`role-badge role-${user.role}`}>
                          {user.role === "admin" && "Admin"}
                          {user.role === "employee" && "Employee"}
                          {user.role === "user" && "Normal User"}
                        </span>
                      </td>

                      {/* Permissions */}
                      <td>
                        <div className="permissions-summary-text">
                          {user.role === "admin" && (
                            <span style={{ color: "#c084fc" }}>
                              Full Admin: Create Accounts, Work Orders, Inspections, Reports, Map
                            </span>
                          )}
                          {user.role === "employee" && (
                            <span style={{ color: "#38bdf8" }}>
                              Staff: Create Work Orders, Conduct Inspections, View Reports, Map
                            </span>
                          )}
                          {user.role === "user" && (
                            <span style={{ color: "#94a3b8" }}>
                              Viewer Only: Map Access Only (Inspections & Past Reports Disabled)
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Created Date */}
                      <td style={{ fontSize: "12px", color: "#94a3b8" }}>
                        {user.created_at
                          ? new Date(user.created_at).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                              year: "numeric",
                            })
                          : "Pre-seeded"}
                      </td>

                      {/* Actions */}
                      <td style={{ textAlign: "right" }}>
                        <div className="user-actions-cell" style={{ justifyContent: "flex-end" }}>
                          <button
                            className="action-icon-btn edit-btn"
                            title="Edit user"
                            onClick={() => handleOpenEditModal(user)}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                            </svg>
                            Edit
                          </button>

                          <button
                            className="action-icon-btn delete-btn"
                            title={isUMBCAdmin ? "Primary UMBCAdmin account cannot be deleted" : "Delete user"}
                            disabled={isUMBCAdmin}
                            onClick={() => setUserToDelete(user)}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <polyline points="3 6 5 6 21 6"></polyline>
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                            </svg>
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </main>

      {/* ======================================================== */}
      {/* CREATE USER MODAL                                        */}
      {/* ======================================================== */}
      {showCreateModal && (
        <div className="admin-modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div className="admin-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0284c7" strokeWidth="2.5">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
                  <circle cx="8.5" cy="7" r="4"></circle>
                  <line x1="20" y1="8" x2="20" y2="14"></line>
                  <line x1="23" y1="11" x2="17" y2="11"></line>
                </svg>
                Create New User Account
              </h2>
              <button
                className="modal-close-btn"
                onClick={() => setShowCreateModal(false)}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitCreate}>
              <div className="modal-body">
                {createError && (
                  <div className="modal-alert-error">
                    {createError}
                  </div>
                )}

                <div className="form-field-group">
                  <label className="field-label">Username *</label>
                  <input
                    type="text"
                    className="field-input"
                    placeholder="e.g. jdoe or jsmith@umbc.edu"
                    value={createForm.username}
                    onChange={(e) => setCreateForm({ ...createForm, username: e.target.value })}
                    required
                    autoFocus
                  />
                </div>

                <div className="form-field-group">
                  <label className="field-label">Full Name / Display Name</label>
                  <input
                    type="text"
                    className="field-input"
                    placeholder="e.g. John Doe"
                    value={createForm.fullName}
                    onChange={(e) => setCreateForm({ ...createForm, fullName: e.target.value })}
                  />
                </div>

                <div className="form-field-group">
                  <label className="field-label">User Role & Access Tier *</label>
                  <div className="role-radio-group">
                    {/* Admin option */}
                    <label
                      className={`role-option-card ${createForm.role === "admin" ? "selected" : ""}`}
                      onClick={() => setCreateForm({ ...createForm, role: "admin" })}
                    >
                      <input
                        type="radio"
                        name="create-role"
                        value="admin"
                        checked={createForm.role === "admin"}
                        onChange={() => setCreateForm({ ...createForm, role: "admin" })}
                      />
                      <div className="role-option-label">
                        <span className="role-option-name" style={{ color: "#c084fc" }}>
                          Administrator
                        </span>
                        <span className="role-option-desc">
                          Full admin authority: manage accounts, create work orders & inspection PDFs, view reports & map.
                        </span>
                      </div>
                    </label>

                    {/* Employee option */}
                    <label
                      className={`role-option-card ${createForm.role === "employee" ? "selected" : ""}`}
                      onClick={() => setCreateForm({ ...createForm, role: "employee" })}
                    >
                      <input
                        type="radio"
                        name="create-role"
                        value="employee"
                        checked={createForm.role === "employee"}
                        onChange={() => setCreateForm({ ...createForm, role: "employee" })}
                      />
                      <div className="role-option-label">
                        <span className="role-option-name" style={{ color: "#38bdf8" }}>
                          Employee / Field Staff
                        </span>
                        <span className="role-option-desc">
                          Cannot manage accounts. Can conduct inspections, create work orders & PDFs, and view past reports.
                        </span>
                      </div>
                    </label>

                    {/* Normal User option */}
                    <label
                      className={`role-option-card ${createForm.role === "user" ? "selected" : ""}`}
                      onClick={() => setCreateForm({ ...createForm, role: "user" })}
                    >
                      <input
                        type="radio"
                        name="create-role"
                        value="user"
                        checked={createForm.role === "user"}
                        onChange={() => setCreateForm({ ...createForm, role: "user" })}
                      />
                      <div className="role-option-label">
                        <span className="role-option-name" style={{ color: "#cbd5e1" }}>
                          Normal User (Public / Student)
                        </span>
                        <span className="role-option-desc">
                          Map view only. Inspection forms and past report archives are restricted.
                        </span>
                      </div>
                    </label>
                  </div>
                </div>

                <div className="form-field-group">
                  <label className="field-label">Password * (min 4 characters)</label>
                  <div className="password-input-wrap">
                    <input
                      type={showCreatePassword ? "text" : "password"}
                      className="field-input"
                      placeholder="Enter user password"
                      value={createForm.password}
                      onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })}
                      required
                    />
                    <button
                      type="button"
                      className="password-toggle-btn"
                      onClick={() => setShowCreatePassword(!showCreatePassword)}
                    >
                      {showCreatePassword ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>

                <div className="form-field-group">
                  <label className="field-label">Confirm Password *</label>
                  <input
                    type={showCreatePassword ? "text" : "password"}
                    className="field-input"
                    placeholder="Re-enter password to confirm"
                    value={createForm.confirmPassword}
                    onChange={(e) => setCreateForm({ ...createForm, confirmPassword: e.target.value })}
                    required
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="modal-btn-cancel"
                  onClick={() => setShowCreateModal(false)}
                  disabled={isSubmittingCreate}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="modal-btn-submit"
                  disabled={isSubmittingCreate}
                >
                  {isSubmittingCreate ? "Creating..." : "Create Account"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* EDIT USER MODAL                                          */}
      {/* ======================================================== */}
      {editingUser && (
        <div className="admin-modal-backdrop" onClick={() => setEditingUser(null)}>
          <div className="admin-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0284c7" strokeWidth="2.5">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                </svg>
                Edit User: {editingUser.username}
              </h2>
              <button
                className="modal-close-btn"
                onClick={() => setEditingUser(null)}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitEdit}>
              <div className="modal-body">
                {editError && (
                  <div className="modal-alert-error">
                    {editError}
                  </div>
                )}

                <div className="form-field-group">
                  <label className="field-label">Username</label>
                  <input
                    type="text"
                    className="field-input"
                    value={editingUser.username}
                    disabled
                  />
                </div>

                <div className="form-field-group">
                  <label className="field-label">Full Name / Display Name</label>
                  <input
                    type="text"
                    className="field-input"
                    placeholder="Full name"
                    value={editForm.fullName}
                    onChange={(e) => setEditForm({ ...editForm, fullName: e.target.value })}
                  />
                </div>

                <div className="form-field-group">
                  <label className="field-label">User Role *</label>
                  {editingUser.username.toLowerCase() === "umbcadmin" ? (
                    <div style={{
                      padding: "10px 12px",
                      backgroundColor: "rgba(253, 181, 21, 0.1)",
                      border: "1px solid rgba(253, 181, 21, 0.3)",
                      borderRadius: "6px",
                      fontSize: "12px",
                      color: "#fdb515",
                    }}>
                      Primary Administrator (UMBCAdmin) role is protected and cannot be modified.
                    </div>
                  ) : (
                    <div className="role-radio-group">
                      <label
                        className={`role-option-card ${editForm.role === "admin" ? "selected" : ""}`}
                        onClick={() => setEditForm({ ...editForm, role: "admin" })}
                      >
                        <input
                          type="radio"
                          name="edit-role"
                          value="admin"
                          checked={editForm.role === "admin"}
                          onChange={() => setEditForm({ ...editForm, role: "admin" })}
                        />
                        <div className="role-option-label">
                          <span className="role-option-name" style={{ color: "#c084fc" }}>
                            Administrator
                          </span>
                          <span className="role-option-desc">Full administration authority & user management.</span>
                        </div>
                      </label>

                      <label
                        className={`role-option-card ${editForm.role === "employee" ? "selected" : ""}`}
                        onClick={() => setEditForm({ ...editForm, role: "employee" })}
                      >
                        <input
                          type="radio"
                          name="edit-role"
                          value="employee"
                          checked={editForm.role === "employee"}
                          onChange={() => setEditForm({ ...editForm, role: "employee" })}
                        />
                        <div className="role-option-label">
                          <span className="role-option-name" style={{ color: "#38bdf8" }}>
                            Employee / Field Staff
                          </span>
                          <span className="role-option-desc">Can conduct inspections and view past reports.</span>
                        </div>
                      </label>

                      <label
                        className={`role-option-card ${editForm.role === "user" ? "selected" : ""}`}
                        onClick={() => setEditForm({ ...editForm, role: "user" })}
                      >
                        <input
                          type="radio"
                          name="edit-role"
                          value="user"
                          checked={editForm.role === "user"}
                          onChange={() => setEditForm({ ...editForm, role: "user" })}
                        />
                        <div className="role-option-label">
                          <span className="role-option-name" style={{ color: "#cbd5e1" }}>
                            Normal User
                          </span>
                          <span className="role-option-desc">Map view only (inspections and archive restricted).</span>
                        </div>
                      </label>
                    </div>
                  )}
                </div>

                <div className="form-field-group">
                  <label className="field-label">Reset Password (Optional)</label>
                  <div className="password-input-wrap">
                    <input
                      type={showEditPassword ? "text" : "password"}
                      className="field-input"
                      placeholder="Leave blank to keep existing password"
                      value={editForm.password}
                      onChange={(e) => setEditForm({ ...editForm, password: e.target.value })}
                    />
                    <button
                      type="button"
                      className="password-toggle-btn"
                      onClick={() => setShowEditPassword(!showEditPassword)}
                    >
                      {showEditPassword ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>

                {editForm.password && (
                  <div className="form-field-group">
                    <label className="field-label">Confirm New Password *</label>
                    <input
                      type={showEditPassword ? "text" : "password"}
                      className="field-input"
                      placeholder="Re-enter new password"
                      value={editForm.confirmPassword}
                      onChange={(e) => setEditForm({ ...editForm, confirmPassword: e.target.value })}
                      required
                    />
                  </div>
                )}
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="modal-btn-cancel"
                  onClick={() => setEditingUser(null)}
                  disabled={isSubmittingEdit}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="modal-btn-submit"
                  disabled={isSubmittingEdit}
                >
                  {isSubmittingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* DELETE CONFIRMATION MODAL                                */}
      {/* ======================================================== */}
      {userToDelete && (
        <div className="admin-modal-backdrop" onClick={() => setUserToDelete(null)}>
          <div className="admin-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title" style={{ color: "#f87171" }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
                  <line x1="12" y1="9" x2="12" y2="13"></line>
                  <line x1="12" y1="17" x2="12.01" y2="17"></line>
                </svg>
                Confirm Account Deletion
              </h2>
              <button
                className="modal-close-btn"
                onClick={() => setUserToDelete(null)}
              >
                ✕
              </button>
            </div>

            <div className="modal-body">
              <p style={{ color: "#e2e8f0", fontSize: "14px", lineHeight: "1.5", margin: 0 }}>
                Are you sure you want to permanently delete the account for{" "}
                <strong style={{ color: "#ffffff" }}>"{userToDelete.username}"</strong> (
                {userToDelete.full_name || userToDelete.role})?
              </p>
              <div style={{
                backgroundColor: "rgba(239, 68, 68, 0.12)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                padding: "10px 14px",
                borderRadius: "6px",
                color: "#fca5a5",
                fontSize: "12px",
              }}>
                Warning: This action cannot be undone. The user will immediately lose access to the portal.
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="modal-btn-cancel"
                onClick={() => setUserToDelete(null)}
                disabled={isDeleting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="modal-btn-danger"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
              >
                {isDeleting ? "Deleting..." : "Delete Account"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
