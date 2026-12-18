/**
 * Stride — Cloud Multi-User Personal Challenge Tracker
 * Pure Vanilla JavaScript (ES6+) powered by Supabase Auth, PostgreSQL, RLS, and Realtime.
 */

(function () {
  "use strict";

  /* =========================================================
     Constants & Configuration
     ========================================================= */

  // Non-data auth session flags used solely so unchecked "Remember me" signs out across browser restarts.
  // Supabase Auth manages its own session tokens (persistSession: true).
  const AUTH_SESSION_FLAGS = {
    SESSION_MODE: "stride_session_mode",
    SESSION_ALIVE: "stride_session_alive"
  };

  const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const MOOD_OPTIONS = [
    { emoji: "😞", label: "Very Sad" },
    { emoji: "😕", label: "Low" },
    { emoji: "😐", label: "Neutral" },
    { emoji: "🙂", label: "Good" },
    { emoji: "😄", label: "Great" }
  ];

  const DIFFICULTY_LABELS = {
    1: "Very Easy",
    2: "Easy",
    3: "Moderate",
    4: "Hard",
    5: "Very Difficult"
  };

  const ICON_OPTIONS = [
    "💻", "🏋️", "📖", "🧘", "⚡", "🎯",
    "🔥", "🌱", "🎨", "💧", "🏃", "🧠"
  ];

  const VIEW_META = {
    dashboard: {
      title: "Dashboard",
      subtitle: "Stay consistent and track your daily momentum."
    },
    challenges: {
      title: "My Challenges",
      subtitle: "Manage active, upcoming, paused, and completed challenges."
    },
    analytics: {
      title: "Progress Analytics",
      subtitle: "Visualize streaks, completion history, and milestones."
    },
    completed: {
      title: "Completed Challenges",
      subtitle: "Celebrate the goals you saw all the way through."
    },
    settings: {
      title: "Settings",
      subtitle: "Customize appearance, account, and cloud data."
    },
    detail: {
      title: "Challenge Tracker",
      subtitle: "Check off your daily progress and write daily reflections."
    }
  };

  /* =========================================================
     Cloud Connection States & Supabase Client Setup
     ========================================================= */

  const SUPABASE_CDN_URL = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";
  const NETWORK_TIMEOUT_MS = 8000;
  const CLOUD_SYNC_TIMEOUT_MS = 12000;

  const CONNECTION_STATES = {
    CONNECTING: "connecting",
    CONNECTED: "connected",
    FAILED: "failed",
    RETRYING: "retrying"
  };

  const CONNECTION_STATE_LABELS = {
    connecting: "Connecting to Stride Cloud",
    connected: "Connected",
    failed: "Connection Failed",
    retrying: "Retrying Connection"
  };

  let supabaseClient = null;
  let authListenerAttached = false;
  let sdkReloadPromise = null;
  let connectionInitPromise = null;

  function getSupabaseConfig() {
    const cfg = window.STRIDE_CONFIG || {};
    const supabaseUrl = typeof cfg.supabaseUrl === "string" ? cfg.supabaseUrl.trim().replace(/\/+$/, "") : "";
    const supabaseAnonKey =
      typeof cfg.supabaseAnonKey === "string" ? cfg.supabaseAnonKey.trim() : "";

    const hasValidUrl =
      Boolean(supabaseUrl) &&
      /^https?:\/\/.+/i.test(supabaseUrl) &&
      !supabaseUrl.includes("YOUR_PROJECT_REF");
    const hasValidKey =
      Boolean(supabaseAnonKey) &&
      !supabaseAnonKey.includes("YOUR_SUPABASE");

    return {
      supabaseUrl,
      supabaseAnonKey,
      hasValidConfig: hasValidUrl && hasValidKey
    };
  }

  function hasSupabaseSdk() {
    return Boolean(window.supabase && typeof window.supabase.createClient === "function");
  }

  function isSupabaseReady() {
    return Boolean(supabaseClient);
  }

  function getSupabaseClient() {
    // Initialize Supabase exactly once as a singleton
    if (supabaseClient) return supabaseClient;

    const { supabaseUrl, supabaseAnonKey, hasValidConfig } = getSupabaseConfig();
    if (!hasValidConfig || !hasSupabaseSdk()) {
      return null;
    }

    supabaseClient = window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    return supabaseClient;
  }

  function getSupabaseInitError() {
    const { supabaseUrl, supabaseAnonKey, hasValidConfig } = getSupabaseConfig();
    if (!hasValidConfig) {
      if (!supabaseUrl || !supabaseAnonKey) {
        return "Supabase configuration is missing in config.js (supabaseUrl or supabaseAnonKey is empty).";
      }
      return "Supabase configuration in config.js still contains placeholder values.";
    }
    if (!hasSupabaseSdk()) {
      return "Failed to load Supabase client library from CDN (cdn.jsdelivr.net). Check your internet connection and retry.";
    }
    return "";
  }

  function loadSupabaseSdkFallback() {
    if (hasSupabaseSdk()) return Promise.resolve(true);
    if (sdkReloadPromise) return sdkReloadPromise;

    sdkReloadPromise = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = `${SUPABASE_CDN_URL}?retry=${Date.now()}`;
      script.async = true;

      const timer = setTimeout(() => {
        cleanup();
        resolve(false);
      }, NETWORK_TIMEOUT_MS);

      function cleanup() {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        sdkReloadPromise = null;
      }

      script.onload = () => {
        cleanup();
        resolve(hasSupabaseSdk());
      };

      script.onerror = () => {
        cleanup();
        resolve(false);
      };

      document.head.appendChild(script);
    });

    return sdkReloadPromise;
  }

  function getSupabaseStorageKey() {
    const { supabaseUrl } = getSupabaseConfig();
    if (!supabaseUrl) return "";
    try {
      const hostname = new URL(supabaseUrl).hostname;
      const projectRef = hostname.split(".")[0];
      return projectRef ? `sb-${projectRef}-auth-token` : "";
    } catch (err) {
      return "";
    }
  }

  function peekCachedSupabaseSession() {
    const sessionMode = localStorage.getItem(AUTH_SESSION_FLAGS.SESSION_MODE);
    const isTabAlive = sessionStorage.getItem(AUTH_SESSION_FLAGS.SESSION_ALIVE);
    if (sessionMode === "ephemeral" && !isTabAlive) {
      return null;
    }

    const storageKey = getSupabaseStorageKey();
    if (!storageKey) return null;

    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.user && parsed.user.id) {
        return parsed;
      }
    } catch (err) {
      // Ignore malformed cached session JSON
    }
    return null;
  }

  /* =========================================================
     Application State
     ========================================================= */

  const state = {
    user: null,
    session: null,
    profile: null,
    preferences: { theme: "light" },
    connectionState: CONNECTION_STATES.CONNECTING,
    connectionError: "",
    isHydrated: false,
    isHydratingUserId: null,
    isLoadingCloud: false,
    cloudSyncError: null,
    isLoggingOut: false,
    isRecoveryMode: false,
    authGeneration: 0,
    activeFetchController: null,
    realtimeChannel: null,
    realtimeDebounceTimer: null,
    busyKeys: new Set(),

    challenges: [],
    reflections: [],
    currentView: "dashboard",
    previousView: "dashboard",
    selectedChallengeId: null,
    challengeFilter: "all",
    searchQuery: "",
    dayFilter: "all",
    selectedIcon: "🎯",
    uploadedImageData: "",
    theme: "light",
    confirmCallback: null,
    reflectionDraftDifficulty: 0,
    reflectionDraftMood: ""
  };

  /* =========================================================
     DOM References
     ========================================================= */

  const dom = {
    // Auth & App Shells
    authLoadingOverlay: document.getElementById("authLoadingOverlay"),
    authLoadingText: document.getElementById("authLoadingText"),
    authView: document.getElementById("authView"),
    appShell: document.getElementById("appShell"),
    themeToggleAuth: document.getElementById("themeToggleAuth"),
    authConfigBanner: document.getElementById("authConfigBanner"),
    authStatusBanner: document.getElementById("authStatusBanner"),
    authConnectionBar: document.getElementById("authConnectionBar"),
    authConnectionLabel: document.getElementById("authConnectionLabel"),
    authConnectionDetail: document.getElementById("authConnectionDetail"),
    authRetryConnectionBtn: document.getElementById("authRetryConnectionBtn"),
    appConnectionBanner: document.getElementById("appConnectionBanner"),
    appConnectionBar: document.getElementById("appConnectionBar"),
    appConnectionLabel: document.getElementById("appConnectionLabel"),
    appConnectionDetail: document.getElementById("appConnectionDetail"),
    appRetryConnectionBtn: document.getElementById("appRetryConnectionBtn"),

    // Auth Panels & Forms
    loginPanel: document.getElementById("loginPanel"),
    registerPanel: document.getElementById("registerPanel"),
    forgotPanel: document.getElementById("forgotPanel"),
    recoveryPanel: document.getElementById("recoveryPanel"),

    loginForm: document.getElementById("loginForm"),
    loginEmailInput: document.getElementById("loginEmailInput"),
    loginPasswordInput: document.getElementById("loginPasswordInput"),
    loginEmailError: document.getElementById("loginEmailError"),
    loginPasswordError: document.getElementById("loginPasswordError"),
    rememberSessionCheckbox: document.getElementById("rememberSessionCheckbox"),
    loginSubmitBtn: document.getElementById("loginSubmitBtn"),
    goForgotPasswordBtn: document.getElementById("goForgotPasswordBtn"),
    goRegisterBtn: document.getElementById("goRegisterBtn"),

    registerForm: document.getElementById("registerForm"),
    registerNameInput: document.getElementById("registerNameInput"),
    registerEmailInput: document.getElementById("registerEmailInput"),
    registerPasswordInput: document.getElementById("registerPasswordInput"),
    registerConfirmInput: document.getElementById("registerConfirmInput"),
    registerNameError: document.getElementById("registerNameError"),
    registerEmailError: document.getElementById("registerEmailError"),
    registerPasswordError: document.getElementById("registerPasswordError"),
    registerConfirmError: document.getElementById("registerConfirmError"),
    registerSubmitBtn: document.getElementById("registerSubmitBtn"),
    goLoginFromRegisterBtn: document.getElementById("goLoginFromRegisterBtn"),

    forgotForm: document.getElementById("forgotForm"),
    forgotEmailInput: document.getElementById("forgotEmailInput"),
    forgotEmailError: document.getElementById("forgotEmailError"),
    forgotSubmitBtn: document.getElementById("forgotSubmitBtn"),
    goLoginFromForgotBtn: document.getElementById("goLoginFromForgotBtn"),

    recoveryForm: document.getElementById("recoveryForm"),
    recoveryPasswordInput: document.getElementById("recoveryPasswordInput"),
    recoveryConfirmInput: document.getElementById("recoveryConfirmInput"),
    recoveryPasswordError: document.getElementById("recoveryPasswordError"),
    recoveryConfirmError: document.getElementById("recoveryConfirmError"),
    recoverySubmitBtn: document.getElementById("recoverySubmitBtn"),

    // Main App Chrome
    sidebar: document.getElementById("sidebar"),
    sidebarBackdrop: document.getElementById("sidebarBackdrop"),
    openSidebarBtn: document.getElementById("openSidebarBtn"),
    closeSidebarBtn: document.getElementById("closeSidebarBtn"),
    navItems: document.querySelectorAll(".nav-item"),
    navActiveBadge: document.getElementById("navActiveBadge"),
    navCompletedBadge: document.getElementById("navCompletedBadge"),
    sidebarStreakValue: document.getElementById("sidebarStreakValue"),
    sidebarUserAvatar: document.getElementById("sidebarUserAvatar"),
    sidebarUserName: document.getElementById("sidebarUserName"),
    sidebarUserEmail: document.getElementById("sidebarUserEmail"),
    sidebarLogoutBtn: document.getElementById("sidebarLogoutBtn"),
    themeToggleSidebar: document.getElementById("themeToggleSidebar"),
    themeToggleTopbar: document.getElementById("themeToggleTopbar"),
    themeToggleLabel: document.getElementById("themeToggleLabel"),
    pageTitle: document.getElementById("pageTitle"),
    pageSubtitle: document.getElementById("pageSubtitle"),
    syncStatusPill: document.getElementById("syncStatusPill"),
    syncStatusText: document.getElementById("syncStatusText"),
    todayDatePill: document.getElementById("todayDatePill"),
    sidebarCreateBtn: document.getElementById("sidebarCreateBtn"),
    topbarCreateBtn: document.getElementById("topbarCreateBtn"),
    mainContent: document.getElementById("mainContent"),

    // Challenge Modal
    challengeModal: document.getElementById("challengeModal"),
    modalTitle: document.getElementById("modalTitle"),
    closeModalBtn: document.getElementById("closeModalBtn"),
    cancelModalBtn: document.getElementById("cancelModalBtn"),
    challengeForm: document.getElementById("challengeForm"),
    challengeIdInput: document.getElementById("challengeIdInput"),
    challengeNameInput: document.getElementById("challengeNameInput"),
    challengeDescInput: document.getElementById("challengeDescInput"),
    startDateInput: document.getElementById("startDateInput"),
    endDateInput: document.getElementById("endDateInput"),
    durationInput: document.getElementById("durationInput"),
    categoryInput: document.getElementById("categoryInput"),
    imageUrlInput: document.getElementById("imageUrlInput"),
    imageFileInput: document.getElementById("imageFileInput"),
    iconPicker: document.getElementById("iconPicker"),
    uploadedImagePreview: document.getElementById("uploadedImagePreview"),
    uploadedImageTag: document.getElementById("uploadedImageTag"),
    removeImageBtn: document.getElementById("removeImageBtn"),
    saveChallengeBtn: document.getElementById("saveChallengeBtn"),
    nameError: document.getElementById("nameError"),
    startDateError: document.getElementById("startDateError"),
    endDateError: document.getElementById("endDateError"),
    imageError: document.getElementById("imageError"),
    challengeFormError: document.getElementById("challengeFormError"),

    // Daily Reflection Modal
    reflectionModal: document.getElementById("reflectionModal"),
    reflectionMetaBadges: document.getElementById("reflectionMetaBadges"),
    reflectionModalTitle: document.getElementById("reflectionModalTitle"),
    reflectionModalSubtitle: document.getElementById("reflectionModalSubtitle"),
    closeReflectionBtn: document.getElementById("closeReflectionBtn"),
    cancelReflectionBtn: document.getElementById("cancelReflectionBtn"),
    reflectionForm: document.getElementById("reflectionForm"),
    reflectionChallengeIdInput: document.getElementById("reflectionChallengeIdInput"),
    reflectionDayNumberInput: document.getElementById("reflectionDayNumberInput"),
    reflectionDateInput: document.getElementById("reflectionDateInput"),
    reflectionExperienceInput: document.getElementById("reflectionExperienceInput"),
    reflectionAccomplishmentsInput: document.getElementById("reflectionAccomplishmentsInput"),
    reflectionDifficultiesInput: document.getElementById("reflectionDifficultiesInput"),
    reflectionLessonsInput: document.getElementById("reflectionLessonsInput"),
    reflectionDifficultyPicker: document.getElementById("reflectionDifficultyPicker"),
    reflectionDifficultyCaption: document.getElementById("reflectionDifficultyCaption"),
    clearDifficultyBtn: document.getElementById("clearDifficultyBtn"),
    reflectionMoodPicker: document.getElementById("reflectionMoodPicker"),
    clearMoodBtn: document.getElementById("clearMoodBtn"),
    reflectionFormError: document.getElementById("reflectionFormError"),
    deleteReflectionModalBtn: document.getElementById("deleteReflectionModalBtn"),
    saveReflectionBtn: document.getElementById("saveReflectionBtn"),

    // Confirm Modal
    confirmModal: document.getElementById("confirmModal"),
    confirmTitle: document.getElementById("confirmTitle"),
    confirmMessage: document.getElementById("confirmMessage"),
    closeConfirmBtn: document.getElementById("closeConfirmBtn"),
    cancelConfirmBtn: document.getElementById("cancelConfirmBtn"),
    confirmActionBtn: document.getElementById("confirmActionBtn"),

    // Toast
    toastContainer: document.getElementById("toastContainer")
  };

  /* =========================================================
     Date Utilities (Local Timezone Safe)
     ========================================================= */

  function getTodayISO() {
    return formatDateISO(new Date());
  }

  function formatDateISO(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function parseDateISO(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  function addDaysISO(iso, offsetDays) {
    const dt = parseDateISO(iso);
    dt.setDate(dt.getDate() + offsetDays);
    return formatDateISO(dt);
  }

  function diffDaysInclusive(startISO, endISO) {
    const start = parseDateISO(startISO);
    const end = parseDateISO(endISO);
    return Math.round((end - start) / 86400000) + 1;
  }

  function formatDisplayDate(iso, withYear = true) {
    if (!iso || typeof iso !== "string") return "";
    const dt = parseDateISO(iso);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      ...(withYear ? { year: "numeric" } : {})
    });
  }

  function formatTimestamp(iso) {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit"
    });
  }

  /* =========================================================
     Formatting & Safety Utilities
     ========================================================= */

  function escapeHTML(str) {
    if (typeof str !== "string") return "";
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeImageSrc(src) {
    if (!src || typeof src !== "string") return "";
    const trimmed = src.trim();
    if (
      trimmed.startsWith("https://") ||
      trimmed.startsWith("http://") ||
      trimmed.startsWith("data:image/")
    ) {
      return trimmed;
    }
    return "";
  }

  function generateUuid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    // RFC 4122 v4 fallback
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
      const r = (Math.random() * 16) | 0;
      const v = ch === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function makeReflectionId(challengeId, dayNumber) {
    return `${challengeId}::day_${dayNumber}`;
  }

  /* =========================================================
     Theme & UI Feedback Helpers
     ========================================================= */

  function setThemeVisuals(theme) {
    const normalized = theme === "dark" ? "dark" : "light";
    state.theme = normalized;
    document.documentElement.setAttribute("data-theme", normalized);

    if (dom.themeToggleLabel) {
      dom.themeToggleLabel.textContent = normalized === "dark" ? "Light Mode" : "Dark Mode";
    }
    return normalized;
  }

  async function applyTheme(theme, persistToCloud = false) {
    const previousTheme = state.theme;
    const normalized = setThemeVisuals(theme);

    if (persistToCloud && supabaseClient && state.user) {
      const saved = await saveThemePreferenceToCloud(normalized);
      if (!saved) {
        setThemeVisuals(previousTheme);
        return false;
      }
    }
    return true;
  }

  async function toggleTheme() {
    const next = state.theme === "dark" ? "light" : "dark";
    await applyTheme(next, Boolean(state.user));
    if (state.user && state.currentView === "settings") {
      renderCurrentView();
    }
  }

  function withTimeout(promise, timeoutMs, operationLabel = "Cloud request") {
    let timerId = null;
    const timeoutPromise = new Promise((_, reject) => {
      timerId = setTimeout(() => {
        const err = new Error(
          `${operationLabel} timed out after ${Math.round(timeoutMs / 1000)}s. Please check your internet connection.`
        );
        err.name = "TimeoutError";
        err.code = "ETIMEDOUT";
        reject(err);
      }, timeoutMs);
    });

    return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
      if (timerId !== null) clearTimeout(timerId);
    });
  }

  async function checkCloudHealth(timeoutMs = NETWORK_TIMEOUT_MS) {
    const { supabaseUrl, supabaseAnonKey, hasValidConfig } = getSupabaseConfig();
    if (!hasValidConfig) {
      throw new Error(getSupabaseInitError());
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${supabaseUrl}/auth/v1/health`, {
        method: "GET",
        headers: {
          apikey: supabaseAnonKey
        },
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) {
        const err = new Error(`Stride Cloud health check failed (HTTP ${response.status}).`);
        err.status = response.status;
        throw err;
      }
      return true;
    } catch (err) {
      if (err && err.name === "AbortError") {
        const timeoutErr = new Error(
          `Stride Cloud health check timed out after ${Math.round(timeoutMs / 1000)}s.`
        );
        timeoutErr.name = "TimeoutError";
        timeoutErr.code = "ETIMEDOUT";
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function formatCloudErrorMessage(error, fallbackMessage = "Unable to reach Stride Cloud.") {
    if (!error) return fallbackMessage;
    const rawMsg = String(error.message || error.error_description || "");
    const msg = rawMsg.toLowerCase();
    const code = error.code;
    const status = error.status;

    if (error.name === "TimeoutError" || code === "ETIMEDOUT" || msg.includes("timed out")) {
      return rawMsg || "Connection to Stride Cloud timed out. Please check your network and retry.";
    }
    if (code === "42501" || msg.includes("permission denied")) {
      return "Database permission denied (42501). Ensure schema.sql GRANT privileges and RLS policies are applied.";
    }
    if (code === "PGRST205" || msg.includes("could not find the table")) {
      return "Database tables not found (PGRST205). Ensure schema.sql has been executed in Supabase SQL Editor.";
    }
    if (
      status === 401 ||
      code === "PGRST301" ||
      msg.includes("jwt expired") ||
      msg.includes("invalid jwt") ||
      msg.includes("refresh_token")
    ) {
      return "Your authentication session has expired. Please sign in again.";
    }
    if (msg.includes("failed to fetch") || msg.includes("networkerror") || msg.includes("load failed")) {
      return "Network error: unable to reach Stride Cloud. Check your internet connection and retry.";
    }
    return rawMsg || fallbackMessage;
  }

  function setSyncStatus(mode, text) {
    if (!dom.syncStatusPill || !dom.syncStatusText) return;
    dom.syncStatusPill.classList.remove("is-syncing", "is-retrying", "is-error");
    if (mode === "syncing") dom.syncStatusPill.classList.add("is-syncing");
    if (mode === "retrying") dom.syncStatusPill.classList.add("is-retrying");
    if (mode === "error") dom.syncStatusPill.classList.add("is-error");
    dom.syncStatusText.textContent = text;
  }

  function setConnectionState(nextState, detail = "") {
    const normalized = Object.values(CONNECTION_STATES).includes(nextState)
      ? nextState
      : CONNECTION_STATES.CONNECTING;
    state.connectionState = normalized;
    state.connectionError = normalized === CONNECTION_STATES.FAILED ? detail : "";

    const label = CONNECTION_STATE_LABELS[normalized];
    const isBusy =
      normalized === CONNECTION_STATES.CONNECTING ||
      normalized === CONNECTION_STATES.RETRYING;
    const isFailed = normalized === CONNECTION_STATES.FAILED;
    const isConnected = normalized === CONNECTION_STATES.CONNECTED;

    const applyBarState = (barEl, labelEl, detailEl, retryBtnEl) => {
      if (!barEl || !labelEl) return;
      barEl.classList.remove("is-connecting", "is-connected", "is-failed", "is-retrying");
      barEl.classList.add(`is-${normalized}`);
      labelEl.textContent = label;

      if (detailEl) {
        if (detail && !isConnected) {
          detailEl.textContent = detail;
          detailEl.hidden = false;
        } else {
          detailEl.textContent = "";
          detailEl.hidden = true;
        }
      }

      if (retryBtnEl) {
        retryBtnEl.hidden = !isFailed;
        retryBtnEl.disabled = isBusy;
      }
    };

    applyBarState(
      dom.authConnectionBar,
      dom.authConnectionLabel,
      dom.authConnectionDetail,
      dom.authRetryConnectionBtn
    );
    applyBarState(
      dom.appConnectionBar,
      dom.appConnectionLabel,
      dom.appConnectionDetail,
      dom.appRetryConnectionBtn
    );

    if (dom.appConnectionBanner) {
      dom.appConnectionBanner.hidden = isConnected;
    }

    if (normalized === CONNECTION_STATES.CONNECTING) {
      setSyncStatus("syncing", CONNECTION_STATE_LABELS.connecting);
    } else if (normalized === CONNECTION_STATES.RETRYING) {
      setSyncStatus("retrying", CONNECTION_STATE_LABELS.retrying);
    } else if (normalized === CONNECTION_STATES.FAILED) {
      setSyncStatus("error", CONNECTION_STATE_LABELS.failed);
    } else {
      setSyncStatus("synced", CONNECTION_STATE_LABELS.connected);
    }
  }

  function showToast(message) {
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.textContent = message;
    dom.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(6px)";
      toast.style.transition = "all 180ms ease";
      setTimeout(() => toast.remove(), 200);
    }, 2800);
  }

  function showAuthAlert(type, message) {
    if (!dom.authStatusBanner) return;
    if (!message) {
      dom.authStatusBanner.hidden = true;
      dom.authStatusBanner.textContent = "";
      dom.authStatusBanner.className = "auth-alert";
      return;
    }
    dom.authStatusBanner.textContent = message;
    dom.authStatusBanner.className = `auth-alert auth-alert-${type}`;
    dom.authStatusBanner.hidden = false;
  }

  async function handleCloudError(error, fallbackMessage) {
    // Ignore aborted requests caused by logout or account switching
    if (
      error &&
      error.abortReason === "session_reset"
    ) {
      return "";
    }
    if (
      error &&
      !error.isTimeout &&
      error.name === "AbortError" &&
      String(error.message || "").toLowerCase().includes("session_reset")
    ) {
      return "";
    }

    console.error(fallbackMessage, error);

    const msg = String((error && (error.message || error.error_description)) || "").toLowerCase();
    const code = error && error.code;
    const status = error && error.status;
    const detail = formatCloudErrorMessage(error, fallbackMessage);

    setConnectionState(CONNECTION_STATES.FAILED, detail);

    if (code === "42501" || msg.includes("permission denied")) {
      showToast(detail);
      return detail;
    }

    if (code === "PGRST205" || msg.includes("could not find the table")) {
      showToast(detail);
      return detail;
    }

    if (
      status === 401 ||
      code === "PGRST301" ||
      msg.includes("jwt expired") ||
      msg.includes("invalid jwt") ||
      msg.includes("refresh_token")
    ) {
      showToast("Your session has expired. Please sign in again.");
      await performLogout(false);
      showAuthAlert("warning", "Your session expired. Please log in again.");
      return "Your session has expired.";
    }

    showToast(detail);
    return detail;
  }

  /* =========================================================
     Auth Screen & Session Management
     ========================================================= */

  function resetPasswordVisibility() {
    if (!dom.authView) return;
    dom.authView.querySelectorAll("[data-toggle-password]").forEach((btn) => {
      const input = document.getElementById(btn.dataset.togglePassword);
      if (input) input.type = "password";
      btn.classList.remove("is-visible");
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", "Show password");
      btn.setAttribute("title", "Show password");
    });
  }

  function showAuthPanel(panelName) {
    showAuthAlert("", "");
    clearAuthFormErrors();
    resetPasswordVisibility();

    dom.loginPanel.hidden = panelName !== "login";
    dom.registerPanel.hidden = panelName !== "register";
    dom.forgotPanel.hidden = panelName !== "forgot";
    dom.recoveryPanel.hidden = panelName !== "recovery";
  }

  function clearAuthFormErrors() {
    [
      dom.loginEmailError,
      dom.loginPasswordError,
      dom.registerNameError,
      dom.registerEmailError,
      dom.registerPasswordError,
      dom.registerConfirmError,
      dom.forgotEmailError,
      dom.recoveryPasswordError,
      dom.recoveryConfirmError
    ].forEach((el) => {
      if (el) el.textContent = "";
    });

    [
      dom.loginEmailInput,
      dom.loginPasswordInput,
      dom.registerNameInput,
      dom.registerEmailInput,
      dom.registerPasswordInput,
      dom.registerConfirmInput,
      dom.forgotEmailInput,
      dom.recoveryPasswordInput,
      dom.recoveryConfirmInput
    ].forEach((el) => {
      if (el) el.classList.remove("invalid");
    });
  }

  function showAuthScreen(panel = "login") {
    if (dom.authLoadingOverlay) dom.authLoadingOverlay.hidden = true;
    dom.appShell.hidden = true;
    dom.authView.hidden = false;
    dom.authConfigBanner.hidden = getSupabaseConfig().hasValidConfig;
    showAuthPanel(panel);
  }

  function ensureAuthScreenVisible(defaultPanel = "login") {
    if (dom.authLoadingOverlay) dom.authLoadingOverlay.hidden = true;
    dom.appShell.hidden = true;
    dom.authConfigBanner.hidden = getSupabaseConfig().hasValidConfig;
    if (dom.authView.hidden) {
      dom.authView.hidden = false;
      showAuthPanel(defaultPanel);
    }
  }

  function showAppShell() {
    if (dom.authLoadingOverlay) dom.authLoadingOverlay.hidden = true;
    dom.authView.hidden = true;
    dom.appShell.hidden = false;
  }

  function abortActiveCloudRequests() {
    if (state.activeFetchController) {
      try {
        state.activeFetchController.abort("session_reset");
      } catch (err) {
        // Ignore abort cleanup error
      }
      state.activeFetchController = null;
    }
  }

  function clearUserStorageArtifacts() {
    localStorage.removeItem(AUTH_SESSION_FLAGS.SESSION_MODE);
    sessionStorage.removeItem(AUTH_SESSION_FLAGS.SESSION_ALIVE);
  }

  function resetAccountState(clearAuthForms = false) {
    // Invalidate any in-flight async requests and tear down Realtime immediately
    state.authGeneration += 1;
    abortActiveCloudRequests();
    unsubscribeRealtime();

    if (state.realtimeDebounceTimer) {
      clearTimeout(state.realtimeDebounceTimer);
      state.realtimeDebounceTimer = null;
    }

    state.user = null;
    state.session = null;
    state.profile = null;
    state.preferences = { theme: state.theme };
    state.isHydrated = false;
    state.isHydratingUserId = null;
    state.isLoadingCloud = false;
    state.cloudSyncError = null;
    state.isRecoveryMode = false;
    state.busyKeys.clear();
    state.challenges = [];
    state.reflections = [];
    state.selectedChallengeId = null;
    state.currentView = "dashboard";
    state.previousView = "dashboard";
    state.challengeFilter = "all";
    state.searchQuery = "";
    state.dayFilter = "all";
    state.selectedIcon = "🎯";
    state.uploadedImageData = "";
    state.confirmCallback = null;
    state.reflectionDraftDifficulty = 0;
    state.reflectionDraftMood = "";

    closeChallengeModal();
    closeReflectionModal();
    closeConfirmModal();
    closeMobileSidebar();

    if (dom.challengeForm) dom.challengeForm.reset();
    if (dom.reflectionForm) dom.reflectionForm.reset();
    if (dom.uploadedImageTag) dom.uploadedImageTag.src = "";
    if (dom.uploadedImagePreview) dom.uploadedImagePreview.hidden = true;
    if (dom.reflectionMetaBadges) dom.reflectionMetaBadges.innerHTML = "";

    if (clearAuthForms) {
      if (dom.loginForm) dom.loginForm.reset();
      if (dom.registerForm) dom.registerForm.reset();
      if (dom.forgotForm) dom.forgotForm.reset();
      if (dom.recoveryForm) dom.recoveryForm.reset();
      resetPasswordVisibility();
      clearAuthFormErrors();
    }

    if (dom.mainContent) dom.mainContent.innerHTML = "";
    if (dom.toastContainer) dom.toastContainer.innerHTML = "";
    if (dom.navActiveBadge) dom.navActiveBadge.textContent = "0";
    if (dom.navCompletedBadge) dom.navCompletedBadge.textContent = "0";
    if (dom.sidebarStreakValue) dom.sidebarStreakValue.textContent = "0 days";
    if (dom.sidebarUserName) dom.sidebarUserName.textContent = "User";
    if (dom.sidebarUserEmail) dom.sidebarUserEmail.textContent = "";
    if (dom.sidebarUserAvatar) dom.sidebarUserAvatar.textContent = "U";
    if (dom.pageTitle) dom.pageTitle.textContent = VIEW_META.dashboard.title;
    if (dom.pageSubtitle) dom.pageSubtitle.textContent = VIEW_META.dashboard.subtitle;

    dom.navItems.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === "dashboard");
    });
  }

  function updateUserProfileUI() {
    if (!state.user) return;
    const fullName =
      (state.profile && state.profile.full_name) ||
      (state.user.user_metadata && state.user.user_metadata.full_name) ||
      (state.user.email ? state.user.email.split("@")[0] : "User");

    const email = state.user.email || "";
    const initials = fullName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => (part[0] ? part[0].toUpperCase() : ""))
      .join("") || "U";

    if (dom.sidebarUserName) dom.sidebarUserName.textContent = fullName;
    if (dom.sidebarUserEmail) dom.sidebarUserEmail.textContent = email;
    if (dom.sidebarUserAvatar) dom.sidebarUserAvatar.textContent = initials;
  }

  async function handleAuthenticatedSession(session, isRetry = false) {
    if (!session || !session.user) {
      resetAccountState(true);
      showAuthScreen("login");
      return;
    }

    if (state.isRecoveryMode) {
      state.session = session;
      state.user = session.user;
      showAuthScreen("recovery");
      return;
    }

    const targetUserId = session.user.id;

    // Prevent duplicate fetches if this exact user is already hydrated or currently hydrating
    if (
      state.user &&
      state.user.id === targetUserId &&
      (state.isHydrated || state.isHydratingUserId === targetUserId)
    ) {
      state.session = session;
      state.user = session.user;
      updateUserProfileUI();
      return;
    }

    // Switching accounts or fresh login: clear every trace of previous user first
    resetAccountState(true);

    const myGeneration = state.authGeneration;
    state.session = session;
    state.user = session.user;
    state.isHydratingUserId = targetUserId;

    // Render the Challenge Tracker application shell immediately, independent of cloud sync
    showAppShell();
    updateUserProfileUI();
    renderCurrentView();

    subscribeRealtime(targetUserId, myGeneration);
    await loadUserCloudData(false, myGeneration, targetUserId, isRetry);

    if (
      myGeneration !== state.authGeneration ||
      !state.user ||
      state.user.id !== targetUserId
    ) {
      return;
    }

    state.isHydratingUserId = null;
  }

  function attachAuthListener(client) {
    if (!client || authListenerAttached) return;
    authListenerAttached = true;

    // Listen for auth lifecycle changes across tabs / password recovery
    client.auth.onAuthStateChange(async (event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        resetAccountState(true);
        state.isRecoveryMode = true;
        state.session = session;
        state.user = session ? session.user : null;
        showAuthScreen("recovery");
        setConnectionState(CONNECTION_STATES.CONNECTED);
        return;
      }

      if (event === "SIGNED_OUT") {
        if (!state.isLoggingOut) {
          clearUserStorageArtifacts();
          resetAccountState(true);
          showAuthScreen("login");
        }
        return;
      }

      if (event === "USER_UPDATED" && session && session.user) {
        if (state.user && state.user.id === session.user.id) {
          state.session = session;
          state.user = session.user;
          updateUserProfileUI();
        }
        return;
      }

      if ((event === "SIGNED_IN" || event === "TOKEN_REFRESHED") && session) {
        await handleAuthenticatedSession(session);
      }
    });
  }

  async function initAuth(isRetry = false) {
    if (connectionInitPromise) {
      return connectionInitPromise;
    }

    connectionInitPromise = (async () => {
      setConnectionState(
        isRetry ? CONNECTION_STATES.RETRYING : CONNECTION_STATES.CONNECTING,
        isRetry ? "Reconnecting to Stride Cloud..." : "Checking Stride Cloud connection..."
      );

      // Step 2 & 3: Load Supabase config and initialize singleton client (attempt CDN reload on retry if missing)
      const { hasValidConfig } = getSupabaseConfig();
      if (isRetry && hasValidConfig && !hasSupabaseSdk()) {
        await loadSupabaseSdkFallback();
      }

      const client = getSupabaseClient();
      if (!client) {
        const initErr = getSupabaseInitError();
        if (!state.user) {
          ensureAuthScreenVisible("login");
        }
        setConnectionState(CONNECTION_STATES.FAILED, initErr);
        return false;
      }

      // Attach auth listener once
      attachAuthListener(client);

      try {
        // Respect unchecked "Remember me" across browser restarts
        const sessionMode = localStorage.getItem(AUTH_SESSION_FLAGS.SESSION_MODE);
        const isTabAlive = sessionStorage.getItem(AUTH_SESSION_FLAGS.SESSION_ALIVE);
        if (sessionMode === "ephemeral" && !isTabAlive) {
          try {
            await withTimeout(
              client.auth.signOut({ scope: "local" }),
              4000,
              "Clearing expired session"
            );
          } catch (signOutErr) {
            console.warn("Ephemeral session cleanup warning:", signOutErr);
          }
          localStorage.removeItem(AUTH_SESSION_FLAGS.SESSION_MODE);
        }

        // Check URL hash/query for password recovery link
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
        const queryParams = new URLSearchParams(window.location.search);
        if (hashParams.get("type") === "recovery" || queryParams.get("type") === "recovery") {
          state.isRecoveryMode = true;
        }

        // Step 4: Check authentication status and verify Stride Cloud reachability with bounded timeouts
        const [healthOutcome, sessionOutcome] = await Promise.allSettled([
          checkCloudHealth(NETWORK_TIMEOUT_MS),
          withTimeout(
            client.auth.getSession(),
            NETWORK_TIMEOUT_MS,
            "Restoring authentication session"
          )
        ]);

        const sessionResult =
          sessionOutcome.status === "fulfilled" ? sessionOutcome.value : null;
        const sessionError =
          sessionOutcome.status === "rejected"
            ? sessionOutcome.reason
            : sessionResult && sessionResult.error;
        const session = sessionResult && sessionResult.data ? sessionResult.data.session : null;
        const healthError = healthOutcome.status === "rejected" ? healthOutcome.reason : null;

        if (sessionError) {
          console.error("Session restore error:", sessionError);
          const errDetail = formatCloudErrorMessage(
            sessionError,
            "Could not restore authentication session."
          );
          if (state.user) {
            // Keep app shell rendered if a cached session was pre-rendered
            setConnectionState(CONNECTION_STATES.FAILED, errDetail);
            renderCurrentView();
          } else {
            resetAccountState();
            ensureAuthScreenVisible("login");
            setConnectionState(CONNECTION_STATES.FAILED, errDetail);
            showAuthAlert("error", errDetail);
          }
          return false;
        }

        if (session) {
          if (sessionMode === "ephemeral") {
            sessionStorage.setItem(AUTH_SESSION_FLAGS.SESSION_ALIVE, "1");
          }

          if (healthError) {
            // Even if health check failed (offline), keep app shell visible and let loadUserCloudData/retry report failure
            await handleAuthenticatedSession(session, isRetry);
            return false;
          }

          await handleAuthenticatedSession(session, isRetry);
          return state.connectionState === CONNECTION_STATES.CONNECTED;
        }

        // No active session
        resetAccountState();
        ensureAuthScreenVisible("login");

        if (healthError) {
          const detail = formatCloudErrorMessage(
            healthError,
            "Unable to reach Stride Cloud authentication service."
          );
          setConnectionState(CONNECTION_STATES.FAILED, detail);
          return false;
        }

        setConnectionState(CONNECTION_STATES.CONNECTED);
        return true;
      } catch (err) {
        console.error("Auth initialization failed:", err);
        const detail = formatCloudErrorMessage(
          err,
          "Unable to reach authentication service. Check your connection."
        );
        if (!state.user) {
          resetAccountState();
          ensureAuthScreenVisible("login");
        }
        setConnectionState(CONNECTION_STATES.FAILED, detail);
        return false;
      }
    })();

    try {
      return await connectionInitPromise;
    } finally {
      connectionInitPromise = null;
    }
  }

  async function retryConnection() {
    if (
      state.connectionState === CONNECTION_STATES.RETRYING ||
      connectionInitPromise
    ) {
      return;
    }

    setConnectionState(
      CONNECTION_STATES.RETRYING,
      "Retrying connection to Stride Cloud..."
    );

    if (state.user && state.session && getSupabaseClient()) {
      const targetUserId = state.user.id;
      const myGen = state.authGeneration;
      if (!state.realtimeChannel) {
        subscribeRealtime(targetUserId, myGen);
      }
      const synced = await loadUserCloudData(false, myGen, targetUserId, true);
      if (synced) {
        showToast("Connected to Stride Cloud.");
      }
      return;
    }

    const ok = await initAuth(true);
    if (ok) {
      showToast("Connected to Stride Cloud.");
    }
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) {
      const msg = getSupabaseInitError() || "Please configure your Supabase URL and publishable key in config.js first.";
      showAuthAlert("warning", msg);
      setConnectionState(CONNECTION_STATES.FAILED, msg);
      return;
    }

    clearAuthFormErrors();
    showAuthAlert("", "");

    const email = dom.loginEmailInput.value.trim();
    const password = dom.loginPasswordInput.value;
    const rememberMe = dom.rememberSessionCheckbox.checked;

    let valid = true;
    if (!email || !isValidEmail(email)) {
      dom.loginEmailError.textContent = "Please enter a valid email address.";
      dom.loginEmailInput.classList.add("invalid");
      valid = false;
    }
    if (!password) {
      dom.loginPasswordError.textContent = "Please enter your password.";
      dom.loginPasswordInput.classList.add("invalid");
      valid = false;
    }
    if (!valid) return;

    dom.loginSubmitBtn.disabled = true;
    dom.loginSubmitBtn.textContent = "Signing in...";

    try {
      if (rememberMe) {
        localStorage.removeItem(AUTH_SESSION_FLAGS.SESSION_MODE);
        sessionStorage.removeItem(AUTH_SESSION_FLAGS.SESSION_ALIVE);
      } else {
        localStorage.setItem(AUTH_SESSION_FLAGS.SESSION_MODE, "ephemeral");
        sessionStorage.setItem(AUTH_SESSION_FLAGS.SESSION_ALIVE, "1");
      }

      const { data, error } = await withTimeout(
        client.auth.signInWithPassword({
          email,
          password
        }),
        NETWORK_TIMEOUT_MS,
        "Signing in"
      );

      if (error) {
        showAuthAlert("error", error.message || "Invalid email or password.");
        return;
      }

      if (data && data.session) {
        state.isRecoveryMode = false;
        await handleAuthenticatedSession(data.session);
      }
    } catch (err) {
      const detail = formatCloudErrorMessage(err, "Network error while signing in. Please try again.");
      showAuthAlert("error", detail);
      if (err && (err.name === "TimeoutError" || String(err.message || "").toLowerCase().includes("fetch"))) {
        setConnectionState(CONNECTION_STATES.FAILED, detail);
      }
    } finally {
      dom.loginSubmitBtn.disabled = false;
      dom.loginSubmitBtn.textContent = "Login";
    }
  }

  async function handleRegisterSubmit(e) {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) {
      const msg = getSupabaseInitError() || "Please configure your Supabase URL and publishable key in config.js first.";
      showAuthAlert("warning", msg);
      setConnectionState(CONNECTION_STATES.FAILED, msg);
      return;
    }

    clearAuthFormErrors();
    showAuthAlert("", "");

    const fullName = dom.registerNameInput.value.trim();
    const email = dom.registerEmailInput.value.trim();
    const password = dom.registerPasswordInput.value;
    const confirmPassword = dom.registerConfirmInput.value;

    let valid = true;
    if (!fullName || fullName.length < 2) {
      dom.registerNameError.textContent = "Please enter your full name (at least 2 characters).";
      dom.registerNameInput.classList.add("invalid");
      valid = false;
    }
    if (!email || !isValidEmail(email)) {
      dom.registerEmailError.textContent = "Please enter a valid email address.";
      dom.registerEmailInput.classList.add("invalid");
      valid = false;
    }
    if (!password || password.length < 6) {
      dom.registerPasswordError.textContent = "Password must be at least 6 characters.";
      dom.registerPasswordInput.classList.add("invalid");
      valid = false;
    }
    if (confirmPassword !== password) {
      dom.registerConfirmError.textContent = "Passwords do not match.";
      dom.registerConfirmInput.classList.add("invalid");
      valid = false;
    }
    if (!valid) return;

    dom.registerSubmitBtn.disabled = true;
    dom.registerSubmitBtn.textContent = "Creating Account...";

    try {
      const redirectTo = `${window.location.origin}${window.location.pathname}`;
      const { data, error } = await withTimeout(
        client.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName },
            emailRedirectTo: redirectTo
          }
        }),
        NETWORK_TIMEOUT_MS,
        "Creating account"
      );

      if (error) {
        showAuthAlert("error", error.message || "Unable to create account.");
        return;
      }

      if (data && data.session) {
        // Auto-confirmed: immediately signed in
        localStorage.removeItem(AUTH_SESSION_FLAGS.SESSION_MODE);
        await handleAuthenticatedSession(data.session);
        showToast("Welcome to Stride! Your cloud account is ready.");
      } else {
        // Email confirmation enabled in Supabase
        dom.registerForm.reset();
        showAuthPanel("login");
        showAuthAlert(
          "success",
          `Account created for ${email}. Please check your inbox to verify your email address, then log in.`
        );
      }
    } catch (err) {
      const detail = formatCloudErrorMessage(err, "Network error while creating account. Please try again.");
      showAuthAlert("error", detail);
    } finally {
      dom.registerSubmitBtn.disabled = false;
      dom.registerSubmitBtn.textContent = "Create Account";
    }
  }

  async function handleForgotSubmit(e) {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) {
      const msg = getSupabaseInitError() || "Please configure your Supabase URL and publishable key in config.js first.";
      showAuthAlert("warning", msg);
      setConnectionState(CONNECTION_STATES.FAILED, msg);
      return;
    }

    clearAuthFormErrors();
    showAuthAlert("", "");

    const email = dom.forgotEmailInput.value.trim();
    if (!email || !isValidEmail(email)) {
      dom.forgotEmailError.textContent = "Please enter a valid email address.";
      dom.forgotEmailInput.classList.add("invalid");
      return;
    }

    dom.forgotSubmitBtn.disabled = true;
    dom.forgotSubmitBtn.textContent = "Sending Reset Link...";

    try {
      const redirectTo = `${window.location.origin}${window.location.pathname}`;
      const { error } = await withTimeout(
        client.auth.resetPasswordForEmail(email, {
          redirectTo
        }),
        NETWORK_TIMEOUT_MS,
        "Sending password reset email"
      );

      if (error) {
        showAuthAlert("error", error.message || "Failed to send password reset email.");
        return;
      }

      dom.forgotForm.reset();
      showAuthAlert(
        "success",
        `If an account exists for ${email}, a password reset link has been sent. Open the link from your email to set a new password.`
      );
    } catch (err) {
      showAuthAlert("error", formatCloudErrorMessage(err, "Network error while sending reset link."));
    } finally {
      dom.forgotSubmitBtn.disabled = false;
      dom.forgotSubmitBtn.textContent = "Send Reset Link";
    }
  }

  async function handleRecoverySubmit(e) {
    e.preventDefault();
    const client = getSupabaseClient();
    if (!client) return;

    clearAuthFormErrors();
    showAuthAlert("", "");

    const newPassword = dom.recoveryPasswordInput.value;
    const confirmPassword = dom.recoveryConfirmInput.value;

    let valid = true;
    if (!newPassword || newPassword.length < 6) {
      dom.recoveryPasswordError.textContent = "Password must be at least 6 characters.";
      dom.recoveryPasswordInput.classList.add("invalid");
      valid = false;
    }
    if (confirmPassword !== newPassword) {
      dom.recoveryConfirmError.textContent = "Passwords do not match.";
      dom.recoveryConfirmInput.classList.add("invalid");
      valid = false;
    }
    if (!valid) return;

    dom.recoverySubmitBtn.disabled = true;
    dom.recoverySubmitBtn.textContent = "Updating Password...";

    try {
      const { data, error } = await withTimeout(
        client.auth.updateUser({
          password: newPassword
        }),
        NETWORK_TIMEOUT_MS,
        "Updating password"
      );

      if (error) {
        showAuthAlert("error", error.message || "Unable to update password.");
        return;
      }

      state.isRecoveryMode = false;
      if (window.location.hash) {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      }
      dom.recoveryForm.reset();

      const { data: sessionData } = await withTimeout(
        client.auth.getSession(),
        NETWORK_TIMEOUT_MS,
        "Restoring session"
      );
      if (sessionData && sessionData.session) {
        await handleAuthenticatedSession(sessionData.session);
        showToast("Password updated successfully!");
      } else if (data && data.user) {
        showAuthPanel("login");
        showAuthAlert("success", "Password updated. Please sign in with your new password.");
      }
    } catch (err) {
      showAuthAlert("error", formatCloudErrorMessage(err, "Network error while updating password."));
    } finally {
      dom.recoverySubmitBtn.disabled = false;
      dom.recoverySubmitBtn.textContent = "Update Password";
    }
  }

  async function performLogout(showNotice = true) {
    if (state.isLoggingOut) return;
    state.isLoggingOut = true;

    try {
      // 1. Immediately clear local session flags, in-memory state, DOM, and Realtime
      clearUserStorageArtifacts();
      resetAccountState(true);
      showAuthScreen("login");

      // 2. Sign out from Supabase Auth cleanly (never deletes cloud database records)
      const client = getSupabaseClient();
      if (client) {
        try {
          await withTimeout(client.auth.signOut(), 5000, "Signing out");
        } catch (err) {
          console.error("Logout signOut warning:", err);
          try {
            await withTimeout(client.auth.signOut({ scope: "local" }), 2000, "Local signOut");
          } catch (localErr) {
            console.error("Local signOut fallback warning:", localErr);
          }
        }
      }

      if (showNotice) {
        showToast("Logged out securely.");
      }
    } finally {
      state.isLoggingOut = false;
    }
  }

  /* =========================================================
     Cloud Data Mapping & Hydration (Supabase PostgreSQL)
     ========================================================= */

  function mapDbChallengeToClient(row, completedDates = []) {
    const startDate = row.start_date || getTodayISO();
    const endDate = row.end_date && row.end_date >= startDate ? row.end_date : startDate;
    return {
      id: row.id,
      name: String(row.challenge_name || "Untitled Challenge"),
      description: String(row.description || ""),
      startDate,
      endDate,
      duration: Number(row.duration) || diffDaysInclusive(startDate, endDate),
      category: String(row.category || "Personal Growth"),
      icon: String(row.icon || "🎯"),
      image: sanitizeImageSrc(row.image || ""),
      isPaused: Boolean(row.is_paused || row.status === "paused"),
      status: row.status || "active",
      completedDates: [...new Set(completedDates)].filter((d) => d >= startDate && d <= endDate).sort(),
      createdAt: row.created_at || new Date().toISOString(),
      updatedAt: row.updated_at || row.created_at || new Date().toISOString()
    };
  }

  function mapDbReflectionToClient(row) {
    const createdMs = new Date(row.created_at).getTime();
    const updatedMs = new Date(row.updated_at).getTime();
    const wasUpdated =
      row.updated_at && !Number.isNaN(createdMs) && !Number.isNaN(updatedMs) && updatedMs - createdMs > 1500;

    return {
      id: makeReflectionId(row.challenge_id, Number(row.day_number)),
      dbId: row.id,
      challengeId: row.challenge_id,
      dayNumber: Number(row.day_number),
      challengeDate: row.challenge_date,
      experience: String(row.experience || ""),
      accomplishments: String(row.accomplishments || ""),
      difficulties: String(row.difficulties || ""),
      lessonsLearned: String(row.lessons_learned || ""),
      difficultyRating: Number(row.difficulty_rating) || 0,
      mood: String(row.mood || ""),
      createdAt: row.created_at || new Date().toISOString(),
      updatedAt: wasUpdated ? row.updated_at : null
    };
  }

  function computeChallengeDbStatus({ startDate, endDate, isPaused, completedDates }) {
    const today = getTodayISO();
    const totalDays = diffDaysInclusive(startDate, endDate);
    const validCompleted = new Set(
      (completedDates || []).filter((d) => d >= startDate && d <= endDate && d <= today)
    );
    if (validCompleted.size >= totalDays) return "completed";
    if (isPaused) return "paused";
    if (startDate > today) return "upcoming";
    return "active";
  }

  async function loadUserCloudData(
    silent = false,
    expectedGen = state.authGeneration,
    expectedUserId = state.user ? state.user.id : null,
    isRetry = false
  ) {
    const client = getSupabaseClient();
    if (!client || !state.user || !expectedUserId) return false;
    if (expectedGen !== state.authGeneration || state.user.id !== expectedUserId) return false;

    abortActiveCloudRequests();
    const controller = new AbortController();
    let abortReason = null;
    state.activeFetchController = controller;

    const timeoutTimer = setTimeout(() => {
      abortReason = "timeout";
      try {
        controller.abort("timeout");
      } catch (err) {
        // Ignore abort error
      }
    }, CLOUD_SYNC_TIMEOUT_MS);

    const isStillValidSession = () =>
      expectedGen === state.authGeneration &&
      Boolean(state.user) &&
      state.user.id === expectedUserId &&
      abortReason !== "session_reset" &&
      controller.signal.reason !== "session_reset";

    if (!silent) {
      state.isLoadingCloud = true;
      state.cloudSyncError = null;
      setConnectionState(
        isRetry ? CONNECTION_STATES.RETRYING : CONNECTION_STATES.CONNECTING,
        isRetry
          ? "Retrying cloud data sync..."
          : "Loading your challenges and reflections from Stride Cloud..."
      );
      renderCurrentView();
    } else {
      setSyncStatus("syncing", "Syncing...");
    }

    try {
      const [profileRes, prefRes, challengesRes, completionsRes, reflectionsRes] =
        await Promise.all([
          client
            .from("profiles")
            .select("*")
            .eq("id", expectedUserId)
            .abortSignal(controller.signal)
            .maybeSingle(),
          client
            .from("user_preferences")
            .select("*")
            .eq("user_id", expectedUserId)
            .abortSignal(controller.signal)
            .maybeSingle(),
          client
            .from("challenges")
            .select("*")
            .eq("user_id", expectedUserId)
            .order("created_at", { ascending: false })
            .abortSignal(controller.signal),
          client
            .from("daily_completions")
            .select("*")
            .eq("user_id", expectedUserId)
            .eq("completion_status", true)
            .abortSignal(controller.signal),
          client
            .from("daily_reflections")
            .select("*")
            .eq("user_id", expectedUserId)
            .abortSignal(controller.signal)
        ]);

      // Discard stale response if user logged out or switched accounts mid-request
      if (!isStillValidSession()) return false;

      if (abortReason === "timeout") {
        const timeoutErr = new Error(
          `Cloud sync timed out after ${Math.round(CLOUD_SYNC_TIMEOUT_MS / 1000)}s.`
        );
        timeoutErr.name = "TimeoutError";
        timeoutErr.code = "ETIMEDOUT";
        timeoutErr.isTimeout = true;
        throw timeoutErr;
      }

      const firstError =
        profileRes.error ||
        prefRes.error ||
        challengesRes.error ||
        completionsRes.error ||
        reflectionsRes.error;

      if (firstError) {
        if (abortReason === "timeout" || controller.signal.aborted) {
          if (!isStillValidSession()) return false;
          if (abortReason === "timeout") {
            const timeoutErr = new Error(
              `Cloud sync timed out after ${Math.round(CLOUD_SYNC_TIMEOUT_MS / 1000)}s.`
            );
            timeoutErr.name = "TimeoutError";
            timeoutErr.code = "ETIMEDOUT";
            timeoutErr.isTimeout = true;
            throw timeoutErr;
          }
        }
        state.isLoadingCloud = false;
        const errMsg = await handleCloudError(firstError, "Failed to load your cloud data.");
        if (!isStillValidSession()) return false;
        state.cloudSyncError = errMsg || "Database sync failed.";
        setConnectionState(CONNECTION_STATES.FAILED, state.cloudSyncError);
        renderCurrentView();
        return false;
      }

      // Ensure profile exists (fallback if trigger didn't run on pre-existing user)
      if (!profileRes.data) {
        const fallbackName =
          (state.user.user_metadata && state.user.user_metadata.full_name) ||
          (state.user.email ? state.user.email.split("@")[0] : "User");
        const { data: createdProfile } = await client
          .from("profiles")
          .upsert({ id: expectedUserId, full_name: fallbackName }, { onConflict: "id" })
          .select("*")
          .abortSignal(controller.signal)
          .maybeSingle();
        if (!isStillValidSession()) return false;
        state.profile = createdProfile || { id: expectedUserId, full_name: fallbackName };
      } else if (profileRes.data.id === expectedUserId) {
        state.profile = profileRes.data;
      }

      if (prefRes.data && prefRes.data.user_id === expectedUserId) {
        state.preferences = prefRes.data;
        setThemeVisuals(prefRes.data.theme || "light");
      } else {
        await client
          .from("user_preferences")
          .upsert({ user_id: expectedUserId, theme: state.theme }, { onConflict: "user_id" })
          .abortSignal(controller.signal);
        if (!isStillValidSession()) return false;
        state.preferences = {
          user_id: expectedUserId,
          theme: state.theme
        };
      }

      if (!isStillValidSession()) return false;

      // Verify ownership and group completion dates by challenge_id
      const completionsByChallenge = new Map();
      (completionsRes.data || []).forEach((row) => {
        if (row.user_id !== expectedUserId) return;
        if (!completionsByChallenge.has(row.challenge_id)) {
          completionsByChallenge.set(row.challenge_id, []);
        }
        completionsByChallenge.get(row.challenge_id).push(row.challenge_date);
      });

      state.challenges = (challengesRes.data || [])
        .filter((row) => row.user_id === expectedUserId)
        .map((row) => mapDbChallengeToClient(row, completionsByChallenge.get(row.id) || []));

      // Verify ownership and deduplicate reflections by unique challenge_id + day_number
      const reflectionMap = new Map();
      (reflectionsRes.data || []).forEach((row) => {
        if (row.user_id !== expectedUserId) return;
        const mapped = mapDbReflectionToClient(row);
        reflectionMap.set(mapped.id, mapped);
      });
      state.reflections = Array.from(reflectionMap.values());

      state.isHydrated = true;
      state.isLoadingCloud = false;
      state.cloudSyncError = null;
      updateUserProfileUI();
      setConnectionState(CONNECTION_STATES.CONNECTED);

      const scrollY = window.scrollY;
      renderCurrentView();
      if (silent) {
        window.scrollTo(0, scrollY);
      }
      return true;
    } catch (err) {
      if (!isStillValidSession()) return false;
      state.isLoadingCloud = false;
      const effectiveErr =
        abortReason === "timeout"
          ? Object.assign(
              new Error(`Cloud sync timed out after ${Math.round(CLOUD_SYNC_TIMEOUT_MS / 1000)}s.`),
              { name: "TimeoutError", code: "ETIMEDOUT", isTimeout: true }
            )
          : err;
      const errMsg = await handleCloudError(effectiveErr, "Unable to connect to Stride Cloud.");
      if (!isStillValidSession()) return false;
      state.cloudSyncError = errMsg || "Unable to connect to Stride Cloud. Please check your connection.";
      setConnectionState(CONNECTION_STATES.FAILED, state.cloudSyncError);
      renderCurrentView();
      return false;
    } finally {
      clearTimeout(timeoutTimer);
      if (state.activeFetchController === controller) {
        state.activeFetchController = null;
      }
    }
  }

  function renderLoadingWorkspace() {
    if (!dom.mainContent) return;
    dom.mainContent.innerHTML = `
      <div class="card empty-state">
        <div class="spinner" aria-hidden="true"></div>
        <h3 class="empty-title">Loading your challenges</h3>
        <p class="empty-text">Syncing your latest challenges, daily check-ins, and reflections from the cloud...</p>
      </div>
    `;
  }

  function renderCloudConnectionError(message) {
    if (!dom.mainContent) return;
    dom.mainContent.innerHTML = `
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">⚠️</div>
        <h3 class="empty-title">Could not sync with Supabase</h3>
        <p class="empty-text">${escapeHTML(message || "Supabase is currently unavailable. No local fallback is used so your cloud data stays accurate.")}</p>
        <div class="empty-actions">
          <button class="btn btn-primary btn-sm" type="button" data-action="sync-now">Retry Connection</button>
        </div>
      </div>
    `;
  }

  async function saveThemePreferenceToCloud(theme) {
    const client = getSupabaseClient();
    if (!client || !state.user || !state.session) return false;
    const opGen = state.authGeneration;
    const opUserId = state.user.id;
    try {
      const { error } = await withTimeout(
        client
          .from("user_preferences")
          .upsert({ user_id: opUserId, theme }, { onConflict: "user_id" }),
        NETWORK_TIMEOUT_MS,
        "Saving theme preference"
      );
      if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return false;
      if (error) throw error;
      state.preferences = { ...state.preferences, theme };
      setConnectionState(CONNECTION_STATES.CONNECTED);
      return true;
    } catch (err) {
      if (opGen === state.authGeneration && state.user && state.user.id === opUserId) {
        await handleCloudError(err, "Could not save theme preference to cloud.");
      }
      return false;
    }
  }

  /* =========================================================
     Supabase Realtime Cross-Device Subscriptions
     ========================================================= */

  function subscribeRealtime(userId, expectedGen = state.authGeneration) {
    unsubscribeRealtime();
    if (!supabaseClient || !userId) return;

    const scheduleSilentSync = () => {
      if (expectedGen !== state.authGeneration || !state.user || state.user.id !== userId) {
        return;
      }
      if (state.realtimeDebounceTimer) {
        clearTimeout(state.realtimeDebounceTimer);
      }
      state.realtimeDebounceTimer = setTimeout(() => {
        if (expectedGen === state.authGeneration && state.user && state.user.id === userId) {
          loadUserCloudData(true, expectedGen, userId);
        }
      }, 280);
    };

    const channel = supabaseClient
      .channel(`stride-cloud-${userId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "challenges", filter: `user_id=eq.${userId}` },
        scheduleSilentSync
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "daily_completions", filter: `user_id=eq.${userId}` },
        scheduleSilentSync
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "daily_reflections", filter: `user_id=eq.${userId}` },
        scheduleSilentSync
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "user_preferences", filter: `user_id=eq.${userId}` },
        scheduleSilentSync
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "profiles", filter: `id=eq.${userId}` },
        scheduleSilentSync
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED" && state.isHydrated && !state.cloudSyncError) {
          setConnectionState(CONNECTION_STATES.CONNECTED);
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          if (state.connectionState === CONNECTION_STATES.CONNECTED) {
            setSyncStatus("retrying", CONNECTION_STATE_LABELS.retrying);
          }
        }
      });

    state.realtimeChannel = channel;
  }

  function unsubscribeRealtime() {
    if (state.realtimeChannel && supabaseClient) {
      supabaseClient.removeChannel(state.realtimeChannel);
      state.realtimeChannel = null;
    }
  }

  /* =========================================================
     Cloud JSON Backup Import (Supabase Direct, No LocalStorage)
     ========================================================= */

  async function importCloudBackupData(rawChallenges, rawReflections) {
    if (!supabaseClient || !state.user) return;
    if (state.busyKeys.has("importBackup")) return;

    const opGen = state.authGeneration;
    const userId = state.user.id;
    state.busyKeys.add("importBackup");
    setSyncStatus("syncing", "Importing JSON...");

    try {
      const existingCloudIds = new Set(state.challenges.map((c) => c.id));
      const idMap = new Map();
      const challengesToInsert = [];

      rawChallenges.forEach((rawCh) => {
        if (!rawCh || typeof rawCh !== "object") return;
        const oldId = String(rawCh.id || "");
        const targetId = UUID_REGEX.test(oldId) ? oldId : generateUuid();
        if (oldId) idMap.set(oldId, targetId);

        if (!existingCloudIds.has(targetId)) {
          const startDate = rawCh.startDate || getTodayISO();
          const endDate = rawCh.endDate && rawCh.endDate >= startDate ? rawCh.endDate : startDate;
          const duration = diffDaysInclusive(startDate, endDate);
          const completedDates = Array.isArray(rawCh.completedDates) ? rawCh.completedDates : [];
          const isPaused = Boolean(rawCh.isPaused);
          const status = computeChallengeDbStatus({
            startDate,
            endDate,
            isPaused,
            completedDates
          });

          challengesToInsert.push({
            id: targetId,
            user_id: userId,
            challenge_name: String(rawCh.name || "Untitled Challenge").slice(0, 120),
            description: String(rawCh.description || ""),
            start_date: startDate,
            end_date: endDate,
            duration,
            category: String(rawCh.category || "Personal Growth"),
            icon: String(rawCh.icon || "🎯"),
            image: sanitizeImageSrc(rawCh.image || ""),
            status,
            is_paused: isPaused,
            created_at: rawCh.createdAt || new Date().toISOString()
          });
        }
      });

      if (challengesToInsert.length > 0) {
        const { error: chError } = await supabaseClient
          .from("challenges")
          .upsert(challengesToInsert, { onConflict: "id", ignoreDuplicates: true });
        if (opGen !== state.authGeneration || !state.user || state.user.id !== userId) return;
        if (chError) throw chError;
      }

      const completionRows = [];
      const seenCompletionKeys = new Set();

      rawChallenges.forEach((rawCh) => {
        if (!rawCh || typeof rawCh !== "object") return;
        const oldId = String(rawCh.id || "");
        const mappedChallengeId = idMap.get(oldId) || (UUID_REGEX.test(oldId) ? oldId : null);
        if (!mappedChallengeId) return;

        const startDate = rawCh.startDate || getTodayISO();
        const endDate = rawCh.endDate && rawCh.endDate >= startDate ? rawCh.endDate : startDate;
        const dates = Array.isArray(rawCh.completedDates) ? rawCh.completedDates : [];

        dates.forEach((dateISO) => {
          if (typeof dateISO !== "string" || dateISO < startDate || dateISO > endDate) return;
          const dedupeKey = `${mappedChallengeId}::${dateISO}`;
          if (seenCompletionKeys.has(dedupeKey)) return;
          seenCompletionKeys.add(dedupeKey);

          completionRows.push({
            user_id: userId,
            challenge_id: mappedChallengeId,
            challenge_date: dateISO,
            day_number: diffDaysInclusive(startDate, dateISO),
            completion_status: true
          });
        });
      });

      if (completionRows.length > 0) {
        const { error: compError } = await supabaseClient
          .from("daily_completions")
          .upsert(completionRows, {
            onConflict: "user_id,challenge_id,challenge_date",
            ignoreDuplicates: true
          });
        if (opGen !== state.authGeneration || !state.user || state.user.id !== userId) return;
        if (compError) throw compError;
      }

      const validMoods = new Set(MOOD_OPTIONS.map((m) => m.emoji));
      const knownChallengeIds = new Set([
        ...existingCloudIds,
        ...challengesToInsert.map((c) => c.id)
      ]);
      const reflectionRows = [];
      const seenReflectionKeys = new Set();

      rawReflections.forEach((rawRef) => {
        if (!rawRef || typeof rawRef !== "object") return;
        const oldChId = String(rawRef.challengeId || "");
        const mappedChallengeId = idMap.get(oldChId) || (UUID_REGEX.test(oldChId) ? oldChId : null);
        const dayNumber = Number(rawRef.dayNumber);
        if (!mappedChallengeId || !knownChallengeIds.has(mappedChallengeId)) return;
        if (!Number.isInteger(dayNumber) || dayNumber < 1) return;

        const dedupeKey = `${mappedChallengeId}::${dayNumber}`;
        if (seenReflectionKeys.has(dedupeKey)) return;
        seenReflectionKeys.add(dedupeKey);

        const diffRating = Number(rawRef.difficultyRating);
        reflectionRows.push({
          user_id: userId,
          challenge_id: mappedChallengeId,
          day_number: dayNumber,
          challenge_date:
            typeof rawRef.challengeDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawRef.challengeDate)
              ? rawRef.challengeDate
              : getTodayISO(),
          experience: String(rawRef.experience || ""),
          accomplishments: String(rawRef.accomplishments || ""),
          difficulties: String(rawRef.difficulties || ""),
          lessons_learned: String(rawRef.lessonsLearned || ""),
          difficulty_rating:
            Number.isInteger(diffRating) && diffRating >= 1 && diffRating <= 5 ? diffRating : 0,
          mood: validMoods.has(rawRef.mood) ? rawRef.mood : ""
        });
      });

      if (reflectionRows.length > 0) {
        const { error: reflError } = await supabaseClient
          .from("daily_reflections")
          .upsert(reflectionRows, {
            onConflict: "user_id,challenge_id,day_number",
            ignoreDuplicates: true
          });
        if (opGen !== state.authGeneration || !state.user || state.user.id !== userId) return;
        if (reflError) throw reflError;
      }

      if (opGen !== state.authGeneration || !state.user || state.user.id !== userId) return;
      const synced = await loadUserCloudData(true, opGen, userId);
      if (opGen !== state.authGeneration || !state.user || state.user.id !== userId) return;
      if (synced) {
        showToast("JSON backup imported to your cloud account!");
      }
    } catch (err) {
      if (opGen !== state.authGeneration || !state.user || state.user.id !== userId) return;
      await handleCloudError(err, "Failed to import JSON backup to Supabase.");
    } finally {
      state.busyKeys.delete("importBackup");
    }
  }

  /* =========================================================
     Reflection Lookups & Statistics
     ========================================================= */

  function getReflectionForDay(challengeId, dayNumber) {
    const key = makeReflectionId(challengeId, dayNumber);
    return state.reflections.find((r) => r.id === key) || null;
  }

  function getReflectionsForChallenge(challenge, totalDays) {
    return state.reflections
      .filter(
        (r) =>
          r.challengeId === challenge.id && r.dayNumber >= 1 && r.dayNumber <= totalDays
      )
      .sort((a, b) => b.dayNumber - a.dayNumber);
  }

  function getChallengeReflectionStats(challenge, metrics) {
    const entries = getReflectionsForChallenge(challenge, metrics.totalDays);
    const totalReflections = entries.length;
    const reflectionPercentage =
      metrics.totalDays > 0 ? Math.round((totalReflections / metrics.totalDays) * 100) : 0;

    const ratedEntries = entries.filter((r) => r.difficultyRating >= 1 && r.difficultyRating <= 5);
    const avgDifficulty =
      ratedEntries.length > 0
        ? (
            ratedEntries.reduce((sum, r) => sum + r.difficultyRating, 0) /
            ratedEntries.length
          ).toFixed(1)
        : null;

    let mostRecentDate = null;
    if (entries.length > 0) {
      const sortedByDate = [...entries].sort((a, b) => {
        const dateA = a.challengeDate || addDaysISO(challenge.startDate, a.dayNumber - 1);
        const dateB = b.challengeDate || addDaysISO(challenge.startDate, b.dayNumber - 1);
        return dateB.localeCompare(dateA);
      });
      const top = sortedByDate[0];
      mostRecentDate =
        top.challengeDate || addDaysISO(challenge.startDate, top.dayNumber - 1);
    }

    return {
      entries,
      totalReflections,
      reflectionPercentage,
      avgDifficulty,
      ratedCount: ratedEntries.length,
      mostRecentDate
    };
  }

  /* =========================================================
     Challenge Metrics & Analytics Calculations
     ========================================================= */

  function getChallengeMetrics(challenge) {
    const today = getTodayISO();
    const totalDays = diffDaysInclusive(challenge.startDate, challenge.endDate);
    const completedSet = new Set(
      challenge.completedDates.filter(
        (d) => d >= challenge.startDate && d <= challenge.endDate && d <= today
      )
    );

    const completedCount = completedSet.size;
    const remainingCount = Math.max(0, totalDays - completedCount);
    const percentage = totalDays > 0 ? Math.round((completedCount / totalDays) * 100) : 0;

    let status = "active";
    if (completedCount >= totalDays) {
      status = "completed";
    } else if (challenge.isPaused) {
      status = "paused";
    } else if (challenge.startDate > today) {
      status = "upcoming";
    }

    let longestStreak = 0;
    let running = 0;
    for (let i = 0; i < totalDays; i++) {
      const dayISO = addDaysISO(challenge.startDate, i);
      if (dayISO > today) break;
      if (completedSet.has(dayISO)) {
        running += 1;
        if (running > longestStreak) longestStreak = running;
      } else {
        running = 0;
      }
    }

    let currentStreak = 0;
    if (status === "completed") {
      currentStreak = longestStreak;
    } else if (challenge.startDate <= today) {
      const yesterday = addDaysISO(today, -1);
      let cursor = null;

      if (today <= challenge.endDate) {
        cursor = completedSet.has(today) ? today : yesterday;
      } else if (challenge.endDate >= yesterday) {
        cursor = challenge.endDate;
      }

      while (cursor && cursor >= challenge.startDate && completedSet.has(cursor)) {
        currentStreak += 1;
        cursor = addDaysISO(cursor, -1);
      }
    }

    const isTodayInRange = today >= challenge.startDate && today <= challenge.endDate;
    const isTodayCompleted = isTodayInRange && completedSet.has(today);
    const currentDayNumber = isTodayInRange
      ? diffDaysInclusive(challenge.startDate, today)
      : null;

    return {
      totalDays,
      completedCount,
      remainingCount,
      percentage,
      status,
      currentStreak,
      longestStreak,
      completedSet,
      isTodayInRange,
      isTodayCompleted,
      currentDayNumber
    };
  }

  function getGlobalStats() {
    const today = getTodayISO();
    const yesterday = addDaysISO(today, -1);

    let activeChallenges = 0;
    let completedChallenges = 0;
    let upcomingChallenges = 0;
    let pausedChallenges = 0;
    let totalDaysAll = 0;
    let completedDaysAll = 0;

    const activeDateCounts = new Map();

    state.challenges.forEach((ch) => {
      const m = getChallengeMetrics(ch);
      if (m.status === "active") activeChallenges += 1;
      else if (m.status === "completed") completedChallenges += 1;
      else if (m.status === "upcoming") upcomingChallenges += 1;
      else if (m.status === "paused") pausedChallenges += 1;

      totalDaysAll += m.totalDays;
      completedDaysAll += m.completedCount;

      m.completedSet.forEach((dateISO) => {
        activeDateCounts.set(dateISO, (activeDateCounts.get(dateISO) || 0) + 1);
      });
    });

    const remainingDaysAll = Math.max(0, totalDaysAll - completedDaysAll);
    const overallProgress =
      totalDaysAll > 0 ? Math.round((completedDaysAll / totalDaysAll) * 100) : 0;

    let globalCurrentStreak = 0;
    let cursor = activeDateCounts.has(today)
      ? today
      : activeDateCounts.has(yesterday)
        ? yesterday
        : null;

    while (cursor && activeDateCounts.has(cursor)) {
      globalCurrentStreak += 1;
      cursor = addDaysISO(cursor, -1);
    }

    const sortedDates = Array.from(activeDateCounts.keys()).sort();
    let globalLongestStreak = 0;
    let run = 0;
    for (let i = 0; i < sortedDates.length; i++) {
      if (i === 0) {
        run = 1;
      } else {
        const expectedNext = addDaysISO(sortedDates[i - 1], 1);
        run = sortedDates[i] === expectedNext ? run + 1 : 1;
      }
      if (run > globalLongestStreak) globalLongestStreak = run;
    }

    const dailyHistory = [];
    for (let offset = -13; offset <= 0; offset++) {
      const dateISO = addDaysISO(today, offset);
      const dt = parseDateISO(dateISO);
      dailyHistory.push({
        dateISO,
        label: dt.toLocaleDateString(undefined, { month: "numeric", day: "numeric" }),
        count: activeDateCounts.get(dateISO) || 0
      });
    }

    return {
      totalChallenges: state.challenges.length,
      activeChallenges,
      completedChallenges,
      upcomingChallenges,
      pausedChallenges,
      totalDaysAll,
      completedDaysAll,
      remainingDaysAll,
      overallProgress,
      globalCurrentStreak,
      globalLongestStreak,
      dailyHistory
    };
  }

  /* =========================================================
     Reusable SVG / UI Helpers
     ========================================================= */

  function renderProgressRing(percentage, size = 96, strokeWidth = 8, fontSize = "1.1rem") {
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference - (percentage / 100) * circumference;
    const completeClass = percentage === 100 ? "complete" : "";

    return `
      <div class="ring-wrapper" style="width:${size}px;height:${size}px;">
        <svg class="ring-svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
          <circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${radius}" stroke-width="${strokeWidth}"></circle>
          <circle
            class="ring-progress ${completeClass}"
            cx="${size / 2}"
            cy="${size / 2}"
            r="${radius}"
            stroke-width="${strokeWidth}"
            stroke-dasharray="${circumference.toFixed(2)}"
            stroke-dashoffset="${offset.toFixed(2)}"
          ></circle>
        </svg>
        <span class="ring-label tabular-nums" style="font-size:${fontSize};">${percentage}%</span>
      </div>
    `;
  }

  function renderStatusBadge(status) {
    const labels = {
      active: "Active",
      completed: "Completed",
      upcoming: "Upcoming",
      paused: "Paused"
    };
    return `<span class="badge badge-${status}">${labels[status] || "Active"}</span>`;
  }

  function renderChallengeAvatar(challenge, className = "challenge-icon-box") {
    const safeImg = sanitizeImageSrc(challenge.image);
    if (safeImg) {
      return `<div class="${className}"><img src="${escapeHTML(safeImg)}" alt="${escapeHTML(challenge.name)}" /></div>`;
    }
    return `<div class="${className}" aria-hidden="true">${escapeHTML(challenge.icon || "🎯")}</div>`;
  }

  function renderStarSvg(className = "") {
    return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5l2.93 5.94 6.56.95-4.74 4.62 1.12 6.53L12 17.45l-5.87 3.09 1.12-6.53L2.51 9.39l6.56-.95L12 2.5z"></path></svg>`;
  }

  /* =========================================================
     Navigation & View Switching
     ========================================================= */

  function setView(viewName, challengeId = null) {
    if (viewName !== "detail") {
      state.previousView = viewName;
    }
    state.currentView = viewName;
    state.selectedChallengeId = challengeId;

    const navTarget = viewName === "detail" ? state.previousView : viewName;
    dom.navItems.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === navTarget);
    });

    closeMobileSidebar();
    renderCurrentView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openMobileSidebar() {
    dom.sidebar.classList.add("open");
    dom.sidebarBackdrop.classList.add("open");
  }

  function closeMobileSidebar() {
    dom.sidebar.classList.remove("open");
    dom.sidebarBackdrop.classList.remove("open");
  }

  function updateChromeStats() {
    const stats = getGlobalStats();
    dom.navActiveBadge.textContent = stats.activeChallenges;
    dom.navCompletedBadge.textContent = stats.completedChallenges;
    dom.sidebarStreakValue.textContent =
      stats.globalCurrentStreak === 1 ? "1 day" : `${stats.globalCurrentStreak} days`;
  }

  function renderCurrentView() {
    if (!state.user || dom.appShell.hidden || !dom.authView.hidden) return;

    updateChromeStats();

    const meta = VIEW_META[state.currentView] || VIEW_META.dashboard;
    dom.pageTitle.textContent = meta.title;
    dom.pageSubtitle.textContent = meta.subtitle;

    switch (state.currentView) {
      case "dashboard":
        renderDashboard();
        break;
      case "challenges":
        renderChallengesView();
        break;
      case "analytics":
        renderAnalyticsView();
        break;
      case "completed":
        renderCompletedView();
        break;
      case "settings":
        renderSettingsView();
        break;
      case "detail":
        renderDetailView();
        break;
      default:
        renderDashboard();
    }
  }

  /* =========================================================
     View 1: Dashboard
     ========================================================= */

  function renderDashboard() {
    const stats = getGlobalStats();
    const today = getTodayISO();

    const activeList = state.challenges
      .map((c) => ({ challenge: c, metrics: getChallengeMetrics(c) }))
      .filter((item) => item.metrics.status === "active");

    const recentChallenges = [...state.challenges]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 6);

    const todayHtml = activeList.length
      ? activeList
          .map(({ challenge, metrics }) => {
            const canCheckToday = metrics.isTodayInRange;
            const dayLabel = metrics.currentDayNumber
              ? `Day ${metrics.currentDayNumber} of ${metrics.totalDays}`
              : `Ended ${formatDisplayDate(challenge.endDate)} • Catch up available`;

            return `
              <div class="today-item ${metrics.isTodayCompleted ? "checked" : ""}">
                <div class="today-item-info">
                  ${renderChallengeAvatar(challenge, "today-item-icon")}
                  <div style="min-width:0;">
                    <div class="today-item-title">${escapeHTML(challenge.name)}</div>
                    <div class="today-item-meta">${dayLabel} • ${metrics.percentage}% complete</div>
                  </div>
                </div>
                <div class="today-item-actions">
                  ${
                    canCheckToday
                      ? `<button
                          class="btn btn-sm ${metrics.isTodayCompleted ? "btn-secondary" : "btn-primary"}"
                          type="button"
                          data-action="toggle-day"
                          data-id="${escapeHTML(challenge.id)}"
                          data-date="${today}"
                        >
                          ${metrics.isTodayCompleted ? "✓ Done Today" : "Mark Today"}
                        </button>`
                      : ""
                  }
                  <button
                    class="btn btn-sm btn-ghost"
                    type="button"
                    data-action="view-detail"
                    data-id="${escapeHTML(challenge.id)}"
                  >
                    Open
                  </button>
                </div>
              </div>
            `;
          })
          .join("")
      : `
        <div class="card empty-state" style="padding:2rem 1.25rem;">
          <div class="empty-icon" aria-hidden="true">✨</div>
          <h3 class="empty-title">No active challenges right now</h3>
          <p class="empty-text">Start a new challenge or resume a paused one to track daily habits here.</p>
          <button class="btn btn-primary btn-sm" type="button" data-action="open-create">+ Create Challenge</button>
        </div>
      `;

    const recentCardsHtml = recentChallenges.length
      ? `<div class="challenges-grid">${recentChallenges.map(renderChallengeCard).join("")}</div>`
      : renderEmptyChallengesCard();

    dom.mainContent.innerHTML = `
      <section class="stats-grid" aria-label="Key Statistics">
        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Total Challenges</span>
            <span class="stat-icon indigo" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
            </span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.totalChallenges}</span>
            <span class="stat-meta">${stats.upcomingChallenges} upcoming</span>
          </div>
        </div>

        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Active Challenges</span>
            <span class="stat-icon sky" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>
            </span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.activeChallenges}</span>
            <span class="stat-meta">${stats.pausedChallenges} paused</span>
          </div>
        </div>

        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Completed Challenges</span>
            <span class="stat-icon emerald" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
            </span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.completedChallenges}</span>
            <span class="stat-meta">100% finished</span>
          </div>
        </div>

        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Overall Progress</span>
            <span class="stat-icon amber" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V10"></path><path d="M18 20V4"></path><path d="M6 20v-4"></path></svg>
            </span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.overallProgress}%</span>
            <span class="stat-meta">${stats.completedDaysAll}/${stats.totalDaysAll} days</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${stats.overallProgress === 100 ? "complete" : ""}" style="width:${stats.overallProgress}%"></div>
          </div>
        </div>
      </section>

      <section class="dashboard-split">
        <div>
          <div class="section-header">
            <div>
              <h2 class="section-title">Today's Check-In</h2>
              <p class="section-subtitle">Quickly log today's progress across your active challenges.</p>
            </div>
            <button class="btn btn-ghost btn-sm" type="button" data-action="go-challenges">View All →</button>
          </div>
          <div class="today-list">${todayHtml}</div>
        </div>

        <div class="card overview-card">
          <div class="section-header" style="margin-bottom:0;">
            <div>
              <h2 class="section-title">Momentum Summary</h2>
              <p class="section-subtitle">Your consistency at a glance</p>
            </div>
            <button class="btn btn-ghost btn-sm" type="button" data-action="go-analytics">Analytics →</button>
          </div>

          <div class="overview-ring-row">
            ${renderProgressRing(stats.overallProgress, 96, 9, "1.15rem")}
            <div>
              <div style="font-weight:700;font-size:1rem;">${stats.completedDaysAll} Days Completed</div>
              <div style="font-size:0.84rem;color:var(--text-muted);margin-top:0.2rem;">
                ${stats.remainingDaysAll} remaining days across ${stats.totalChallenges} challenge${stats.totalChallenges === 1 ? "" : "s"}.
              </div>
            </div>
          </div>

          <div class="overview-metrics">
            <div class="mini-metric">
              <div class="mini-metric-label">Current Streak</div>
              <div class="mini-metric-val tabular-nums">🔥 ${stats.globalCurrentStreak}d</div>
            </div>
            <div class="mini-metric">
              <div class="mini-metric-label">Longest Streak</div>
              <div class="mini-metric-val tabular-nums">🏆 ${stats.globalLongestStreak}d</div>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div class="section-header">
          <div>
            <h2 class="section-title">Your Challenges</h2>
            <p class="section-subtitle">Click View Details on any card to open its daily checklist and reflections.</p>
          </div>
          <button class="btn btn-secondary btn-sm" type="button" data-action="open-create">+ Create Challenge</button>
        </div>
        ${recentCardsHtml}
      </section>
    `;
  }

  /* =========================================================
     View 2: My Challenges
     ========================================================= */

  function renderChallengesView() {
    const filters = [
      { key: "all", label: "All" },
      { key: "active", label: "Active" },
      { key: "upcoming", label: "Upcoming" },
      { key: "paused", label: "Paused" },
      { key: "completed", label: "Completed" }
    ];

    const query = state.searchQuery.trim().toLowerCase();
    const filtered = state.challenges.filter((ch) => {
      const m = getChallengeMetrics(ch);
      const matchesFilter = state.challengeFilter === "all" || m.status === state.challengeFilter;
      const matchesSearch =
        !query ||
        ch.name.toLowerCase().includes(query) ||
        ch.category.toLowerCase().includes(query) ||
        ch.description.toLowerCase().includes(query);
      return matchesFilter && matchesSearch;
    });

    const filterPillsHtml = filters
      .map(
        (f) => `
          <button
            type="button"
            class="filter-pill ${state.challengeFilter === f.key ? "active" : ""}"
            data-action="set-filter"
            data-filter="${f.key}"
          >
            ${f.label}
          </button>
        `
      )
      .join("");

    let contentHtml = "";
    if (state.challenges.length === 0) {
      contentHtml = renderEmptyChallengesCard();
    } else if (filtered.length === 0) {
      contentHtml = `
        <div class="card empty-state">
          <div class="empty-icon" aria-hidden="true">🔍</div>
          <h3 class="empty-title">No matching challenges</h3>
          <p class="empty-text">Try switching the status filter or clearing your search query.</p>
          <button class="btn btn-secondary btn-sm" type="button" data-action="reset-filters">Reset Filters</button>
        </div>
      `;
    } else {
      contentHtml = `<div class="challenges-grid">${filtered.map(renderChallengeCard).join("")}</div>`;
    }

    dom.mainContent.innerHTML = `
      <div class="toolbar">
        <div class="filter-pills" role="group" aria-label="Filter challenges by status">
          ${filterPillsHtml}
        </div>
        <div class="search-box">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
          <input
            id="challengeSearchInput"
            type="search"
            class="search-input"
            placeholder="Search challenges..."
            value="${escapeHTML(state.searchQuery)}"
            aria-label="Search challenges"
          />
        </div>
      </div>

      ${contentHtml}
    `;

    const searchEl = document.getElementById("challengeSearchInput");
    if (searchEl) {
      searchEl.addEventListener("input", (e) => {
        state.searchQuery = e.target.value;
        const pos = e.target.selectionStart;
        renderChallengesView();
        const restored = document.getElementById("challengeSearchInput");
        if (restored) {
          restored.focus();
          restored.setSelectionRange(pos, pos);
        }
      });
    }
  }

  function renderChallengeCard(challenge) {
    const m = getChallengeMetrics(challenge);
    const safeCover = sanitizeImageSrc(challenge.image);
    const isCompleted = m.status === "completed";

    return `
      <article class="card challenge-card">
        ${
          safeCover
            ? `<div class="challenge-cover"><img src="${escapeHTML(safeCover)}" alt="${escapeHTML(challenge.name)} cover" /></div>`
            : ""
        }
        <div class="challenge-card-body">
          <div class="challenge-card-header">
            <div class="challenge-identity">
              ${safeCover ? "" : renderChallengeAvatar(challenge)}
              <div style="min-width:0;">
                <h3 class="challenge-title">${escapeHTML(challenge.name)}</h3>
                <div class="challenge-badges">
                  <span class="badge badge-category">${escapeHTML(challenge.category)}</span>
                  ${renderStatusBadge(m.status)}
                </div>
              </div>
            </div>
          </div>

          ${
            challenge.description
              ? `<p class="challenge-desc">${escapeHTML(challenge.description)}</p>`
              : ""
          }

          <div class="challenge-dates">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
              <line x1="16" y1="2" x2="16" y2="6"></line>
              <line x1="8" y1="2" x2="8" y2="6"></line>
              <line x1="3" y1="10" x2="21" y2="10"></line>
            </svg>
            <span>${formatDisplayDate(challenge.startDate)} – ${formatDisplayDate(challenge.endDate)}</span>
          </div>

          <div class="challenge-progress-block">
            <div class="challenge-progress-meta">
              <span class="challenge-progress-days tabular-nums">${m.completedCount} / ${m.totalDays} days</span>
              <span class="challenge-progress-pct tabular-nums">${m.percentage}%</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${isCompleted ? "complete" : ""}" style="width:${m.percentage}%"></div>
            </div>
          </div>
        </div>

        <div class="challenge-card-footer">
          <button
            class="btn btn-secondary btn-sm"
            type="button"
            data-action="view-detail"
            data-id="${escapeHTML(challenge.id)}"
          >
            View Details
          </button>
          <div class="card-icon-actions">
            ${
              !isCompleted
                ? `<button
                    class="icon-btn icon-btn-subtle"
                    type="button"
                    data-action="toggle-pause"
                    data-id="${escapeHTML(challenge.id)}"
                    title="${challenge.isPaused ? "Resume challenge" : "Pause challenge"}"
                    aria-label="${challenge.isPaused ? "Resume challenge" : "Pause challenge"}"
                  >
                    ${
                      challenge.isPaused
                        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`
                        : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`
                    }
                  </button>`
                : ""
            }
            <button
              class="icon-btn icon-btn-subtle"
              type="button"
              data-action="edit-challenge"
              data-id="${escapeHTML(challenge.id)}"
              title="Edit challenge"
              aria-label="Edit challenge"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
            </button>
            <button
              class="icon-btn icon-btn-subtle icon-btn-danger"
              type="button"
              data-action="delete-challenge"
              data-id="${escapeHTML(challenge.id)}"
              title="Delete challenge"
              aria-label="Delete challenge"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </div>
      </article>
    `;
  }

  function renderEmptyChallengesCard() {
    return `
      <div class="card empty-state">
        <div class="empty-icon" aria-hidden="true">🚀</div>
        <h3 class="empty-title">No challenges yet</h3>
        <p class="empty-text">Create your first personal challenge — like 30 Days of Coding or 21 Days of Reading — and sync it across all your devices.</p>
        <div class="empty-actions">
          <button class="btn btn-primary" type="button" data-action="open-create">+ Create Challenge</button>
        </div>
      </div>
    `;
  }

  /* =========================================================
     View 3: Daily Challenge Tracking & Daily Reflection
     ========================================================= */

  function renderDetailView() {
    const challenge = state.challenges.find((c) => c.id === state.selectedChallengeId);
    if (!challenge) {
      setView("challenges");
      return;
    }

    const m = getChallengeMetrics(challenge);
    const reflStats = getChallengeReflectionStats(challenge, m);
    const today = getTodayISO();

    const dayItems = [];
    for (let i = 0; i < m.totalDays; i++) {
      const dayNumber = i + 1;
      const dateISO = addDaysISO(challenge.startDate, i);
      const isCompleted = m.completedSet.has(dateISO);
      const isToday = dateISO === today;
      const isFuture = dateISO > today;
      const reflection = getReflectionForDay(challenge.id, dayNumber);
      const hasReflection = Boolean(reflection);

      if (state.dayFilter === "incomplete" && isCompleted) continue;
      if (state.dayFilter === "completed" && !isCompleted) continue;

      const tileClasses = [
        "day-tile",
        isCompleted ? "is-completed" : "",
        isToday ? "is-today" : "",
        isFuture ? "is-future" : "",
        hasReflection ? "has-reflection" : ""
      ]
        .filter(Boolean)
        .join(" ");

      dayItems.push(`
        <div class="${tileClasses}">
          <button
            type="button"
            class="day-tile-main"
            data-action="open-reflection"
            data-id="${escapeHTML(challenge.id)}"
            data-day="${dayNumber}"
            data-date="${dateISO}"
            ${isFuture ? "disabled" : ""}
            title="${
              isFuture
                ? `Locked until ${formatDisplayDate(dateISO)}`
                : hasReflection
                  ? `View or edit Day ${dayNumber} reflection`
                  : `Add reflection for Day ${dayNumber}`
            }"
          >
            <div class="day-tile-text">
              <span class="day-tile-num tabular-nums">
                Day ${dayNumber}
                ${isToday ? '<span class="today-tag">Today</span>' : ""}
              </span>
              <span class="day-tile-date">${formatDisplayDate(dateISO, false)}</span>
            </div>
            ${
              !isFuture
                ? hasReflection
                  ? `<span class="day-reflection-pill">${reflection.mood ? escapeHTML(reflection.mood) : "📝"} Reflection</span>`
                  : `<span class="day-reflection-add">📝 Reflect</span>`
                : ""
            }
          </button>

          <button
            type="button"
            class="day-checkbox-btn"
            data-action="toggle-day"
            data-id="${escapeHTML(challenge.id)}"
            data-date="${dateISO}"
            ${isFuture ? "disabled" : ""}
            aria-pressed="${isCompleted}"
            aria-label="${
              isFuture
                ? `Day ${dayNumber} locked until ${formatDisplayDate(dateISO)}`
                : isCompleted
                  ? `Undo Day ${dayNumber} completion`
                  : `Mark Day ${dayNumber} as completed`
            }"
            title="${
              isFuture
                ? `Locked until ${formatDisplayDate(dateISO)}`
                : isCompleted
                  ? `Click to undo Day ${dayNumber}`
                  : `Click to complete Day ${dayNumber}`
            }"
          >
            <span class="day-checkbox" aria-hidden="true">
              ${
                isFuture
                  ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`
                  : isCompleted
                    ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`
                    : ""
              }
            </span>
          </button>
        </div>
      `);
    }

    const reflectionHistoryHtml = reflStats.entries.length
      ? `<div class="reflection-history-list">${reflStats.entries
          .map((entry) => renderReflectionHistoryCard(challenge, entry, m.completedSet))
          .join("")}</div>`
      : `
        <div class="empty-state" style="padding:2rem 1rem;">
          <div class="empty-icon" aria-hidden="true">📓</div>
          <h4 class="empty-title">No reflections written yet</h4>
          <p class="empty-text">Click any unlocked day above to write your first Daily Reflection for this challenge.</p>
        </div>
      `;

    dom.mainContent.innerHTML = `
      <section class="card detail-header-card">
        <div class="detail-top-bar">
          <button class="btn btn-secondary btn-sm" type="button" data-action="back-from-detail">
            ← Back
          </button>
          <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;">
            ${
              m.status !== "completed"
                ? `<button class="btn btn-secondary btn-sm" type="button" data-action="toggle-pause" data-id="${escapeHTML(challenge.id)}">
                    ${challenge.isPaused ? "▶ Resume" : "⏸ Pause"}
                  </button>`
                : ""
            }
            <button class="btn btn-secondary btn-sm" type="button" data-action="edit-challenge" data-id="${escapeHTML(challenge.id)}">
              Edit
            </button>
            <button class="btn btn-danger-soft btn-sm" type="button" data-action="delete-challenge" data-id="${escapeHTML(challenge.id)}">
              Delete
            </button>
          </div>
        </div>

        <div class="detail-hero">
          <div class="detail-hero-main">
            ${renderChallengeAvatar(challenge, "detail-icon-lg")}
            <div>
              <div class="challenge-badges" style="margin-top:0;margin-bottom:0.45rem;">
                <span class="badge badge-category">${escapeHTML(challenge.category)}</span>
                ${renderStatusBadge(m.status)}
                <span class="badge badge-category">${m.totalDays} Days</span>
              </div>
              <h2 class="detail-title">${escapeHTML(challenge.name)}</h2>
              ${
                challenge.description
                  ? `<p class="detail-description">${escapeHTML(challenge.description)}</p>`
                  : ""
              }
              <div class="challenge-dates" style="margin-top:0.65rem;">
                <span>${formatDisplayDate(challenge.startDate)} – ${formatDisplayDate(challenge.endDate)}</span>
              </div>
            </div>
          </div>

          ${renderProgressRing(m.percentage, 92, 8, "1.1rem")}
        </div>

        ${
          challenge.isPaused && m.status !== "completed"
            ? `
              <div class="paused-banner">
                <span>This challenge is currently paused. Resume it whenever you're ready to continue.</span>
                <button class="btn btn-primary btn-sm" type="button" data-action="toggle-pause" data-id="${escapeHTML(challenge.id)}">Resume Challenge</button>
              </div>
            `
            : ""
        }

        <div class="progress-track progress-track-lg">
          <div class="progress-fill ${m.percentage === 100 ? "complete" : ""}" style="width:${m.percentage}%"></div>
        </div>

        <div class="detail-stats-row">
          <div class="detail-stat-box">
            <div class="detail-stat-label">Completed Days</div>
            <div class="detail-stat-value tabular-nums">${m.completedCount}</div>
          </div>
          <div class="detail-stat-box">
            <div class="detail-stat-label">Remaining Days</div>
            <div class="detail-stat-value tabular-nums">${m.remainingCount}</div>
          </div>
          <div class="detail-stat-box">
            <div class="detail-stat-label">Current Streak</div>
            <div class="detail-stat-value tabular-nums">🔥 ${m.currentStreak}d</div>
          </div>
          <div class="detail-stat-box">
            <div class="detail-stat-label">Longest Streak</div>
            <div class="detail-stat-value tabular-nums">🏆 ${m.longestStreak}d</div>
          </div>
        </div>
      </section>

      <section class="card daily-tracker-card">
        <div class="tracker-toolbar">
          <div>
            <h3 class="section-title">Daily Check-In (${m.completedCount}/${m.totalDays})</h3>
            <p class="section-subtitle">Click a day to open its Daily Reflection, or use the checkbox to mark completion.</p>
          </div>
          <div class="filter-pills">
            <button type="button" class="filter-pill ${state.dayFilter === "all" ? "active" : ""}" data-action="set-day-filter" data-filter="all">All Days</button>
            <button type="button" class="filter-pill ${state.dayFilter === "incomplete" ? "active" : ""}" data-action="set-day-filter" data-filter="incomplete">Incomplete</button>
            <button type="button" class="filter-pill ${state.dayFilter === "completed" ? "active" : ""}" data-action="set-day-filter" data-filter="completed">Completed</button>
          </div>
        </div>

        <div class="tracker-legend" style="margin-bottom:1rem;">
          <span class="legend-item"><span class="legend-dot done"></span> Completed</span>
          <span class="legend-item"><span class="legend-dot today"></span> Today</span>
          <span class="legend-item"><span class="legend-dot reflection"></span> Reflection Written</span>
          <span class="legend-item"><span class="legend-dot missed"></span> Available</span>
          <span class="legend-item"><span class="legend-dot locked"></span> Locked (Future)</span>
        </div>

        ${
          dayItems.length
            ? `<div class="days-grid">${dayItems.join("")}</div>`
            : `<div class="empty-state" style="padding:2rem 1rem;"><p class="empty-text">No days match this filter.</p></div>`
        }
      </section>

      <section class="card reflection-section-card" aria-label="Reflection Statistics and History">
        <div class="section-header" style="margin-bottom:0;">
          <div>
            <h3 class="section-title">Reflection History</h3>
            <p class="section-subtitle">Journal entries and reflection insights for this challenge, newest day first.</p>
          </div>
        </div>

        <div class="reflection-stats-grid">
          <div class="detail-stat-box">
            <div class="detail-stat-label">Total Reflections</div>
            <div class="detail-stat-value tabular-nums">${reflStats.totalReflections}</div>
          </div>
          <div class="detail-stat-box">
            <div class="detail-stat-label">Days Completed</div>
            <div class="detail-stat-value tabular-nums">${m.completedCount} / ${m.totalDays}</div>
          </div>
          <div class="detail-stat-box">
            <div class="detail-stat-label">Reflection Rate</div>
            <div class="detail-stat-value tabular-nums">${reflStats.reflectionPercentage}%</div>
          </div>
          <div class="detail-stat-box">
            <div class="detail-stat-label">Avg Difficulty</div>
            <div class="detail-stat-value tabular-nums">${reflStats.avgDifficulty ? `${reflStats.avgDifficulty} / 5` : "—"}</div>
          </div>
          <div class="detail-stat-box">
            <div class="detail-stat-label">Most Recent Reflection</div>
            <div class="detail-stat-value" style="font-size:1.02rem;line-height:1.4;">${reflStats.mostRecentDate ? formatDisplayDate(reflStats.mostRecentDate) : "None yet"}</div>
          </div>
        </div>

        ${reflectionHistoryHtml}
      </section>
    `;
  }

  function renderReflectionHistoryCard(challenge, entry, completedSet) {
    const entryDate =
      entry.challengeDate || addDaysISO(challenge.startDate, entry.dayNumber - 1);
    const isDayCompleted = completedSet.has(entryDate);

    const previewSource =
      entry.experience ||
      entry.accomplishments ||
      entry.lessonsLearned ||
      entry.difficulties ||
      "";
    const previewText =
      previewSource.length > 180 ? `${previewSource.slice(0, 177)}...` : previewSource;

    const filledTags = [];
    if (entry.experience) filledTags.push("Experience");
    if (entry.accomplishments) filledTags.push("Accomplishments");
    if (entry.difficulties) filledTags.push("Challenges");
    if (entry.lessonsLearned) filledTags.push("Lessons");

    const diffStarsHtml =
      entry.difficultyRating > 0
        ? `<span class="rating-stars-display" title="Difficulty: ${entry.difficultyRating}/5 (${DIFFICULTY_LABELS[entry.difficultyRating]})">
            ${[1, 2, 3, 4, 5]
              .map((n) => renderStarSvg(`rating-star-icon ${n <= entry.difficultyRating ? "filled" : ""}`))
              .join("")}
            <span class="rating-pill tabular-nums">Diff ${entry.difficultyRating}/5</span>
          </span>`
        : "";

    return `
      <article class="reflection-entry-card">
        <div class="reflection-entry-top">
          <div class="reflection-entry-meta">
            <span class="reflection-entry-day tabular-nums">Day ${entry.dayNumber}</span>
            <span class="reflection-entry-date">${formatDisplayDate(entryDate)}</span>
            <span class="badge ${isDayCompleted ? "badge-completed" : "badge-category"}">
              ${isDayCompleted ? "✓ Completed" : "Not Completed"}
            </span>
            ${
              entry.mood
                ? `<span class="reflection-mood-badge" title="Mood">${escapeHTML(entry.mood)}</span>`
                : ""
            }
            ${diffStarsHtml}
          </div>

          <div class="entry-card-actions">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-action="open-reflection"
              data-id="${escapeHTML(challenge.id)}"
              data-day="${entry.dayNumber}"
              data-date="${entryDate}"
            >
              View / Edit
            </button>
            <button
              type="button"
              class="icon-btn icon-btn-subtle icon-btn-danger"
              data-action="delete-reflection"
              data-id="${escapeHTML(challenge.id)}"
              data-day="${entry.dayNumber}"
              title="Delete reflection"
              aria-label="Delete Day ${entry.dayNumber} reflection"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </div>

        ${
          previewText
            ? `<p class="reflection-entry-preview">${escapeHTML(previewText)}</p>`
            : `<p class="reflection-entry-preview" style="color:var(--text-muted);font-style:italic;">Mood / difficulty logged with no written notes.</p>`
        }

        ${
          filledTags.length
            ? `<div class="reflection-entry-snippets">${filledTags
                .map((t) => `<span class="reflection-snippet-tag">${t}</span>`)
                .join("")}</div>`
            : ""
        }

        <div class="reflection-entry-footer">
          <span>Saved ${escapeHTML(formatTimestamp(entry.createdAt))}</span>
          ${
            entry.updatedAt
              ? `<span class="entry-edited-badge">Updated ${escapeHTML(formatTimestamp(entry.updatedAt))}</span>`
              : ""
          }
        </div>
      </article>
    `;
  }

  /* =========================================================
     View 4: Progress Analytics
     ========================================================= */

  function renderAnalyticsView() {
    const stats = getGlobalStats();

    if (state.challenges.length === 0) {
      dom.mainContent.innerHTML = renderEmptyChallengesCard();
      return;
    }

    const maxHistory = Math.max(1, ...stats.dailyHistory.map((d) => d.count));
    const doneRatio =
      stats.totalDaysAll > 0 ? Math.round((stats.completedDaysAll / stats.totalDaysAll) * 100) : 0;

    const historyBarsHtml = stats.dailyHistory
      .map((day) => {
        const heightPct = Math.round((day.count / maxHistory) * 100);
        return `
          <div class="history-bar-col" title="${formatDisplayDate(day.dateISO)}: ${day.count} check-in${day.count === 1 ? "" : "s"}">
            <div class="history-bar-wrap">
              <div class="history-bar-fill ${day.count > 0 ? "has-activity" : ""}" style="height:${heightPct}%"></div>
            </div>
            <span class="history-bar-label">${day.label}</span>
          </div>
        `;
      })
      .join("");

    const challengeProgressHtml = state.challenges
      .map((ch) => {
        const m = getChallengeMetrics(ch);
        return `
          <div class="analytics-challenge-row">
            <div class="analytics-challenge-top">
              <span style="font-weight:600;">${escapeHTML(ch.icon)} ${escapeHTML(ch.name)}</span>
              <span class="tabular-nums" style="color:var(--text-muted);">${m.completedCount}/${m.totalDays} days (${m.percentage}%)</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${m.percentage === 100 ? "complete" : ""}" style="width:${m.percentage}%"></div>
            </div>
          </div>
        `;
      })
      .join("");

    dom.mainContent.innerHTML = `
      <section class="stats-grid">
        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Overall Completion</span>
            <span class="stat-icon indigo" aria-hidden="true">📊</span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.overallProgress}%</span>
            <span class="stat-meta">${stats.totalChallenges} challenges</span>
          </div>
        </div>

        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Completed Days</span>
            <span class="stat-icon emerald" aria-hidden="true">✓</span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.completedDaysAll}</span>
            <span class="stat-meta">of ${stats.totalDaysAll} total</span>
          </div>
        </div>

        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Current Streak</span>
            <span class="stat-icon amber" aria-hidden="true">🔥</span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.globalCurrentStreak}d</span>
            <span class="stat-meta">consecutive days</span>
          </div>
        </div>

        <div class="card stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Longest Streak</span>
            <span class="stat-icon sky" aria-hidden="true">🏆</span>
          </div>
          <div class="stat-value-row">
            <span class="stat-value tabular-nums">${stats.globalLongestStreak}d</span>
            <span class="stat-meta">personal best</span>
          </div>
        </div>
      </section>

      <section class="analytics-grid">
        <div class="card analytics-card">
          <div>
            <h2 class="section-title">Overall Progress</h2>
            <p class="section-subtitle">Completed vs remaining days across all challenges</p>
          </div>
          <div class="overview-ring-row">
            ${renderProgressRing(stats.overallProgress, 112, 10, "1.3rem")}
            <div style="flex:1;display:flex;flex-direction:column;gap:0.75rem;">
              <div class="split-bar" aria-label="Completed versus remaining days">
                <div class="split-bar-done" style="width:${doneRatio}%"></div>
                <div class="split-bar-remaining" style="width:${100 - doneRatio}%"></div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:0.84rem;">
                <span><strong class="tabular-nums">${stats.completedDaysAll}</strong> completed</span>
                <span><strong class="tabular-nums">${stats.remainingDaysAll}</strong> remaining</span>
              </div>
            </div>
          </div>
        </div>

        <div class="card analytics-card">
          <div>
            <h2 class="section-title">Daily Completion History</h2>
            <p class="section-subtitle">Check-ins logged over the past 14 days</p>
          </div>
          <div class="history-chart" aria-label="14 day completion history chart">
            ${historyBarsHtml}
          </div>
        </div>

        <div class="card analytics-card analytics-card-full">
          <div>
            <h2 class="section-title">Individual Challenge Progress</h2>
            <p class="section-subtitle">Completion rate for every challenge in your tracker</p>
          </div>
          <div class="analytics-challenge-list">
            ${challengeProgressHtml}
          </div>
        </div>
      </section>
    `;
  }

  /* =========================================================
     View 5: Completed Challenges
     ========================================================= */

  function renderCompletedView() {
    const completed = state.challenges.filter(
      (ch) => getChallengeMetrics(ch).status === "completed"
    );

    if (completed.length === 0) {
      dom.mainContent.innerHTML = `
        <div class="card empty-state">
          <div class="empty-icon" aria-hidden="true">🏆</div>
          <h3 class="empty-title">No completed challenges yet</h3>
          <p class="empty-text">Keep checking off your daily milestones. Once you complete 100% of a challenge's days, it will appear here.</p>
          <button class="btn btn-primary" type="button" data-action="go-challenges">Go to My Challenges</button>
        </div>
      `;
      return;
    }

    dom.mainContent.innerHTML = `
      <div class="section-header">
        <div>
          <h2 class="section-title">${completed.length} Completed Challenge${completed.length === 1 ? "" : "s"}</h2>
          <p class="section-subtitle">Every challenge completed 100% of its planned days.</p>
        </div>
      </div>
      <div class="challenges-grid">
        ${completed.map(renderChallengeCard).join("")}
      </div>
    `;
  }

  /* =========================================================
     View 6: Settings
     ========================================================= */

  function renderSettingsView() {
    const fullName =
      (state.profile && state.profile.full_name) ||
      (state.user && state.user.user_metadata && state.user.user_metadata.full_name) ||
      "User";
    const email = (state.user && state.user.email) || "";

    dom.mainContent.innerHTML = `
      <section class="settings-list">
        <div class="card settings-card">
          <div class="settings-info">
            <h3>Cloud Account</h3>
            <p>Signed in as <strong>${escapeHTML(fullName)}</strong> (${escapeHTML(email)}). Your challenges and reflections sync automatically across devices.</p>
          </div>
          <div class="settings-actions">
            <button class="btn btn-secondary btn-sm" type="button" data-action="sync-now">Sync Now</button>
            <button class="btn btn-danger-soft btn-sm" type="button" data-action="logout">Logout</button>
          </div>
        </div>

        <div class="card settings-card">
          <div class="settings-info">
            <h3>Appearance</h3>
            <p>Switch between Light and Dark mode. Your preference is saved to your cloud profile.</p>
          </div>
          <div class="settings-actions">
            <button class="btn ${state.theme === "light" ? "btn-primary" : "btn-secondary"} btn-sm" type="button" data-action="set-theme" data-theme="light">
              ☀️ Light Mode
            </button>
            <button class="btn ${state.theme === "dark" ? "btn-primary" : "btn-secondary"} btn-sm" type="button" data-action="set-theme" data-theme="dark">
              🌙 Dark Mode
            </button>
          </div>
        </div>

        <div class="card settings-card">
          <div class="settings-info">
            <h3>Backup & Restore</h3>
            <p>Export your cloud challenges and daily reflections as JSON, or import a JSON backup into your account.</p>
          </div>
          <div class="settings-actions">
            <button class="btn btn-secondary btn-sm" type="button" data-action="export-data">Export JSON</button>
            <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
              Import JSON
              <input id="importJsonInput" type="file" accept="application/json,.json" hidden />
            </label>
          </div>
        </div>

        <div class="card settings-card">
          <div class="settings-info">
            <h3>Reset Cloud Account Data</h3>
            <p>Permanently remove all challenges, completions, and reflections from your cloud account.</p>
          </div>
          <div class="settings-actions">
            <button class="btn btn-danger-soft btn-sm" type="button" data-action="clear-all">Clear Cloud Data</button>
          </div>
        </div>
      </section>
    `;

    const importInput = document.getElementById("importJsonInput");
    if (importInput) {
      importInput.addEventListener("change", handleImportData);
    }
  }

  /* =========================================================
     Create / Edit Challenge Modal Logic (Supabase Cloud)
     ========================================================= */

  function renderIconPicker() {
    dom.iconPicker.innerHTML = ICON_OPTIONS.map(
      (icon) => `
        <button
          type="button"
          class="icon-option ${state.selectedIcon === icon ? "selected" : ""}"
          data-icon="${icon}"
          role="radio"
          aria-checked="${state.selectedIcon === icon}"
          aria-label="Select ${icon} icon"
        >
          ${icon}
        </button>
      `
    ).join("");
  }

  function clearFormErrors() {
    dom.nameError.textContent = "";
    dom.startDateError.textContent = "";
    dom.endDateError.textContent = "";
    dom.imageError.textContent = "";
    if (dom.challengeFormError) dom.challengeFormError.textContent = "";
    dom.challengeNameInput.classList.remove("invalid");
    dom.startDateInput.classList.remove("invalid");
    dom.endDateInput.classList.remove("invalid");
    dom.imageUrlInput.classList.remove("invalid");
  }

  function updateCalculatedDuration() {
    const start = dom.startDateInput.value;
    const end = dom.endDateInput.value;
    if (!start || !end) {
      dom.durationInput.value = "";
      return;
    }
    const days = diffDaysInclusive(start, end);
    dom.durationInput.value = days > 0 ? days : "";
  }

  function openChallengeModal(challenge = null) {
    clearFormErrors();
    const today = getTodayISO();

    if (challenge) {
      dom.modalTitle.textContent = "Edit Challenge";
      dom.saveChallengeBtn.textContent = "Save Changes";
      dom.challengeIdInput.value = challenge.id;
      dom.challengeNameInput.value = challenge.name;
      dom.challengeDescInput.value = challenge.description;
      dom.startDateInput.value = challenge.startDate;
      dom.endDateInput.value = challenge.endDate;
      dom.categoryInput.value = challenge.category;
      state.selectedIcon = challenge.icon || "🎯";

      if (challenge.image && challenge.image.startsWith("data:image/")) {
        state.uploadedImageData = challenge.image;
        dom.imageUrlInput.value = "";
        dom.uploadedImageTag.src = challenge.image;
        dom.uploadedImagePreview.hidden = false;
      } else {
        state.uploadedImageData = "";
        dom.imageUrlInput.value = challenge.image || "";
        dom.uploadedImagePreview.hidden = true;
      }
    } else {
      dom.modalTitle.textContent = "Create New Challenge";
      dom.saveChallengeBtn.textContent = "Create Challenge";
      dom.challengeIdInput.value = "";
      dom.challengeNameInput.value = "";
      dom.challengeDescInput.value = "";
      dom.startDateInput.value = today;
      dom.endDateInput.value = addDaysISO(today, 29);
      dom.categoryInput.value = "Learning";
      dom.imageUrlInput.value = "";
      state.selectedIcon = "🎯";
      state.uploadedImageData = "";
      dom.uploadedImagePreview.hidden = true;
    }

    updateCalculatedDuration();
    renderIconPicker();
    dom.challengeModal.hidden = false;
    setTimeout(() => dom.challengeNameInput.focus(), 40);
  }

  function closeChallengeModal() {
    if (dom.challengeModal) dom.challengeModal.hidden = true;
  }

  async function handleChallengeSubmit(e) {
    e.preventDefault();
    if (!supabaseClient || !state.user) return;
    if (state.busyKeys.has("saveChallenge")) return;

    clearFormErrors();

    const id = dom.challengeIdInput.value.trim();
    const name = dom.challengeNameInput.value.trim();
    const description = dom.challengeDescInput.value.trim();
    const startDate = dom.startDateInput.value;
    const endDate = dom.endDateInput.value;
    const category = dom.categoryInput.value;
    const imageUrl = dom.imageUrlInput.value.trim();

    let isValid = true;

    if (!name || name.length < 2) {
      dom.nameError.textContent = "Please enter a challenge name (at least 2 characters).";
      dom.challengeNameInput.classList.add("invalid");
      isValid = false;
    }

    if (!startDate) {
      dom.startDateError.textContent = "Start date is required.";
      dom.startDateInput.classList.add("invalid");
      isValid = false;
    }

    if (!endDate) {
      dom.endDateError.textContent = "End date is required.";
      dom.endDateInput.classList.add("invalid");
      isValid = false;
    } else if (startDate && endDate < startDate) {
      dom.endDateError.textContent = "End date cannot be earlier than start date.";
      dom.endDateInput.classList.add("invalid");
      isValid = false;
    } else if (startDate && diffDaysInclusive(startDate, endDate) > 1095) {
      dom.endDateError.textContent = "Duration cannot exceed 1,095 days (3 years).";
      dom.endDateInput.classList.add("invalid");
      isValid = false;
    }

    if (imageUrl && !sanitizeImageSrc(imageUrl)) {
      dom.imageError.textContent = "Enter a valid http:// or https:// image URL.";
      dom.imageUrlInput.classList.add("invalid");
      isValid = false;
    }

    if (!isValid) return;

    const finalImage = state.uploadedImageData || sanitizeImageSrc(imageUrl);
    const duration = diffDaysInclusive(startDate, endDate);

    const opGen = state.authGeneration;
    const opUserId = state.user.id;
    state.busyKeys.add("saveChallenge");
    dom.saveChallengeBtn.disabled = true;
    dom.saveChallengeBtn.textContent = id ? "Saving..." : "Creating...";
    setSyncStatus("syncing", "Saving...");

    try {
      if (id) {
        const existing = state.challenges.find((c) => c.id === id);
        const existingDates = existing ? existing.completedDates : [];
        const filteredDates = existingDates.filter((d) => d >= startDate && d <= endDate);
        const isPaused = existing ? existing.isPaused : false;
        const status = computeChallengeDbStatus({
          startDate,
          endDate,
          isPaused,
          completedDates: filteredDates
        });

        const { data, error } = await withTimeout(
          supabaseClient
            .from("challenges")
            .update({
              challenge_name: name,
              description,
              start_date: startDate,
              end_date: endDate,
              duration,
              category,
              icon: state.selectedIcon,
              image: finalImage,
              status,
              is_paused: isPaused
            })
            .eq("id", id)
            .eq("user_id", opUserId)
            .select("*")
            .single(),
          NETWORK_TIMEOUT_MS,
          "Updating challenge"
        );

        if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
        if (error) throw error;

        // Clean up any completions that now fall outside the edited date range
        if (existing && filteredDates.length !== existingDates.length) {
          const { error: trimError } = await withTimeout(
            supabaseClient
              .from("daily_completions")
              .delete()
              .eq("user_id", opUserId)
              .eq("challenge_id", id)
              .or(`challenge_date.lt.${startDate},challenge_date.gt.${endDate}`),
            NETWORK_TIMEOUT_MS,
            "Cleaning up trimmed dates"
          );
          if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
          if (trimError) throw trimError;
        }

        if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;

        const updatedClient = mapDbChallengeToClient(data, filteredDates);
        const idx = state.challenges.findIndex((c) => c.id === id);
        if (idx !== -1) state.challenges[idx] = updatedClient;

        setConnectionState(CONNECTION_STATES.CONNECTED);
        closeChallengeModal();
        renderCurrentView();
        showToast("Challenge updated in cloud.");
      } else {
        const status = computeChallengeDbStatus({
          startDate,
          endDate,
          isPaused: false,
          completedDates: []
        });

        const { data, error } = await withTimeout(
          supabaseClient
            .from("challenges")
            .insert({
              user_id: opUserId,
              challenge_name: name,
              description,
              start_date: startDate,
              end_date: endDate,
              duration,
              category,
              icon: state.selectedIcon,
              image: finalImage,
              status,
              is_paused: false
            })
            .select("*")
            .single(),
          NETWORK_TIMEOUT_MS,
          "Creating challenge"
        );

        if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
        if (error) throw error;

        const createdClient = mapDbChallengeToClient(data, []);
        state.challenges.unshift(createdClient);

        setConnectionState(CONNECTION_STATES.CONNECTED);
        closeChallengeModal();
        setView("detail", createdClient.id);
        showToast("Challenge created and synced to cloud!");
      }
    } catch (err) {
      if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
      const errMsg = await handleCloudError(err, "Failed to save challenge.");
      if (dom.challengeFormError && errMsg) {
        dom.challengeFormError.textContent = errMsg;
      }
    } finally {
      state.busyKeys.delete("saveChallenge");
      dom.saveChallengeBtn.disabled = false;
      dom.saveChallengeBtn.textContent = id ? "Save Changes" : "Create Challenge";
    }
  }

  function handleImageUpload(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      showToast("Please select a valid image file.");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxWidth = 480;
        const scale = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
        state.uploadedImageData = dataUrl;
        dom.imageUrlInput.value = "";
        dom.uploadedImageTag.src = dataUrl;
        dom.uploadedImagePreview.hidden = false;
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /* =========================================================
     Daily Reflection Modal Logic (Supabase Cloud)
     ========================================================= */

  function ensureDifficultyPickerButtons() {
    if (!dom.reflectionDifficultyPicker) return [];
    const existing = Array.from(
      dom.reflectionDifficultyPicker.querySelectorAll("[data-difficulty]")
    );
    if (existing.length === 5) return existing;

    dom.reflectionDifficultyPicker.innerHTML = [1, 2, 3, 4, 5]
      .map(
        (val) => `
          <button
            type="button"
            class="star-btn"
            data-difficulty="${val}"
            role="radio"
            aria-checked="false"
            aria-label="Difficulty ${val} out of 5 (${DIFFICULTY_LABELS[val]})"
            title="${val}/5 — ${DIFFICULTY_LABELS[val]}"
          >
            ${renderStarSvg()}
          </button>
        `
      )
      .join("");

    return Array.from(dom.reflectionDifficultyPicker.querySelectorAll("[data-difficulty]"));
  }

  function renderReflectionDifficultyPicker(hoverRating = 0) {
    const selected = Number(state.reflectionDraftDifficulty) || 0;
    const preview = hoverRating || selected;
    const buttons = ensureDifficultyPickerButtons();

    // Update classes and ARIA attributes in-place so hover/active never detaches clicked buttons
    buttons.forEach((btn) => {
      const val = Number(btn.dataset.difficulty);
      const isActive = val <= selected;
      const isHovered = hoverRating > 0 && val <= hoverRating;
      btn.classList.toggle("is-active", isActive);
      btn.classList.toggle("is-hovered", isHovered);
      btn.setAttribute("aria-checked", String(selected === val));
    });

    if (dom.reflectionDifficultyCaption) {
      dom.reflectionDifficultyCaption.textContent = preview
        ? `${preview}/5 — ${DIFFICULTY_LABELS[preview]}`
        : "Optional";
    }
    if (dom.clearDifficultyBtn) {
      dom.clearDifficultyBtn.hidden = selected === 0;
    }
  }

  function renderReflectionMoodPicker() {
    const selectedMood = state.reflectionDraftMood;
    dom.reflectionMoodPicker.innerHTML = MOOD_OPTIONS.map(
      (opt) => `
        <button
          type="button"
          class="mood-btn ${selectedMood === opt.emoji ? "selected" : ""}"
          data-mood="${opt.emoji}"
          role="radio"
          aria-checked="${selectedMood === opt.emoji}"
          aria-label="Mood: ${opt.label}"
          title="${opt.label}"
        >
          ${opt.emoji}
        </button>
      `
    ).join("");

    dom.clearMoodBtn.hidden = !selectedMood;
  }

  function openReflectionModal(challengeId, dayNumber, dateISO) {
    const today = getTodayISO();
    if (dateISO > today) {
      showToast("Future days cannot be reflected on before their date.");
      return;
    }

    const challenge = state.challenges.find((c) => c.id === challengeId);
    if (!challenge) return;

    const existing = getReflectionForDay(challengeId, dayNumber);
    const isCompleted = challenge.completedDates.includes(dateISO);

    dom.reflectionFormError.textContent = "";
    dom.reflectionChallengeIdInput.value = challengeId;
    dom.reflectionDayNumberInput.value = String(dayNumber);
    dom.reflectionDateInput.value = dateISO;

    dom.reflectionMetaBadges.innerHTML = `
      <span class="badge badge-category">${escapeHTML(challenge.name)}</span>
      <span class="badge badge-active">Day ${dayNumber}</span>
      <span class="badge ${isCompleted ? "badge-completed" : "badge-category"}">
        ${isCompleted ? "✓ Day Completed" : "Day Incomplete"}
      </span>
    `;
    dom.reflectionModalTitle.textContent = "Daily Reflection";
    dom.reflectionModalSubtitle.textContent = `${formatDisplayDate(dateISO)} — Record how this day went.`;

    if (existing) {
      dom.reflectionExperienceInput.value = existing.experience || "";
      dom.reflectionAccomplishmentsInput.value = existing.accomplishments || "";
      dom.reflectionDifficultiesInput.value = existing.difficulties || "";
      dom.reflectionLessonsInput.value = existing.lessonsLearned || "";
      state.reflectionDraftDifficulty = existing.difficultyRating || 0;
      state.reflectionDraftMood = existing.mood || "";
      dom.deleteReflectionModalBtn.hidden = false;
      dom.saveReflectionBtn.textContent = "Update Reflection";
    } else {
      dom.reflectionExperienceInput.value = "";
      dom.reflectionAccomplishmentsInput.value = "";
      dom.reflectionDifficultiesInput.value = "";
      dom.reflectionLessonsInput.value = "";
      state.reflectionDraftDifficulty = 0;
      state.reflectionDraftMood = "";
      dom.deleteReflectionModalBtn.hidden = true;
      dom.saveReflectionBtn.textContent = "Save Reflection";
    }

    renderReflectionDifficultyPicker(0);
    renderReflectionMoodPicker();
    dom.reflectionModal.hidden = false;
    setTimeout(() => dom.reflectionExperienceInput.focus(), 40);
  }

  function closeReflectionModal() {
    if (dom.reflectionModal) dom.reflectionModal.hidden = true;
  }

  async function handleReflectionSubmit(e) {
    e.preventDefault();
    if (!supabaseClient || !state.user) return;
    if (state.busyKeys.has("saveReflection")) return;

    dom.reflectionFormError.textContent = "";

    const challengeId = dom.reflectionChallengeIdInput.value.trim();
    const dayNumber = Number(dom.reflectionDayNumberInput.value);
    const challengeDate = dom.reflectionDateInput.value;

    const challenge = state.challenges.find((c) => c.id === challengeId);
    if (!challenge || !Number.isInteger(dayNumber) || dayNumber < 1) {
      dom.reflectionFormError.textContent = "Invalid challenge day reference.";
      return;
    }

    const experience = dom.reflectionExperienceInput.value.trim();
    const accomplishments = dom.reflectionAccomplishmentsInput.value.trim();
    const difficulties = dom.reflectionDifficultiesInput.value.trim();
    const lessonsLearned = dom.reflectionLessonsInput.value.trim();
    const rawDifficulty = Number(state.reflectionDraftDifficulty);
    const difficultyRating =
      Number.isInteger(rawDifficulty) && rawDifficulty >= 1 && rawDifficulty <= 5
        ? rawDifficulty
        : 0;
    const mood = state.reflectionDraftMood;

    const hasContent =
      experience ||
      accomplishments ||
      difficulties ||
      lessonsLearned ||
      difficultyRating > 0 ||
      Boolean(mood);

    if (!hasContent) {
      dom.reflectionFormError.textContent =
        "Please write a note or choose a difficulty or mood rating before saving.";
      return;
    }

    const reflectionId = makeReflectionId(challengeId, dayNumber);
    const isUpdating = state.reflections.some((r) => r.id === reflectionId);

    const opGen = state.authGeneration;
    const opUserId = state.user.id;
    state.busyKeys.add("saveReflection");
    dom.saveReflectionBtn.disabled = true;
    dom.saveReflectionBtn.textContent = "Saving...";
    setSyncStatus("syncing", "Saving...");

    try {
      const { data, error } = await withTimeout(
        supabaseClient
          .from("daily_reflections")
          .upsert(
            {
              user_id: opUserId,
              challenge_id: challengeId,
              day_number: dayNumber,
              challenge_date: challengeDate,
              experience,
              accomplishments,
              difficulties,
              lessons_learned: lessonsLearned,
              difficulty_rating: difficultyRating,
              mood,
              updated_at: new Date().toISOString()
            },
            { onConflict: "user_id,challenge_id,day_number" }
          )
          .select("*")
          .single(),
        NETWORK_TIMEOUT_MS,
        "Saving daily reflection"
      );

      if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
      if (error) throw error;

      const mapped = mapDbReflectionToClient(data);
      const existingIdx = state.reflections.findIndex((r) => r.id === reflectionId);
      if (existingIdx !== -1) {
        state.reflections[existingIdx] = mapped;
      } else {
        state.reflections.push(mapped);
      }

      setConnectionState(CONNECTION_STATES.CONNECTED);
      closeReflectionModal();
      const scrollY = window.scrollY;
      renderCurrentView();
      window.scrollTo(0, scrollY);
      showToast(
        isUpdating
          ? `Day ${dayNumber} reflection updated.`
          : `Day ${dayNumber} reflection saved!`
      );
    } catch (err) {
      if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
      const errMsg = await handleCloudError(err, "Failed to save daily reflection.");
      if (dom.reflectionFormError && errMsg) {
        dom.reflectionFormError.textContent = errMsg;
      }
    } finally {
      state.busyKeys.delete("saveReflection");
      dom.saveReflectionBtn.disabled = false;
      dom.saveReflectionBtn.textContent = isUpdating ? "Update Reflection" : "Save Reflection";
    }
  }

  function requestDeleteReflection(challengeId, dayNumber) {
    const reflectionId = makeReflectionId(challengeId, dayNumber);
    const existing = state.reflections.find((r) => r.id === reflectionId);
    if (!existing) return;

    openConfirmModal({
      title: "Delete Daily Reflection",
      message: `Are you sure you want to delete your reflection for Day ${dayNumber}? This action cannot be undone.`,
      confirmLabel: "Delete",
      onConfirm: async () => {
        if (!supabaseClient || !state.user) return;
        const opGen = state.authGeneration;
        const opUserId = state.user.id;
        setSyncStatus("syncing", "Deleting...");
        try {
          const { error } = await withTimeout(
            supabaseClient
              .from("daily_reflections")
              .delete()
              .eq("user_id", opUserId)
              .eq("challenge_id", challengeId)
              .eq("day_number", dayNumber),
            NETWORK_TIMEOUT_MS,
            "Deleting daily reflection"
          );

          if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
          if (error) throw error;

          state.reflections = state.reflections.filter((r) => r.id !== reflectionId);
          setConnectionState(CONNECTION_STATES.CONNECTED);
          if (!dom.reflectionModal.hidden) {
            closeReflectionModal();
          }
          const scrollY = window.scrollY;
          renderCurrentView();
          window.scrollTo(0, scrollY);
          showToast(`Day ${dayNumber} reflection deleted.`);
        } catch (err) {
          if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
          await handleCloudError(err, "Failed to delete daily reflection.");
        }
      }
    });
  }

  /* =========================================================
     Confirm Modal
     ========================================================= */

  function openConfirmModal({ title, message, confirmLabel, onConfirm }) {
    dom.confirmTitle.textContent = title;
    dom.confirmMessage.textContent = message;
    dom.confirmActionBtn.textContent = confirmLabel || "Confirm";
    state.confirmCallback = onConfirm;
    dom.confirmModal.hidden = false;
  }

  function closeConfirmModal() {
    if (dom.confirmModal) dom.confirmModal.hidden = true;
    state.confirmCallback = null;
  }

  /* =========================================================
     Cloud Challenge Actions (Toggle Day, Pause, Delete, Backup)
     ========================================================= */

  async function toggleDayCompletion(challengeId, dateISO) {
    if (!supabaseClient || !state.user) return;
    const today = getTodayISO();
    if (dateISO > today) {
      showToast("Future days cannot be completed before their date.");
      return;
    }

    const opKey = `toggle:${challengeId}:${dateISO}`;
    if (state.busyKeys.has(opKey)) return;

    const challenge = state.challenges.find((c) => c.id === challengeId);
    if (!challenge) return;

    const isCurrentlyDone = challenge.completedDates.includes(dateISO);
    const dayNum = diffDaysInclusive(challenge.startDate, dateISO);

    const opGen = state.authGeneration;
    const opUserId = state.user.id;
    state.busyKeys.add(opKey);
    setSyncStatus("syncing", "Saving...");

    try {
      if (isCurrentlyDone) {
        const { error } = await withTimeout(
          supabaseClient
            .from("daily_completions")
            .delete()
            .eq("user_id", opUserId)
            .eq("challenge_id", challengeId)
            .eq("challenge_date", dateISO),
          NETWORK_TIMEOUT_MS,
          "Updating daily completion"
        );

        if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
        if (error) throw error;

        challenge.completedDates = challenge.completedDates.filter((d) => d !== dateISO);
      } else {
        const { error } = await withTimeout(
          supabaseClient.from("daily_completions").upsert(
            {
              user_id: opUserId,
              challenge_id: challengeId,
              challenge_date: dateISO,
              day_number: dayNum,
              completion_status: true
            },
            { onConflict: "user_id,challenge_id,challenge_date" }
          ),
          NETWORK_TIMEOUT_MS,
          "Updating daily completion"
        );

        if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
        if (error) throw error;

        challenge.completedDates = [...new Set([...challenge.completedDates, dateISO])].sort();
      }

      // Sync challenge status column if completion transitioned status
      const nextStatus = computeChallengeDbStatus(challenge);
      if (nextStatus !== challenge.status) {
        const { error: statusErr } = await withTimeout(
          supabaseClient
            .from("challenges")
            .update({ status: nextStatus })
            .eq("id", challengeId)
            .eq("user_id", opUserId),
          NETWORK_TIMEOUT_MS,
          "Syncing challenge status"
        );
        if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
        if (!statusErr) {
          challenge.status = nextStatus;
        }
      }

      setConnectionState(CONNECTION_STATES.CONNECTED);
      const scrollY = window.scrollY;
      renderCurrentView();
      window.scrollTo(0, scrollY);
      showToast(
        isCurrentlyDone ? `Day ${dayNum} marked incomplete.` : `Day ${dayNum} marked completed!`
      );
    } catch (err) {
      if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
      await handleCloudError(err, "Could not update daily completion.");
    } finally {
      state.busyKeys.delete(opKey);
    }
  }

  async function togglePauseChallenge(challengeId) {
    if (!supabaseClient || !state.user) return;
    const opKey = `pause:${challengeId}`;
    if (state.busyKeys.has(opKey)) return;

    const challenge = state.challenges.find((c) => c.id === challengeId);
    if (!challenge) return;

    const nextPaused = !challenge.isPaused;
    const nextStatus = computeChallengeDbStatus({
      ...challenge,
      isPaused: nextPaused
    });

    const opGen = state.authGeneration;
    const opUserId = state.user.id;
    state.busyKeys.add(opKey);
    setSyncStatus("syncing", "Saving...");

    try {
      const { error } = await withTimeout(
        supabaseClient
          .from("challenges")
          .update({ is_paused: nextPaused, status: nextStatus })
          .eq("id", challengeId)
          .eq("user_id", opUserId),
        NETWORK_TIMEOUT_MS,
        "Updating challenge status"
      );

      if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
      if (error) throw error;

      challenge.isPaused = nextPaused;
      challenge.status = nextStatus;
      setConnectionState(CONNECTION_STATES.CONNECTED);
      renderCurrentView();
      showToast(nextPaused ? "Challenge paused." : "Challenge resumed!");
    } catch (err) {
      if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
      await handleCloudError(err, "Failed to update challenge status.");
    } finally {
      state.busyKeys.delete(opKey);
    }
  }

  function requestDeleteChallenge(challengeId) {
    const challenge = state.challenges.find((c) => c.id === challengeId);
    if (!challenge) return;

    openConfirmModal({
      title: "Delete Challenge",
      message: `Are you sure you want to delete "${challenge.name}"? All daily check-ins and reflections for this challenge will be permanently removed from your cloud account.`,
      confirmLabel: "Delete",
      onConfirm: async () => {
        if (!supabaseClient || !state.user) return;
        const opGen = state.authGeneration;
        const opUserId = state.user.id;
        setSyncStatus("syncing", "Deleting...");
        try {
          const { error } = await withTimeout(
            supabaseClient
              .from("challenges")
              .delete()
              .eq("id", challengeId)
              .eq("user_id", opUserId),
            NETWORK_TIMEOUT_MS,
            "Deleting challenge"
          );

          if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
          if (error) throw error;

          state.challenges = state.challenges.filter((c) => c.id !== challengeId);
          state.reflections = state.reflections.filter((r) => r.challengeId !== challengeId);
          setConnectionState(CONNECTION_STATES.CONNECTED);

          if (state.currentView === "detail" && state.selectedChallengeId === challengeId) {
            setView(state.previousView || "challenges");
          } else {
            renderCurrentView();
          }
          showToast("Challenge deleted.");
        } catch (err) {
          if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
          await handleCloudError(err, "Failed to delete challenge.");
        }
      }
    });
  }

  function handleExportData() {
    const payload = {
      app: "Stride Cloud Personal Challenge Tracker",
      exportedAt: new Date().toISOString(),
      challenges: state.challenges,
      reflections: state.reflections
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `stride-cloud-backup-${getTodayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Cloud backup exported as JSON.");
  }

  function handleImportData(e) {
    const file = e.target.files && e.target.files[0];
    if (!file || !supabaseClient || !state.user) return;

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(reader.result);
        const list = Array.isArray(parsed) ? parsed : parsed.challenges;
        const reflList = Array.isArray(parsed.reflections) ? parsed.reflections : [];

        if (!Array.isArray(list)) {
          showToast("Invalid backup file format.");
          return;
        }

        await importCloudBackupData(list, reflList);
      } catch (err) {
        console.error(err);
        showToast("Could not read JSON backup file.");
      } finally {
        e.target.value = "";
      }
    };
    reader.readAsText(file);
  }

  function handleClearAllData() {
    openConfirmModal({
      title: "Clear Cloud Account Data",
      message:
        "This will permanently delete every challenge, completion record, and daily reflection stored in your cloud account. This action cannot be undone.",
      confirmLabel: "Clear Cloud Data",
      onConfirm: async () => {
        if (!supabaseClient || !state.user) return;
        const opGen = state.authGeneration;
        const opUserId = state.user.id;
        setSyncStatus("syncing", "Clearing...");
        try {
          const { error } = await withTimeout(
            supabaseClient
              .from("challenges")
              .delete()
              .eq("user_id", opUserId),
            NETWORK_TIMEOUT_MS,
            "Clearing cloud data"
          );

          if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
          if (error) throw error;

          state.challenges = [];
          state.reflections = [];
          setConnectionState(CONNECTION_STATES.CONNECTED);
          setView("dashboard");
          showToast("All cloud challenge data cleared.");
        } catch (err) {
          if (opGen !== state.authGeneration || !state.user || state.user.id !== opUserId) return;
          await handleCloudError(err, "Failed to clear cloud data.");
        }
      }
    });
  }

  /* =========================================================
     Global Event Listeners
     ========================================================= */

  function bindEvents() {
    // Auth View Switching & Forms
    dom.themeToggleAuth.addEventListener("click", toggleTheme);
    if (dom.authRetryConnectionBtn) {
      dom.authRetryConnectionBtn.addEventListener("click", retryConnection);
    }
    if (dom.appRetryConnectionBtn) {
      dom.appRetryConnectionBtn.addEventListener("click", retryConnection);
    }
    dom.goRegisterBtn.addEventListener("click", () => showAuthPanel("register"));
    dom.goForgotPasswordBtn.addEventListener("click", () => showAuthPanel("forgot"));
    dom.goLoginFromRegisterBtn.addEventListener("click", () => showAuthPanel("login"));
    dom.goLoginFromForgotBtn.addEventListener("click", () => showAuthPanel("login"));

    dom.loginForm.addEventListener("submit", handleLoginSubmit);
    dom.registerForm.addEventListener("submit", handleRegisterSubmit);
    dom.forgotForm.addEventListener("submit", handleForgotSubmit);
    dom.recoveryForm.addEventListener("submit", handleRecoverySubmit);
    dom.authView.addEventListener("click", (e) => {
      const toggleBtn = e.target.closest("[data-toggle-password]");
      if (!toggleBtn) return;
      const input = document.getElementById(toggleBtn.dataset.togglePassword);
      if (!input) return;

      const show = input.type === "password";
      input.type = show ? "text" : "password";
      toggleBtn.classList.toggle("is-visible", show);
      toggleBtn.setAttribute("aria-pressed", String(show));
      toggleBtn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      toggleBtn.setAttribute("title", show ? "Hide password" : "Show password");
    });
    dom.sidebarLogoutBtn.addEventListener("click", () => performLogout(true));

    // Sidebar Navigation
    dom.navItems.forEach((btn) => {
      btn.addEventListener("click", () => {
        setView(btn.dataset.view);
      });
    });

    document.querySelector("#appShell .brand").addEventListener("click", (e) => {
      e.preventDefault();
      setView("dashboard");
    });

    // Mobile Drawer
    dom.openSidebarBtn.addEventListener("click", openMobileSidebar);
    dom.closeSidebarBtn.addEventListener("click", closeMobileSidebar);
    dom.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

    // Theme Toggles
    dom.themeToggleSidebar.addEventListener("click", toggleTheme);
    dom.themeToggleTopbar.addEventListener("click", toggleTheme);

    // Create Challenge Buttons
    dom.sidebarCreateBtn.addEventListener("click", () => openChallengeModal());
    dom.topbarCreateBtn.addEventListener("click", () => openChallengeModal());

    // Challenge Modal Controls
    dom.closeModalBtn.addEventListener("click", closeChallengeModal);
    dom.cancelModalBtn.addEventListener("click", closeChallengeModal);
    dom.challengeModal.addEventListener("click", (e) => {
      if (e.target === dom.challengeModal) closeChallengeModal();
    });

    dom.startDateInput.addEventListener("change", updateCalculatedDuration);
    dom.endDateInput.addEventListener("change", updateCalculatedDuration);
    dom.challengeForm.addEventListener("submit", handleChallengeSubmit);
    dom.imageFileInput.addEventListener("change", handleImageUpload);
    dom.removeImageBtn.addEventListener("click", () => {
      state.uploadedImageData = "";
      dom.imageFileInput.value = "";
      dom.uploadedImagePreview.hidden = true;
    });

    dom.iconPicker.addEventListener("click", (e) => {
      const btn = e.target.closest(".icon-option");
      if (!btn) return;
      state.selectedIcon = btn.dataset.icon;
      renderIconPicker();
    });

    // Confirm Modal Controls
    dom.closeConfirmBtn.addEventListener("click", closeConfirmModal);
    dom.cancelConfirmBtn.addEventListener("click", closeConfirmModal);
    dom.confirmModal.addEventListener("click", (e) => {
      if (e.target === dom.confirmModal) closeConfirmModal();
    });
    dom.confirmActionBtn.addEventListener("click", () => {
      const cb = state.confirmCallback;
      closeConfirmModal();
      if (typeof cb === "function") cb();
    });

    // Escape Key Closes Open Modals / Drawer
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (dom.confirmModal && !dom.confirmModal.hidden) {
          closeConfirmModal();
          return;
        }
        if (dom.reflectionModal && !dom.reflectionModal.hidden) closeReflectionModal();
        if (dom.challengeModal && !dom.challengeModal.hidden) closeChallengeModal();
        closeMobileSidebar();
      }
    });

    // Daily Reflection Modal Controls
    dom.closeReflectionBtn.addEventListener("click", closeReflectionModal);
    dom.cancelReflectionBtn.addEventListener("click", closeReflectionModal);
    dom.reflectionModal.addEventListener("click", (e) => {
      if (e.target === dom.reflectionModal) closeReflectionModal();
    });
    dom.reflectionForm.addEventListener("submit", handleReflectionSubmit);

    dom.reflectionDifficultyPicker.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-difficulty]");
      if (!btn) return;
      state.reflectionDraftDifficulty = Number(btn.dataset.difficulty);
      if (dom.reflectionFormError) dom.reflectionFormError.textContent = "";
      renderReflectionDifficultyPicker(0);
    });

    dom.reflectionDifficultyPicker.addEventListener("pointerover", (e) => {
      if (e.pointerType && e.pointerType !== "mouse") return;
      const btn = e.target.closest("[data-difficulty]");
      if (btn) renderReflectionDifficultyPicker(Number(btn.dataset.difficulty));
    });

    dom.reflectionDifficultyPicker.addEventListener("pointerleave", () => {
      renderReflectionDifficultyPicker(0);
    });

    dom.reflectionDifficultyPicker.addEventListener("keydown", (e) => {
      const btn = e.target.closest("[data-difficulty]");
      if (!btn) return;
      const current = Number(btn.dataset.difficulty);
      let next = null;
      if (e.key === "ArrowRight" || e.key === "ArrowUp") next = Math.min(5, current + 1);
      else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = Math.max(1, current - 1);
      else if (/^[1-5]$/.test(e.key)) next = Number(e.key);

      if (next !== null) {
        e.preventDefault();
        state.reflectionDraftDifficulty = next;
        dom.reflectionFormError.textContent = "";
        renderReflectionDifficultyPicker(0);
        const nextBtn = dom.reflectionDifficultyPicker.querySelector(`[data-difficulty="${next}"]`);
        if (nextBtn) nextBtn.focus();
      }
    });

    dom.clearDifficultyBtn.addEventListener("click", () => {
      state.reflectionDraftDifficulty = 0;
      renderReflectionDifficultyPicker(0);
    });

    dom.reflectionMoodPicker.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mood]");
      if (!btn) return;
      state.reflectionDraftMood =
        state.reflectionDraftMood === btn.dataset.mood ? "" : btn.dataset.mood;
      dom.reflectionFormError.textContent = "";
      renderReflectionMoodPicker();
    });

    dom.clearMoodBtn.addEventListener("click", () => {
      state.reflectionDraftMood = "";
      renderReflectionMoodPicker();
    });

    dom.deleteReflectionModalBtn.addEventListener("click", () => {
      const chId = dom.reflectionChallengeIdInput.value.trim();
      const dayNum = Number(dom.reflectionDayNumberInput.value);
      requestDeleteReflection(chId, dayNum);
    });

    // Event Delegation inside Main Content
    dom.mainContent.addEventListener("click", async (e) => {
      const target = e.target.closest("[data-action]");
      if (!target) return;

      const action = target.dataset.action;
      const id = target.dataset.id;

      switch (action) {
        case "open-create":
          openChallengeModal();
          break;
        case "go-challenges":
          setView("challenges");
          break;
        case "go-analytics":
          setView("analytics");
          break;
        case "view-detail":
          state.dayFilter = "all";
          setView("detail", id);
          break;
        case "back-from-detail":
          setView(state.previousView || "challenges");
          break;
        case "edit-challenge": {
          const ch = state.challenges.find((c) => c.id === id);
          if (ch) openChallengeModal(ch);
          break;
        }
        case "delete-challenge":
          requestDeleteChallenge(id);
          break;
        case "toggle-pause":
          togglePauseChallenge(id);
          break;
        case "toggle-day":
          toggleDayCompletion(id, target.dataset.date);
          break;
        case "open-reflection":
          openReflectionModal(id, Number(target.dataset.day), target.dataset.date);
          break;
        case "delete-reflection":
          requestDeleteReflection(id, Number(target.dataset.day));
          break;
        case "set-filter":
          state.challengeFilter = target.dataset.filter;
          renderChallengesView();
          break;
        case "reset-filters":
          state.challengeFilter = "all";
          state.searchQuery = "";
          renderChallengesView();
          break;
        case "set-day-filter":
          state.dayFilter = target.dataset.filter;
          renderDetailView();
          break;
        case "set-theme":
          await applyTheme(target.dataset.theme, true);
          renderSettingsView();
          break;
        case "export-data":
          handleExportData();
          break;
        case "clear-all":
          handleClearAllData();
          break;
        case "sync-now":
          await retryConnection();
          break;
        case "logout":
          performLogout(true);
          break;
      }
    });
  }

  /* =========================================================
     Initialization
     ========================================================= */

  function init() {
    // Never leave the blocking loading overlay visible
    if (dom.authLoadingOverlay) dom.authLoadingOverlay.hidden = true;

    // Initialize non-persistent visual theme from OS preference until user cloud preferences load
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      setThemeVisuals("dark");
    } else {
      setThemeVisuals("light");
    }

    dom.todayDatePill.textContent = new Date().toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric"
    });

    bindEvents();

    // Render UI shell immediately (authenticated shell if cached session exists, otherwise login/register view)
    const cachedSession = peekCachedSupabaseSession();
    if (cachedSession && cachedSession.user) {
      state.user = cachedSession.user;
      showAppShell();
      updateUserProfileUI();
      renderCurrentView();
    } else {
      showAuthScreen("login");
    }

    initAuth(false);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
