/**
 * UMBC Stormwater GIS Portal
 * Authentication & Role-Based Access Control (RBAC) Service
 *
 * User Roles:
 *   - "admin": Full system administration (manage accounts, work orders, stormwater reports, map)
 *   - "employee": Operational field staff (conduct inspections, export reports, map)
 *   - "user": Standard public / student viewer (map view only; inspection & reports restricted)
 */

export type UserRole = "admin" | "employee" | "user";

export interface AuthUser {
  user_id?: number;
  username: string;
  role: UserRole;
  fullName?: string;
  displayName: string;
  email: string;
  workstationBound?: boolean;
  authenticatedAt: string;
  expiresAt: string;
  token?: string;
}

const AUTH_STORAGE_KEY = "umbc_hydro_gis_session";
const WORKSTATION_KEY = "umbc_hydro_gis_saved_workstation";
const SESSION_INVALIDATED_EVENT = "umbc-session-invalidated";
const OFFLINE_DELETED_DEFAULTS_KEY = "umbc_offline_deleted_defaults";
const DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

export function getApiBase(): string {
  if (
    typeof window !== "undefined" &&
    window.location.hostname &&
    window.location.hostname !== "localhost"
  ) {
    return `http://${window.location.hostname}:8000`;
  }
  return "http://localhost:8000";
}

export const authService = {
  /**
   * Retrieves saved username if workstation was previously remembered
   */
  getSavedWorkstationUsername(): string | null {
    try {
      const saved = localStorage.getItem(WORKSTATION_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (new Date(parsed.expiresAt).getTime() > Date.now()) {
          return parsed.username;
        } else {
          localStorage.removeItem(WORKSTATION_KEY);
        }
      }
    } catch (e) {
      console.warn("Failed to read remembered workstation", e);
    }
    return null;
  },

  /**
   * Checks if there is an active valid session
   */
  getCurrentUser(): AuthUser | null {
    try {
      // Check session storage first
      const sessionData = sessionStorage.getItem(AUTH_STORAGE_KEY);
      if (sessionData) {
        const user = JSON.parse(sessionData);
        if (new Date(user.expiresAt).getTime() > Date.now()) {
          return user;
        }
        sessionStorage.removeItem(AUTH_STORAGE_KEY);
      }

      // Check persistent local storage if workstation was remembered
      const localData = localStorage.getItem(AUTH_STORAGE_KEY);
      if (localData) {
        const user = JSON.parse(localData);
        if (new Date(user.expiresAt).getTime() > Date.now()) {
          sessionStorage.setItem(AUTH_STORAGE_KEY, localData);
          return user;
        }
        localStorage.removeItem(AUTH_STORAGE_KEY);
      }
    } catch (e) {
      console.warn("Failed to retrieve current user session", e);
    }
    return null;
  },

  /**
   * Returns true if user has an active session
   */
  isAuthenticated(): boolean {
    return this.getCurrentUser() !== null;
  },

  /**
   * Role-based permission checks
   */
  isAdmin(): boolean {
    const user = this.getCurrentUser();
    return user?.role === "admin";
  },

  isEmployee(): boolean {
    const user = this.getCurrentUser();
    return user?.role === "employee" || user?.role === "admin";
  },

  canConductInspection(): boolean {
    const user = this.getCurrentUser();
    return user?.role === "admin" || user?.role === "employee";
  },

  canViewReportsArchive(): boolean {
    const user = this.getCurrentUser();
    return user?.role === "admin" || user?.role === "employee";
  },

  canAccessAdminControl(): boolean {
    const user = this.getCurrentUser();
    return user?.role === "admin";
  },

  /**
   * Authenticate against PostgreSQL backend database (/api/v1/auth/login)
   * Rejects invalid credentials.
   */
  async login({
    username,
    password,
    rememberWorkstation = true,
  }: {
    username: string;
    password: string;
    rememberWorkstation?: boolean;
    portalUrl?: string;
  }): Promise<AuthUser> {
    const trimmedUser = username.trim();
    if (!trimmedUser) {
      throw new Error("Username is required.");
    }
    if (!password || password.trim().length === 0) {
      throw new Error("Password is required.");
    }

    const apiBase = getApiBase();
    let backendUser: any = null;
    let serverToken: string | null = null;

    try {
      const response = await fetch(`${apiBase}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: trimmedUser,
          password: password,
          remember_me: rememberWorkstation,
        }),
      });

      if (response.status === 401) {
        throw new Error("Invalid username or password. Please verify your credentials.");
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || "Authentication error occurred.");
      }

      const data = await response.json();
      backendUser = data.user;
      serverToken = data.token || null;
    } catch (fetchErr: any) {
      // If server specifically returned 401 or an error message, propagate it
      if (
        fetchErr.message.includes("Invalid username or password") ||
        fetchErr.message.includes("Authentication error")
      ) {
        throw fetchErr;
      }

      // If backend network is unreachable: check offline default credentials & custom users
      console.warn("Backend authentication unreachable, checking offline validation:", fetchErr);
      const lowerUser = trimmedUser.toLowerCase();
      let deletedDefaults: string[] = [];
      try {
        deletedDefaults = JSON.parse(localStorage.getItem(OFFLINE_DELETED_DEFAULTS_KEY) || "[]");
      } catch {
        deletedDefaults = [];
      }

      if (lowerUser === "umbcadmin" && password === "Admin123!") {
        backendUser = {
          user_id: 1,
          username: "UMBCAdmin",
          role: "admin",
          full_name: "UMBC System Administrator",
        };
      } else if (lowerUser === "retro" && password === "Employee123!" && !deletedDefaults.includes("retro")) {
        backendUser = {
          user_id: 2,
          username: "retro",
          role: "employee",
          full_name: "Retro Staff Inspector",
        };
      } else if (lowerUser === "student_guest" && password === "User123!" && !deletedDefaults.includes("student_guest")) {
        backendUser = {
          user_id: 3,
          username: "student_guest",
          role: "user",
          full_name: "Standard Campus Visitor",
        };
      } else {
        // Check offline custom users created in Admin Control
        let customUserFound = false;
        try {
          const stored = localStorage.getItem("umbc_offline_custom_users");
          if (stored) {
            const list = JSON.parse(stored);
            const match = list.find(
              (u: any) => u.username.toLowerCase() === lowerUser && u.password === password
            );
            if (match) {
              backendUser = {
                user_id: match.user_id,
                username: match.username,
                role: match.role,
                full_name: match.full_name,
              };
              customUserFound = true;
            }
          }
        } catch (e) {
          console.warn("Could not read offline custom users:", e);
        }

        if (!customUserFound) {
          throw new Error(
            "Invalid username or password. Please verify your credentials."
          );
        }
      }
    }

    const ttl = rememberWorkstation ? DEFAULT_TTL_MS : SESSION_TTL_MS;
    const expiresAt = new Date(Date.now() + ttl).toISOString();

    const role: UserRole = (backendUser?.role as UserRole) || "user";
    const displayName =
      backendUser?.full_name ||
      (trimmedUser.includes("@")
        ? trimmedUser.split("@")[0].replace(/[._]/g, " ").toUpperCase()
        : trimmedUser.toUpperCase());

    const user: AuthUser = {
      user_id: backendUser?.user_id,
      username: backendUser?.username || trimmedUser,
      role: role,
      fullName: backendUser?.full_name || displayName,
      displayName,
      email: trimmedUser.includes("@") ? trimmedUser : `${trimmedUser.toLowerCase()}@umbc.edu`,
      workstationBound: rememberWorkstation,
      authenticatedAt: new Date().toISOString(),
      expiresAt,
      token: serverToken || `offline-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
    };

    const serialized = JSON.stringify(user);
    sessionStorage.setItem(AUTH_STORAGE_KEY, serialized);

    if (rememberWorkstation) {
      localStorage.setItem(AUTH_STORAGE_KEY, serialized);
      localStorage.setItem(
        WORKSTATION_KEY,
        JSON.stringify({
          username: user.username,
          expiresAt,
        })
      );
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      localStorage.removeItem(WORKSTATION_KEY);
    }

    return user;
  },

  /**
   * Returns Authorization headers for backend API calls.
   */
  getAuthHeaders(): Record<string, string> {
    const user = this.getCurrentUser();
    if (user?.token) {
      return { Authorization: `Bearer ${user.token}` };
    }
    return {};
  },

  /**
   * Immediately clears local session and notifies the app if the backend rejects
   * the session (401 Unauthorized - deleted account, expired, or logged out).
   */
  invalidateSession(reason = "Your session expired or your account is no longer active. Please log in again.") {
    this.clearLocalSession();
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(SESSION_INVALIDATED_EVENT, { detail: reason })
      );
    }
  },

  /**
   * Handles 401 responses from any API call by forcing immediate logout.
   */
  handleUnauthorizedResponse(res: Response): boolean {
    if (res && res.status === 401) {
      this.invalidateSession(
        "Your account was deleted or your session expired. You have been logged out."
      );
      return true;
    }
    return false;
  },

  /**
   * Re-validates the active session against PostgreSQL (/api/v1/auth/me).
   * - If deleted or expired (401): immediately clears local storage & logs user out.
   * - If role/name updated: updates local user state immediately.
   */
  async verifySession(): Promise<AuthUser | null> {
    const current = this.getCurrentUser();
    if (!current) return null;

    if (!current.token) {
      this.invalidateSession("Invalid session. Please log in again.");
      return null;
    }

    const apiBase = getApiBase();
    try {
      const res = await fetch(`${apiBase}/api/v1/auth/me`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${current.token}`,
        },
        signal: AbortSignal.timeout(4000),
      });

      if (res.status === 401) {
        this.invalidateSession(
          "Your account was deleted or your session expired. You have been logged out."
        );
        return null;
      }

      if (res.ok) {
        const data = await res.json();
        const liveUser = data.user;
        if (liveUser) {
          const updatedUser: AuthUser = {
            ...current,
            user_id: liveUser.user_id,
            username: liveUser.username,
            role: liveUser.role,
            fullName: liveUser.full_name || current.fullName,
            displayName: liveUser.full_name || liveUser.username.toUpperCase(),
          };
          const serialized = JSON.stringify(updatedUser);
          sessionStorage.setItem(AUTH_STORAGE_KEY, serialized);
          if (current.workstationBound && localStorage.getItem(AUTH_STORAGE_KEY)) {
            localStorage.setItem(AUTH_STORAGE_KEY, serialized);
          }
          return updatedUser;
        }
      }
    } catch (err) {
      // Network unreachable: do not destroy session purely due to temporary network drop
      console.warn("Session verification skipped (network unreachable):", err);
    }

    return current;
  },

  clearLocalSession() {
    try {
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch (e) {
      console.warn("Error clearing local session", e);
    }
  },

  /**
   * Logs out the user, revokes backend token, and clears session data.
   */
  logout() {
    const current = this.getCurrentUser();
    const token = current?.token;
    this.clearLocalSession();

    if (token && !token.startsWith("offline-")) {
      const apiBase = getApiBase();
      fetch(`${apiBase}/api/v1/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
  },
};
