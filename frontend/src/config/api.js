export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export const MYSUKA_PORTAL_DASHBOARD_URL = (
  import.meta.env.VITE_MYSUKA_PORTAL_URL || "https://mysuka.web.id/dashboard"
).replace(/\/$/, "");

let inMemoryCsrfToken = null;

export function setInMemoryCsrfToken(token) {
  inMemoryCsrfToken = token || null;
}

export function getCsrfToken() {
  if (typeof document !== "undefined" && document.cookie) {
    const match = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("terassc_csrf="));
    if (match) {
      return decodeURIComponent(match.slice("terassc_csrf=".length));
    }
  }
  return inMemoryCsrfToken;
}

export function apiFetch(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const csrfToken = getCsrfToken();
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(method !== "GET" && method !== "HEAD" && csrfToken
      ? { "X-CSRF-Token": csrfToken }
      : {}),
    ...(options.headers || {}),
  };

  return fetch(`${API_BASE_URL}${path}`, {
    ...options,
    credentials: "include",
    headers,
  });
}
