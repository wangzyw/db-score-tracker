// IIDX Score Scanner Client App (Battle DBM / DBR Specialized)

let currentRecognizedData = null;
let libraryOffset = 0;
const libraryLimit = 30;
let currentBattleFilter = "";

// ----------------- USER MANAGEMENT & AUTH SYSTEM -----------------
let authUser = null; // Currently logged-in user (null if guest / read-only)
// OCR debug authorization is never inferred from the selected/spectated profile.
let ocrDebugAdminId = null;
let ocrDebugRequested = false;
let ocrDebugRoleVersion = 0;
let ocrDebugRolePending = false;
let ocrDebugPermissionEpoch = 0;
let claimTargetUser = null; // {id, dj_name} when claiming a legacy account

function getCurrentUserId() {
  const uid = localStorage.getItem("iidx_user_id");
  if (uid !== null && uid !== "") {
    const parsed = parseInt(uid, 10);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return authUser ? authUser.id : 0; // 0 = Guest (no personal scores shown on cards)
}

function getCurrentDjName() {
  const uid = getCurrentUserId();
  if (uid === 0) return "Guest";
  const saved = localStorage.getItem("iidx_dj_name");
  if (!saved || (saved === "MAIN" && uid === 1)) {
    return "AdminDog";
  }
  return saved;
}

function canEditCurrentProfile() {
  const uid = getCurrentUserId();
  if (!authUser || uid === 0) return false;
  return authUser.id === uid || Boolean(authUser.is_admin);
}

function setCurrentUser(id, name, isManualSpectate = false) {
  if (!id || id === 0) {
    localStorage.removeItem("iidx_user_id");
    localStorage.removeItem("iidx_dj_name");
    localStorage.removeItem("iidx_guest_spectating");
  } else {
    localStorage.setItem("iidx_user_id", id);
    localStorage.setItem("iidx_dj_name", name);
    if (isManualSpectate && !authUser) {
      localStorage.setItem("iidx_guest_spectating", "1");
    } else if (authUser && authUser.id === id) {
      localStorage.removeItem("iidx_guest_spectating");
    }
  }
  updateUserDisplay();
  loadScores();
  currentDbrData = null;
  currentDbm9Data = null;
  currentDbm10Data = null;
  currentDbm11Data = null;
  const activeTab = document.querySelector(".tab-pane.active")?.id;
  if (activeTab === "tab-dbr") loadDbrTable();
  else if (activeTab === "tab-dbm9") loadDbm9Table();
  else if (activeTab === "tab-dbm10") loadDbm10Table();
  else if (activeTab === "tab-dbm11") loadDbm11Table();
}

function updateUserDisplay() {
  const curUid = getCurrentUserId();
  const curName = getCurrentDjName();
  const curBtn = document.getElementById("btn-current-user");
  const nameEl = document.getElementById("display-user-name");
  const authTextEl = document.getElementById("auth-status-text");
  const authBtn = document.getElementById("btn-auth-status");

  // Only show the secondary spectate pill when viewing a different player's profile
  const isSpectatingOther = curUid > 0 && (!authUser || authUser.id !== curUid);
  if (curBtn && nameEl) {
    if (isSpectatingOther) {
      curBtn.style.display = "inline-flex";
      nameEl.innerText = `围观: ${curName}`;
    } else {
      curBtn.style.display = "none";
    }
  }

  if (authTextEl && authBtn) {
    if (authUser) {
      const editable = canEditCurrentProfile();
      authTextEl.innerText = `${authUser.dj_name} ▾`;
      authBtn.style.borderColor = editable ? "rgba(0, 230, 118, 0.55)" : "rgba(0, 229, 255, 0.45)";
    } else {
      authTextEl.innerText = "登录 / 注册";
      authBtn.style.borderColor = "rgba(255, 215, 0, 0.5)";
    }
  }
}

async function initAuthState() {
  const prevUid = getCurrentUserId();
  const debugVersion = beginOcrDebugRoleCheck();
  let debugAuth = null;
  try {
    const res = await fetch("/api/auth/me", {cache: "no-store"});
    if (res.ok) {
      const data = await res.json();
      debugAuth = data;
      authUser = data.authenticated ? data.user : null;
      if (authUser) {
        if (!localStorage.getItem("iidx_user_id") || getCurrentUserId() === 0) {
          localStorage.setItem("iidx_user_id", authUser.id);
          localStorage.setItem("iidx_dj_name", authUser.dj_name);
        } else if (authUser.id === getCurrentUserId()) {
          localStorage.setItem("iidx_dj_name", authUser.dj_name);
        }
      } else {
        // Guest: never show another user's scores on cards unless explicitly spectating
        if (localStorage.getItem("iidx_guest_spectating") !== "1") {
          localStorage.removeItem("iidx_user_id");
          localStorage.removeItem("iidx_dj_name");
        }
      }
    }
  } catch (e) {
    console.warn("Auth state check failed:", e);
  } finally {
    endOcrDebugRoleCheck(debugVersion, debugAuth);
  }
  updateUserDisplay();
  renderObsPluginTab();
  if (getCurrentUserId() !== prevUid) {
    loadScores();
    currentDbrData = null;
    currentDbm9Data = null;
    currentDbm10Data = null;
    currentDbm11Data = null;
  }
}

function showAuthAlert(msg, isError = false) {
  const el = document.getElementById("auth-modal-alert");
  if (!el) return;
  if (!msg) {
    el.style.display = "none";
    return;
  }
  el.style.display = "block";
  el.style.background = isError ? "rgba(255,82,82,0.14)" : "rgba(0,230,118,0.14)";
  el.style.border = isError ? "1px solid rgba(255,82,82,0.5)" : "1px solid rgba(0,230,118,0.5)";
  el.style.color = isError ? "#ff6b6b" : "#00e676";
  el.innerText = msg;
}

function switchUserModalTab(tab) {
  showAuthAlert("");
  ["players", "auth", "register"].forEach((t) => {
    const panel = document.getElementById(`um-panel-${t}`);
    const btn = document.getElementById(`um-tab-${t}`);
    if (panel) panel.style.display = t === tab ? "block" : "none";
    if (btn) {
      btn.style.borderColor = t === tab ? "var(--accent-cyan)" : "var(--border-color)";
      btn.style.color = t === tab ? "var(--accent-cyan)" : "var(--text-secondary)";
      btn.style.background = t === tab ? "rgba(0,229,255,0.12)" : "";
    }
  });
  if (tab === "players") loadUserDirectory();
  if (tab === "auth") renderAuthPanel();
}

function renderAuthPanel() {
  const loginForm = document.getElementById("auth-login-form");
  const profileView = document.getElementById("auth-profile-view");
  if (!loginForm || !profileView) return;

  if (!authUser) {
    loginForm.style.display = "block";
    profileView.style.display = "none";
    return;
  }
  loginForm.style.display = "none";
  profileView.style.display = "block";
  document.getElementById("prof-dj-name").innerText = authUser.dj_name || "-";
  document.getElementById("prof-username").innerText = authUser.username || "-";
  document.getElementById("prof-email").innerText = authUser.email || "-";
  document.getElementById("prof-admin-badge").style.display = authUser.is_admin ? "inline-block" : "none";

  const iidxWrap = document.getElementById("prof-iidx-id-wrap");
  if (authUser.iidx_id) {
    iidxWrap.style.display = "block";
    document.getElementById("prof-iidx-id").innerText = authUser.iidx_id;
  } else {
    iidxWrap.style.display = "none";
  }

  document.getElementById("edit-dj-name").value = authUser.dj_name || "";
  document.getElementById("edit-iidx-id").value = authUser.iidx_id || "";
}

async function loadUserDirectory() {
  const container = document.getElementById("user-list-container");
  if (!container) return;
  container.innerHTML = `<div style="text-align:center; padding: 1.5rem; color: var(--text-muted);"><div class="spinner" style="width:24px;height:24px;margin: 0 auto 0.5rem;"></div>正在同步玩家名录...</div>`;

  try {
    const res = await fetch("/api/users");
    const data = await res.json();
    const currentUid = getCurrentUserId();

    container.innerHTML = (data.users || []).map((u) => {
      const isCur = u.id === currentUid;
      const isMe = authUser && authUser.id === u.id;
      const safeName = (u.dj_name || "").replace(/'/g, "\\'");
      const badges = [];
      if (u.is_admin) badges.push(`<span style="font-size:0.65rem; background:#ffd700; color:#111; padding:0.08rem 0.35rem; border-radius:4px; font-weight:800;">ADMIN</span>`);
      if (isMe) badges.push(`<span style="font-size:0.65rem; background:rgba(0,230,118,0.2); color:#00e676; border:1px solid #00e676; padding:0.06rem 0.35rem; border-radius:4px;">本人已登录</span>`);
      if (!u.claimed) badges.push(`<span style="font-size:0.65rem; background:rgba(255,215,0,0.16); color:var(--accent-gold); border:1px solid rgba(255,215,0,0.45); padding:0.06rem 0.35rem; border-radius:4px;">待认领</span>`);

      const subParts = [];
      if (u.username) subParts.push(`@${u.username}`);
      if (u.iidx_id) subParts.push(`IIDX ${u.iidx_id}`);
      if (u.created_at) subParts.push(u.created_at.slice(0, 10));

      return `
        <div class="user-list-item ${isCur ? "active" : ""}" onclick="selectUser(${u.id}, '${safeName}')">
          <div style="display:flex; align-items:center; gap: 0.7rem;">
            <div class="user-avatar-tag">DJ</div>
            <div>
              <div style="font-weight: 800; font-size: 1.02rem; display:flex; align-items:center; gap:0.35rem; flex-wrap:wrap; color: ${isCur ? "var(--accent-cyan)" : "var(--text-primary)"};">
                <span>${u.dj_name}</span>
                ${badges.join("")}
              </div>
              <div style="font-size: 0.72rem; color: var(--text-muted); margin-top:0.1rem;">${subParts.join(" · ") || "-"}</div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:0.45rem;">
            ${!u.claimed ? `<button class="btn-secondary" onclick="event.stopPropagation(); startClaimAccount(${u.id}, '${safeName}', '${(u.username || "").replace(/'/g, "\\'")}')" style="font-size:0.74rem; padding:0.25rem 0.55rem; color:var(--accent-gold); border-color:rgba(255,215,0,0.5);">🏷️ 认领</button>` : ""}
            ${isCur ? `<span class="badge" style="background: rgba(0,229,255,0.2); color: var(--accent-cyan); border: 1px solid var(--accent-cyan);">当前查看</span>` : `<span style="font-size: 0.78rem; color: var(--text-secondary);">围观 ➔</span>`}
          </div>
        </div>
      `;
    }).join("");
  } catch (e) {
    container.innerHTML = `<div style="color: #ff5252; padding: 1rem;">获取用户列表失败: ${e}</div>`;
  }
}

function openUserModal(initialTab = "players") {
  const modal = document.getElementById("user-modal");
  modal.style.display = "flex";
  cancelClaimMode(false);
  switchUserModalTab(initialTab);
}

function closeUserModal(e) {
  if (e && e.target && e.target.id !== "user-modal" && !e.target.classList.contains("modal-close-btn")) return;
  document.getElementById("user-modal").style.display = "none";
}

function selectUser(id, name) {
  setCurrentUser(id, name, true);
  closeUserModal();
}

function switchToMyProfile() {
  if (!authUser) return;
  setCurrentUser(authUser.id, authUser.dj_name);
  closeUserModal();
}

function startClaimAccount(uid, djName, existingUsername) {
  claimTargetUser = { id: uid, dj_name: djName };
  switchUserModalTab("register");
  document.getElementById("claim-banner").style.display = "block";
  document.getElementById("claim-target-name").innerText = djName;
  document.getElementById("reg-djname").value = djName;
  document.getElementById("reg-username").value = existingUsername || djName;
  document.getElementById("reg-email").value = "";
  document.getElementById("reg-password").value = "";
  document.getElementById("reg-iidx-id").value = "";
  document.getElementById("btn-reg-submit").innerText = `🏷️ 认领「${djName}」并登录`;
}

function cancelClaimMode(clearInputs = true) {
  claimTargetUser = null;
  const banner = document.getElementById("claim-banner");
  if (banner) banner.style.display = "none";
  const btn = document.getElementById("btn-reg-submit");
  if (btn) btn.innerText = "✨ 注册并登录";
  if (clearInputs) {
    ["reg-email", "reg-username", "reg-djname", "reg-password", "reg-iidx-id"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
  }
}

async function handleAuthLogin() {
  const identifier = (document.getElementById("login-identifier")?.value || "").trim();
  const password = document.getElementById("login-password")?.value || "";
  if (!identifier || !password) {
    showAuthAlert("请输入用户名/邮箱和密码", true);
    return;
  }
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier, password }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      showAuthAlert(data.detail || data.message || "登录失败", true);
      return;
    }
    authUser = data.user;
    clearOcrDebugRole();
    void refreshOcrDebugRole();
    document.getElementById("login-password").value = "";
    setCurrentUser(authUser.id, authUser.dj_name);
    showAuthAlert(data.message || "登录成功！", false);
    renderAuthPanel();
    setTimeout(() => closeUserModal(), 650);
  } catch (e) {
    showAuthAlert("网络错误: " + e, true);
  }
}

async function handleAuthRegisterOrClaim() {
  const email = (document.getElementById("reg-email")?.value || "").trim();
  const username = (document.getElementById("reg-username")?.value || "").trim();
  const dj_name = (document.getElementById("reg-djname")?.value || "").trim();
  const password = document.getElementById("reg-password")?.value || "";
  const iidx_id = (document.getElementById("reg-iidx-id")?.value || "").trim();

  if (!email || !username || !dj_name || !password) {
    showAuthAlert("请完整填写邮箱、用户名、DJ NAME 和密码", true);
    return;
  }
  const isClaim = Boolean(claimTargetUser);
  const endpoint = isClaim ? "/api/auth/claim" : "/api/auth/register";
  const body = isClaim
    ? { user_id: claimTargetUser.id, email, username, dj_name, password, iidx_id }
    : { email, username, dj_name, password, iidx_id };

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      showAuthAlert(data.detail || data.message || "操作失败", true);
      return;
    }
    authUser = data.user;
    clearOcrDebugRole();
    void refreshOcrDebugRole();
    cancelClaimMode(true);
    setCurrentUser(authUser.id, authUser.dj_name);
    showAuthAlert(data.message || "操作成功！", false);
    setTimeout(() => closeUserModal(), 700);
  } catch (e) {
    showAuthAlert("网络错误: " + e, true);
  }
}

async function handleAuthLogout() {
  clearOcrDebugRole();
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch (_) {}
  authUser = null;
  setCurrentUser(0, "Guest", false);
  renderAuthPanel();
  showAuthAlert("已退出登录（当前为 Guest 浏览模式）", false);
}

async function handleUpdateProfile() {
  if (!authUser) return;
  const dj_name = (document.getElementById("edit-dj-name")?.value || "").trim();
  const iidx_id = (document.getElementById("edit-iidx-id")?.value || "").trim();
  try {
    const res = await fetch("/api/auth/profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dj_name, iidx_id }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      showAuthAlert(data.detail || "更新失败", true);
      return;
    }
    authUser = data.user;
    if (getCurrentUserId() === authUser.id) {
      localStorage.setItem("iidx_dj_name", authUser.dj_name);
    }
    updateUserDisplay();
    renderAuthPanel();
    showAuthAlert("资料已保存 ✅", false);
  } catch (e) {
    showAuthAlert("网络错误: " + e, true);
  }
}

async function handleLoadApiToken() {
  try {
    const res = await fetch("/api/auth/api-token");
    const data = await res.json();
    if (!res.ok) {
      showAuthAlert(data.detail || "获取失败", true);
      return;
    }
    const el = document.getElementById("prof-api-token");
    if (el) el.innerText = data.api_token;
    if (navigator.clipboard && data.api_token) {
      await navigator.clipboard.writeText(data.api_token).catch(() => {});
      showAuthAlert("API Token 已复制到剪贴板 ✅", false);
    }
  } catch (e) {
    showAuthAlert("获取失败: " + e, true);
  }
}

function handleHomeQuickUpload(files) {
  if (!files || !files.length) return;
  switchTab("tab-scanner");
  if (files.length === 1) {
    handleImageUpload(files[0]);
  } else {
    handleBatchImageUpload(files);
  }
}

function renderObsPluginTab() {
  const guestBox = document.getElementById("obs-plugin-guest-box");
  const userBox = document.getElementById("obs-plugin-user-box");
  if (!guestBox || !userBox) return;
  if (!authUser) {
    guestBox.style.display = "block";
    for (const id of ["obs-copy-status", "obs-dock-status", "obs-dj-name", "obs-user-id"]) {
      const node = document.getElementById(id);
      if (node) node.textContent = "";
    }
    userBox.style.display = "none";
  } else {
    guestBox.style.display = "none";
    userBox.style.display = "block";
    const djEl = document.getElementById("obs-dj-name");
    const uidEl = document.getElementById("obs-user-id");
    if (djEl) djEl.innerText = authUser.dj_name || "-";
    if (uidEl) uidEl.innerText = String(authUser.id);
  }
}

function downloadObsPlugin() {
  if (!authUser) {
    openUserModal("auth");
    return;
  }
  window.location.href = "/api/obs-plugin/download";
}

async function buildObsDockUrl() {
  if (!authUser) {
    openUserModal("auth");
    return null;
  }
  const res = await fetch("/api/auth/api-token");
  const data = await res.json();
  if (!res.ok || !data.api_token) {
    throw new Error(data.detail || "获取 Token 失败");
  }
  const q = new URLSearchParams({
    token: data.api_token,
    uid: String(authUser.id),
    dj: authUser.dj_name || authUser.username || ""
  });
  return `${window.location.origin}/obs-dock?${q.toString()}`;
}

// Never put a personal token or a token-bearing link in the page or a status message.
async function copyObsSecret(getValue, statusId, success) {
  const status = document.getElementById(statusId);
  try {
    const value = await getValue();
    if (!value) return;
    await navigator.clipboard.writeText(value);
    if (status) status.textContent = I18N.t(success);
  } catch {
    if (status) status.textContent = I18N.t("复制失败，请允许访问剪贴板并重试。");
  }
}

function copyObsDockUrl() {
  return copyObsSecret(buildObsDockUrl, "obs-dock-status", "已复制专属链接");
}

async function openObsDockInNewTab() {
  try {
    const url = await buildObsDockUrl();
    if (!url) return;
    window.open(url, "_blank", "noopener");
  } catch (e) {
    alert("打开失败: " + e.message);
  }
}

function loadObsTabToken() {
  if (!authUser) return openUserModal("auth");
  return copyObsSecret(async () => {
    const res = await fetch("/api/auth/api-token", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok || !data.api_token) throw new Error("Token unavailable");
    return data.api_token;
  }, "obs-copy-status", "已复制个人 API Token");
}

async function rotateObsTabToken() {
  if (!authUser || !confirm(I18N.t("确定要重置 API Token 吗？旧 Token 将立即失效。"))) return;
  try {
    const res = await fetch("/api/auth/api-token/rotate", { method: "POST" });
    if (!res.ok) throw new Error("Token reset failed");
    document.getElementById("obs-copy-status").textContent = I18N.t("已重置，请重新复制并更新 OBS 设置。");
    document.getElementById("obs-dock-status").textContent = "";
    document.getElementById("prof-api-token").textContent = "••••••";
  } catch {
    alert(I18N.t("重置失败，请重试。"));
  }
}

async function handleRotateApiToken() {
  if (!confirm("确定要重置 API Token 吗？旧 Token 将立即失效。")) return;
  try {
    const res = await fetch("/api/auth/api-token/rotate", { method: "POST" });
    const data = await res.json();
    if (res.ok && data.api_token) {
      const el = document.getElementById("prof-api-token");
      if (el) el.innerText = data.api_token;
      showAuthAlert("新 API Token 已生成 ✅", false);
    }
  } catch (e) {
    showAuthAlert("重置失败: " + e, true);
  }
}

let isLibraryLoaded = false;

document.addEventListener("DOMContentLoaded", () => {
  updateUserDisplay();
  initAuthState();
  window.addEventListener("focus", () => {
    if (ocrDebugAdminId !== null) void refreshOcrDebugRole();
  });
  window.setInterval(() => {
    if (ocrDebugAdminId !== null && !document.hidden && !ocrDebugRolePending) void refreshOcrDebugRole();
  }, 30000);
  setupTabs();
  const showObsTab = () => {
    if (location.hash === "#tab-obs-plugin") switchTab("tab-obs-plugin");
  };
  showObsTab();
  window.addEventListener("hashchange", showObsTab);
  document.getElementById("obs-show-archive")?.addEventListener("click", () => {
    const archive = document.getElementById("obs-archive");
    archive.open = true;
    archive.querySelector("summary").focus({ preventScroll: true });
    archive.scrollIntoView({ block: "start" });
  });
  setupDropZone();
  setupLibraryFilters();
  setupModalScanEvents();
  loadScores();
});

// Tab Navigation (supports top-level tabs + dropdown sub-items)
function closeAllNavDropdowns() {
  document.querySelectorAll(".nav-dropdown.open").forEach((dd) => dd.classList.remove("open"));
}

function toggleNavDropdown(ddId, event) {
  if (event) event.stopPropagation();
  const target = document.getElementById(ddId);
  if (!target) return;
  const wasOpen = target.classList.contains("open");
  closeAllNavDropdowns();
  if (!wasOpen) target.classList.add("open");
}

function switchTab(tabId) {
  const pane = document.getElementById(tabId);
  if (!pane) return;

  document.querySelectorAll(".nav-btn, .nav-dropdown-item").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
  pane.classList.add("active");

  const activeBtn = document.querySelector(`[data-tab="${tabId}"]`);
  if (activeBtn) {
    activeBtn.classList.add("active");
    const parentDdId = activeBtn.getAttribute("data-parent-dd");
    if (parentDdId) {
      const toggleBtn = document.querySelector(`#${parentDdId} .nav-dropdown-toggle`);
      if (toggleBtn) toggleBtn.classList.add("active");
    }
  }
  closeAllNavDropdowns();

  // Auto stop camera if switching away from scanner
  if (tabId !== "tab-scanner" && typeof isLiveScanningActive !== "undefined" && isLiveScanningActive) {
    stopLiveCamera();
  }

  if (tabId === "tab-obs-plugin") {
    renderObsPluginTab();
  }
  if (tabId === "tab-dbr" && !currentDbrData) {
    loadDbrTable();
  }
  if (tabId === "tab-dbm9" && !currentDbm9Data) {
    loadDbm9Table();
  }
  if (tabId === "tab-dbm10" && !currentDbm10Data) {
    loadDbm10Table();
  }
  if (tabId === "tab-dbm11" && !currentDbm11Data) {
    loadDbm11Table();
  }
  if (tabId === "tab-library" && !isLibraryLoaded) {
    isLibraryLoaded = true;
    loadLibrary();
  }
}

function setupTabs() {
  document.querySelectorAll(".nav-btn[data-tab], .nav-dropdown-item[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = btn.getAttribute("data-tab");
      if (tabId) switchTab(tabId);
    });
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".nav-dropdown")) {
      closeAllNavDropdowns();
    }
  });
}

// ----------------- TAB 1: SCORES & DASHBOARD -----------------
let currentSourceFilter = ""; // "" (全部), "photo" (仅照片实录), "manual" (仅手动点灯)

function filterBattleType(type) {
  currentBattleFilter = type;
  document.getElementById("filter-battle-all").className = "btn-secondary" + (type === "" ? " active" : "");
  document.getElementById("filter-battle-dbm").className = "btn-secondary" + (type === "DBM" ? " active" : "");
  document.getElementById("filter-battle-dbr").className = "btn-secondary" + (type === "DBR" ? " active" : "");
  loadScores();
}

function filterScoreSource(src) {
  currentSourceFilter = src;
  document.getElementById("filter-source-all").className = "btn-secondary" + (src === "" ? " active" : "");
  document.getElementById("filter-source-photo").className = "btn-secondary" + (src === "photo" ? " active" : "");
  const streamBtn = document.getElementById("filter-source-streaming");
  if (streamBtn) streamBtn.className = "btn-secondary" + (src === "streaming" ? " active" : "");
  document.getElementById("filter-source-manual").className = "btn-secondary" + (src === "manual" ? " active" : "");
  loadScores();
}

async function loadScores() {
  try {
    const uid = getCurrentUserId();
    let url = `/api/scores?user_id=${uid}`;
    if (currentBattleFilter) url += `&battle_type=${encodeURIComponent(currentBattleFilter)}`;
    if (currentSourceFilter) url += `&source=${encodeURIComponent(currentSourceFilter)}`;
    const res = await fetch(url);
    const data = await res.json();
    renderScores(data.scores || []);
    updateDashboardStats(data.scores || []);
  } catch (e) {
    console.error("Failed to load scores:", e);
  }
}

function updateDashboardStats(scores) {
  document.getElementById("stat-total-scores").innerText = scores.length;
  let dbmCount = 0;
  let dbrCount = 0;
  let photoCount = 0;
  let streamingCount = 0;
  let manualCount = 0;
  const lampCounts = { HARD: 0, EASY: 0, ASSIST: 0 };

  scores.forEach(s => {
    if (s.battle_type === "DBM") dbmCount++;
    else if (s.battle_type === "DBR") dbrCount++;

    const isStreaming = s.source === "streaming" || s.is_streaming || (typeof s.image_path === "string" && s.image_path.startsWith("stream:"));
    const isPhoto = (s.source === "photo" || Boolean(s.image_path)) && !isStreaming;

    if (isStreaming) {
      streamingCount++;
    } else if (isPhoto) {
      photoCount++;
    } else {
      manualCount++;
    }

    const lamp = (s.true_lamp || s.clear_lamp || "").toUpperCase();
    if (lamp.includes("HARD") || lamp.includes("H-CLEAR")) lampCounts.HARD++;
    else if (lamp.includes("EASY") || lamp.includes("E-CLEAR") || lamp.includes("CLEAR")) lampCounts.EASY++;
    else if (lamp.includes("ASSIST") || lamp.includes("A-CLEAR")) lampCounts.ASSIST++;
  });

  document.getElementById("stat-dbm").innerText = dbmCount;
  document.getElementById("stat-dbr").innerText = dbrCount;
  const photoEl = document.getElementById("stat-photo-scores");
  if (photoEl) photoEl.innerText = photoCount;
  const streamEl = document.getElementById("stat-streaming-scores");
  if (streamEl) streamEl.innerText = streamingCount;
  const manualEl = document.getElementById("stat-manual-lamps");
  if (manualEl) manualEl.innerText = manualCount;

  document.getElementById("stat-hard").innerText = lampCounts.HARD;
  document.getElementById("stat-easy").innerText = lampCounts.EASY;
  document.getElementById("stat-assist").innerText = lampCounts.ASSIST;
}

let currentScoresList = [];

function canonicalLamp(lamp) {
  if (!lamp) return "NO_PLAY";
  const u = String(lamp).trim().toUpperCase();
  if (u === "FC" || u.includes("FULL")) return "FC";
  if (u === "EXH" || u.includes("EX HARD") || u.includes("EX-HARD")) return "EXH";
  if (u === "H-CLEAR" || u.includes("HARD")) return "H-CLEAR";
  if (u === "CLEAR" || u === "NORMAL") return "CLEAR";
  if (u === "E-CLEAR" || u.includes("EASY") || u.includes("E-CLR")) return "E-CLEAR";
  if (u === "A-CLEAR" || u.includes("ASSIST") || u.includes("A-CLR")) return "A-CLEAR";
  if (u === "FAILED" || u.includes("FAIL")) return "FAILED";
  return "NO_PLAY";
}

function openSongModalFromScore(scoreId) {
  const s = (currentScoresList || []).find(item => item.id === scoreId);
  if (!s) return;

  const isDbm = (s.battle_type === "DBM") || (!s.battle_type && s.dbm_tier && s.dbm_tier !== "未划分");
  const diff = s.difficulty || "ANOTHER";
  const diffChar = diff.slice(0, 1);
  const chartId = s.song_id ? `${s.song_id}(${diffChar})` : `#${s.chart_id || s.id}`;
  const rawTitle = s.raw_title || s.base_title || s.title;
  const spNotes = s.sp_notes || (s.notes ? Math.floor(s.notes / 2) : 0);

  const chart = {
    id: chartId,
    chart_id: s.chart_id,
    song_id: s.song_id,
    music_id: s.song_id,
    chart_code: chartId,
    song_key: s.song_key,
    version: s.version,
    version_name: s.version_name,
    song_title: s.title,
    base_title: s.base_title,
    subtitle: s.subtitle || "",
    difficulty: diff,
    level: s.level,
    notes: spNotes,
    raw_title: rawTitle,
    dbr_tier: s.dbr_tier,
    dbr_chapter: s.dbr_chapter,
    dbm_tier: s.dbm_tier,
    dbm_table: s.dbm_table,
    dbm_label: s.dbm_label,
    lamp: canonicalLamp(s.true_lamp || s.clear_lamp),
    score: s.score,
    score_rate: s.score_rate,
    dj_level: s.dj_level,
    image_path: s.image_path,
    source: s.source,
    is_streaming: s.is_streaming,
    has_image: s.has_image,
    is_manual: s.is_manual,
    played_at: s.played_at,
    battle_type: isDbm ? "DBM" : "DBR"
  };

  if (isDbm) {
    const tier = {
      tier: s.dbm_tier || "未划分",
      table_name: s.dbm_table || (s.level ? `☆${s.level} DBM 难易度表` : "DBM 难易度表")
    };
    openDbmModal(chart, tier);
  } else {
    const tier = {
      tier: s.dbr_tier || "未划分",
      chapter: s.dbr_chapter || "未划分"
    };
    openDbrModal(chart, tier);
  }
}

function calcDjLevel(score, maxEx) {
  if (!score || score <= 0 || !maxEx || maxEx <= 0) return null;
  if (score >= Math.ceil((maxEx * 8) / 9)) return "AAA";
  if (score >= Math.ceil((maxEx * 7) / 9)) return "AA";
  if (score >= Math.ceil((maxEx * 6) / 9)) return "A";
  if (score >= Math.ceil((maxEx * 5) / 9)) return "B";
  if (score >= Math.ceil((maxEx * 4) / 9)) return "C";
  if (score >= Math.ceil((maxEx * 3) / 9)) return "D";
  if (score >= Math.ceil((maxEx * 2) / 9)) return "E";
  return "F";
}

function formatDjLevelDiff(score, maxEx) {
  if (!score || score <= 0 || !maxEx || maxEx <= 0) return null;
  const thresholds = [
    { name: "MAX", val: maxEx },
    { name: "AAA", val: Math.ceil((maxEx * 8) / 9) },
    { name: "AA",  val: Math.ceil((maxEx * 7) / 9) },
    { name: "A",   val: Math.ceil((maxEx * 6) / 9) },
    { name: "B",   val: Math.ceil((maxEx * 5) / 9) },
    { name: "C",   val: Math.ceil((maxEx * 4) / 9) },
    { name: "D",   val: Math.ceil((maxEx * 3) / 9) },
    { name: "E",   val: Math.ceil((maxEx * 2) / 9) },
    { name: "F",   val: 0 }
  ];

  let best = thresholds[0];
  let bestAbs = Math.abs(score - best.val);
  for (let i = 1; i < thresholds.length; i++) {
    const t = thresholds[i];
    const absDiff = Math.abs(score - t.val);
    if (absDiff < bestAbs) {
      best = t;
      bestAbs = absDiff;
    }
  }

  if (best.name === "MAX") {
    return `MAX-${Math.max(0, maxEx - score)}`;
  }
  const diff = score - best.val;
  const sign = diff >= 0 ? "+" : "-";
  return `${best.name}${sign}${Math.abs(diff)}`;
}

function renderScores(scores) {
  currentScoresList = scores || [];
  const editable = canEditCurrentProfile();
  const actionTh = document.getElementById("scores-action-th");
  if (actionTh) actionTh.style.display = editable ? "" : "none";
  const tbody = document.getElementById("scores-table-body");
  if (!scores || scores.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="${editable ? 10 : 9}" style="text-align: center; color: var(--text-muted); padding: 2rem;">
          暂无符合筛选条件的存分记录
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = scores.map(s => {
    const lampClass = getLampBadgeClass(s.true_lamp || s.clear_lamp);
    const dateStr = s.played_at ? s.played_at.slice(0, 16).replace("T", " ") : "-";
    const ascrName = value => value === 1 || value === true ? "免盘开启" :
      value === 0 || value === false ? "无免盘" : "免盘状态未知";
    const splitLamp = Number.isInteger(s.lamp_score_id) && s.lamp_score_id !== s.id;
    const value = s.has_ascr;
    const color = value == null ? "var(--text-muted)" : value ? "#bb86fc" : "#00e676";
    const ascrTag = `<span class="badge equiv-ascr-badge" style="color:${color};">${splitLamp ? "EX: " : ""}${ascrName(value)}</span>`;
    const lampSource = splitLamp ? `<span class="badge equiv-ascr-badge" title="最佳灯与最高 EX 来自不同记录">灯: ${ascrName(s.lamp_has_ascr)}</span>` : "";

    const battleBadgeColor = s.battle_type === "DBM" ? "#ffd700" : (s.battle_type === "DP" ? "#ff79c6" : "#00e5ff");
    const battleBadgeText = s.battle_type === "DP" ? "普通 DP" : (s.battle_type || "DBM");
    const isStreaming = s.source === "streaming" || (typeof s.image_path === "string" && s.image_path.startsWith("stream:"));
    const isPhoto = (s.source === "photo" || Boolean(s.image_path)) && !isStreaming;
    const isLocalPhoto = typeof s.image_path === "string" && s.image_path.startsWith("local://");
    const hasPhotoFile = Boolean(s.image_path) && !isStreaming && !isLocalPhoto;

    let sourceBadge = `<span class="badge-source-manual">⚡ 手动点灯</span>`;
    if (isStreaming) {
      sourceBadge = `<span class="badge-source-streaming">🎥 直播流识别</span>`;
    } else if (isPhoto) {
      if (hasPhotoFile) {
        sourceBadge = `<button class="badge-source-photo" onclick="openPhotoModal('${s.image_path}', '${escapeHtml(s.title)}')">📷 照片实录</button>`;
      } else if (isLocalPhoto) {
        sourceBadge = `<span class="badge-source-photo">📱 设备本地识别</span>`;
      } else {
        sourceBadge = `<span class="badge-source-photo">📷 照片实录</span>`;
      }
    }

    const hasScore = Boolean(s.score && s.score > 0);
    const scoreDisplay = hasScore
      ? `<b style="color: var(--text-primary); font-size: 1.05rem;">${s.score}</b> <span style="font-size: 0.8rem; color: var(--text-secondary);">/ ${s.max_ex || "-"}</span>`
      : `<span style="color: var(--text-muted); font-size: 0.85rem;">- (仅点灯)</span>`;

    const hasBadPoor = (s.bad !== null && s.bad !== undefined) && (s.poor !== null && s.poor !== undefined);
    const bpVal = hasBadPoor
      ? (Number(s.bad) + Number(s.poor))
      : ((s.miss_count !== null && s.miss_count !== undefined) ? Number(s.miss_count) : null);
    const cbVal = (s.combo_break !== null && s.combo_break !== undefined) ? Number(s.combo_break) : null;
    let bpCbDisplay = `<span style="color: var(--text-muted);">-</span>`;
    if (bpVal !== null && cbVal !== null) {
      bpCbDisplay = `<b style="color: var(--text-primary);">${bpVal}</b> <span style="color: var(--text-secondary); font-size: 0.85rem;">(${cbVal})</span>`;
    } else if (bpVal !== null) {
      bpCbDisplay = `<b style="color: var(--text-primary);">${bpVal}</b> <span style="color: var(--text-muted); font-size: 0.85rem;">(-)</span>`;
    } else if (cbVal !== null) {
      bpCbDisplay = `<span style="color: var(--text-muted);">-</span> <span style="color: var(--text-secondary); font-size: 0.85rem;">(${cbVal})</span>`;
    }

    const rateNum = (s.score_rate !== null && s.score_rate !== undefined && s.score_rate !== "")
      ? Number(s.score_rate)
      : (hasScore && s.max_ex ? (s.score / s.max_ex) * 100 : null);
    const rateStr = (rateNum !== null && !Number.isNaN(rateNum)) ? `${rateNum.toFixed(2)}%` : null;

    const hasJudges = (s.pgreat !== null && s.pgreat !== undefined);
    const judgesDisplay = hasJudges
      ? `${s.pgreat}/${s.great ?? "-"}/${s.good ?? "-"}/${s.bad ?? "-"}/${s.poor ?? "-"}`
      : `<span style="color: var(--text-muted);">-</span>`;

    const djLevel = s.dj_level || (hasScore && s.max_ex ? calcDjLevel(s.score, s.max_ex) : null);
    const djDiffStr = (hasScore && s.max_ex) ? formatDjLevelDiff(s.score, s.max_ex) : null;
    const djDisplay = (djLevel || djDiffStr || rateStr)
      ? `<div class="dj-level-cell">
           ${djLevel ? `<div class="dj-level-main">${escapeHtml(djLevel)}</div>` : ""}
           ${djDiffStr ? `<div class="dj-level-sub dj-level-diff">${escapeHtml(djDiffStr)}</div>` : ""}
           ${rateStr ? `<div class="dj-level-sub dj-level-rate">${rateStr}</div>` : ""}
         </div>`
      : `<span style="color: var(--text-muted);">-</span>`;

    const diff = s.difficulty || "ANOTHER";
    const diffChar = diff.slice(0, 1);
    const diffBadgeClass = `card-diff-${diffChar}`;

    let tierBadgeHtml = "";
    if (s.battle_type === "DBM" && s.dbm_label) {
      tierBadgeHtml = `<span class="card-sub-tier-label" style="font-size: 0.72rem; padding: 0.1rem 0.35rem;" title="DBM 难易度表档位">${escapeHtml(s.dbm_label)}</span>`;
    } else if (s.battle_type === "DBR" && s.dbr_tier && s.dbr_tier !== "未划分") {
      tierBadgeHtml = `<span class="card-sub-tier-label" style="font-size: 0.72rem; padding: 0.1rem 0.35rem;" title="DBR 难易度表档位">DBR ${escapeHtml(s.dbr_tier)}</span>`;
    } else if (s.dbm_label) {
      tierBadgeHtml = `<span class="card-sub-tier-label" style="font-size: 0.72rem; padding: 0.1rem 0.35rem;" title="DBM 难易度表档位">${escapeHtml(s.dbm_label)}</span>`;
    } else if (s.dbr_tier && s.dbr_tier !== "未划分") {
      tierBadgeHtml = `<span class="card-sub-tier-label" style="font-size: 0.72rem; padding: 0.1rem 0.35rem;" title="DBR 难易度表档位">DBR ${escapeHtml(s.dbr_tier)}</span>`;
    }

    return `
      <tr>
        <td class="score-song-cell" onclick="openSongModalFromScore(${s.id})" title="点击查看难易度谱面卡片浮窗与点灯">
          <div class="score-song-title">
            <span class="score-song-name">${escapeHtml(s.title)}</span>
            <span class="card-diff-badge ${diffBadgeClass}" style="font-size: 0.65rem; padding: 0.1rem 0.3rem;">${diffChar}</span>
            <span class="card-lvl-badge" style="font-size: 0.65rem; padding: 0.1rem 0.3rem;">☆${s.level || "-"}</span>
            ${tierBadgeHtml}
          </div>
          <div style="font-size: 0.8rem; color: var(--text-secondary); margin-top: 3px;">${escapeHtml(s.artist || "-")}</div>
        </td>
        <td class="score-mode-col" title="${escapeHtml(s.mirror_desc || s.mirror_type || "")}">
          <span class="badge score-mode-badge" style="background: ${battleBadgeColor}; color: #000; font-weight: 800;">
            ${battleBadgeText}
          </span>
        </td>
        <td class="score-source-col">${sourceBadge}</td>
        <td class="score-equiv-col" title="${escapeHtml(s.lamp_reason || "")}">
          <div class="equiv-lamp-cell">
            <span class="badge-lamp ${lampClass}">${escapeHtml(s.true_lamp || s.clear_lamp)}</span>
            ${ascrTag}
            ${lampSource}
          </div>
        </td>
        <td class="score-dj-col">${djDisplay}</td>
        <td class="score-ex-col">${scoreDisplay}</td>
        <td class="bp-cb-cell">${bpCbDisplay}</td>
        <td class="score-judges-col" style="font-family: monospace; font-size: 0.8rem;">
          ${judgesDisplay}
        </td>
        <td class="score-date-col">
          <div class="score-date-cell">
            <span>${dateStr.split(" ")[0] || "-"}</span>
            <span>${dateStr.split(" ")[1] || ""}</span>
          </div>
        </td>
        ${editable ? `<td class="score-action-col">
          <button class="btn-secondary" style="padding: 0.25rem 0.55rem; font-size: 0.8rem; color: #ff5252;" onclick="deleteScore(${s.id},${(s.partition_count||0)>1})">删除</button>
        </td>` : ""}
      </tr>
    `;
  }).join("");
}

function getLampBadgeClass(lamp) {
  if (!lamp) return "lamp-clear";
  const l = lamp.toUpperCase();
  if (l.includes("FC") || l.includes("FULL")) return "lamp-fc";
  if (l.includes("EXH") || l.includes("EX HARD")) return "lamp-exh";
  if (l.includes("HARD") || l.includes("H-CLEAR")) return "lamp-hard";
  if (l.includes("EASY") || l.includes("E-CLEAR")) return "lamp-easy";
  if (l.includes("ASSIST") || l.includes("A-CLEAR")) return "lamp-assist";
  if (l.includes("FAILED")) return "lamp-failed";
  return "lamp-clear";
}

async function deleteScore(id, split = false) {
  if (!canEditCurrentProfile()) return;
  if (!confirm(split ? "删除这条最高 EX 所属记录？同谱面的其他 A-SCR 状态会保留。" : "确定删除此条 Battle 成绩记录吗？")) return;
  try {
    await fetch(`/api/scores/${id}`, { method: "DELETE" });
    loadScores();
  } catch (e) {
    alert("删除失败: " + e);
  }
}

// ----------------- TAB 2: SCORE SCANNER -----------------
// High-efficiency client-side image compression:
// Reduces multi-megabyte photos taken by mobile cameras down to ~150-250KB before upload/local OCR,
// preventing massive network latency over tunnels and lowering browser memory usage.
async function storedPhotoDimensions(source) {
  // Read container dimensions without decoding another full bitmap if a
  // small image already fits. JPEG orientation doesn't change maxSide.
  const v=new Uint8Array(await source.slice(0,131072).arrayBuffer());
  if(v.length>=24&&v[0]===0x89&&v[1]===0x50&&v[2]===0x4e&&v[3]===0x47&&
     v[12]===0x49&&v[13]===0x48&&v[14]===0x44&&v[15]===0x52){
    const h=new DataView(v.buffer,v.byteOffset,v.byteLength);
    return [h.getUint32(16),h.getUint32(20)];
  }
  if(v.length<4||v[0]!==0xff||v[1]!==0xd8)return null;
  for(let p=2;p+8<v.length;){
    if(v[p++]!==0xff)return null;
    while(v[p]===0xff)p++;
    const marker=v[p++];
    if(marker===0xda||marker===0xd9)return null;
    if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
    const len=v[p]*256+v[p+1];
    if(len<2||p+len>v.length)return null;
    if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)&&len>=7)
      return [v[p+5]*256+v[p+6],v[p+3]*256+v[p+4]];
    p+=len;
  }
  return null;
}

async function compressImageForUpload(fileOrBlob, maxDimension = 1440, quality = 0.85) {
  if (!fileOrBlob) return fileOrBlob;
  let drawable=null,url=null,canvas=null;
  try {
    if(fileOrBlob.size>0&&fileOrBlob.size<500*1024){
      const dimensions=await storedPhotoDimensions(fileOrBlob).catch(()=>null);
      if(dimensions?.every(n=>n>0&&n<=maxDimension))return fileOrBlob;
    }
    if (typeof createImageBitmap === "function") {
      try {
        drawable=await createImageBitmap(fileOrBlob,{imageOrientation:"from-image"});
      } catch (_) {}
    }
    if(!drawable){
      url=URL.createObjectURL(fileOrBlob);
      drawable=await new Promise((resolve,reject)=>{
        const img=new Image();
        img.onload=()=>resolve(img);
        img.onerror=()=>reject(new Error("图片解码失败"));
        img.src=url;
      });
    }
    const sourceWidth=drawable.naturalWidth||drawable.width, sourceHeight=drawable.naturalHeight||drawable.height;
    if(!sourceWidth||!sourceHeight)return fileOrBlob;
    const maxSide=Math.max(sourceWidth,sourceHeight);
    if(maxSide<=maxDimension&&fileOrBlob.size&&fileOrBlob.size<500*1024)return fileOrBlob;
    const scale=maxSide>maxDimension?maxDimension/maxSide:1;
    const targetW=Math.max(1,Math.round(sourceWidth*scale)), targetH=Math.max(1,Math.round(sourceHeight*scale));
    canvas=document.createElement("canvas");
    canvas.width=targetW;canvas.height=targetH;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    if(!ctx)return fileOrBlob;
    ctx.drawImage(drawable,0,0,targetW,targetH);
    drawable.close?.();
    drawable=null;
    if(url){URL.revokeObjectURL(url);url=null;}
    const compressed=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",quality));
    return compressed&&(compressed.size<(fileOrBlob.size||Infinity)||maxSide>maxDimension)?compressed:fileOrBlob;
  } catch(e) {
    console.warn("Client compression fallback:",e);
    return fileOrBlob; // OCR can try a different decoder, not repeat the same recognition.
  } finally {
    drawable?.close?.();
    if(url)URL.revokeObjectURL(url);
    if(canvas){canvas.width=0;canvas.height=0;}
  }
}

function setupDropZone() {
  const dropZone = document.getElementById("drop-zone");
  const fileInput = document.getElementById("file-input");
  const cameraInput = document.getElementById("camera-input");

  dropZone.addEventListener("dragover", e => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });

  dropZone.addEventListener("dragleave", () => {
    dropZone.classList.remove("dragover");
  });

  dropZone.addEventListener("drop", e => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files.length > 1) {
      handleBatchImageUpload(e.dataTransfer.files);
    } else if (e.dataTransfer.files.length === 1) {
      handleImageUpload(e.dataTransfer.files[0]);
    }
  });

  fileInput.addEventListener("change", e => {
    if (e.target.files.length > 1) {
      handleBatchImageUpload(e.target.files);
    } else if (e.target.files.length === 1) {
      handleImageUpload(e.target.files[0]);
    }
    e.target.value = "";
  });

  if (cameraInput) {
    cameraInput.addEventListener("change", e => {
      if (e.target.files.length > 0) {
        handleImageUpload(e.target.files[0]);
      }
      e.target.value = "";
    });
  }

  document.getElementById("btn-save-score").addEventListener("click", saveCurrentScore);
}

// On-device Browser Canvas: Local Gauge Box Detection (supports both 2P right & 1P left) + Gauge Lower-Half Color Lamp Confirmation
function analyzeGaugeAndMaskCanvas(canvas) {
  try {
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext("2d");
    if (!ctx || w < h || w < 200 || h < 150) {
      return { has_gauge: false };
    }

  // Helper to scan a horizontal side [xStartRatio..xEndRatio] for the Gauge Box above USE OPTION
  function scanSide(xStartRatio, xEndRatio, sideLabel) {
    const sx1 = Math.floor(w * xStartRatio);
    const sx2 = Math.floor(w * xEndRatio);
    const sy1 = Math.floor(h * 0.02);
    const sy2 = sideLabel === "1P" ? Math.floor(h * 0.35) : Math.floor(h * 0.42);
    const sw = sx2 - sx1;
    const sh = sy2 - sy1;
    const refH = sideLabel === "1P" ? (h * 0.33) : (h * 0.32);
    const imgData = ctx.getImageData(sx1, sy1, sw, sh).data;

    const bgMask = new Uint8Array(sw * sh);
    const colHits = new Float32Array(sw);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const idx = (y * sw + x) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];
        const isRedBg = r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85;
        const isGrnBg = g > 16 && g - r >= 6 && g * 10 >= r * 13 && r < 55 && b < 85 && b <= g + 12;
        if (isRedBg || isGrnBg) {
          bgMask[y * sw + x] = isRedBg ? 2 : 1;
          colHits[x]++;
        }
      }
    }

    let frame1P=null, frameUncertain=false;
    function fitGaugeRightFrame1P(){
      // Coarse scan restricted to the right side of the 1P gauge. On FAILED
      // screens the dark-red mask can continue past the player panel; it is
      // used as inside evidence only, never to certify the location of the rim.
      const span=cLast-cFirst;
      if(span<.20*w)return null;
      const xLo=Math.max(cFirst+Math.floor(w*.20),4);
      const xHi=Math.min(sw-5,cLast+Math.floor(w*.025),cFirst+Math.floor(w*.44));
      const dy=Math.max(2,Math.round(w/550));
      const yLo=Math.floor(h*.07)-sy1, yHi=Math.min(sh-5,Math.floor(h*.255)-sy1);
      const ym=(yLo+yHi)/2, candidates=[];
      const value=(x,y)=>{
        const i=(y*sw+x)*4;
        return Math.min(imgData[i],imgData[i+1],imgData[i+2]);
      };
      for(let y=yLo;y<=yHi;y+=dy){
        for(let x=xLo;x<=xHi;x++){
          const ridge=value(x,y);
          if(ridge<68 || ridge<value(x-1,y) || ridge<value(x+1,y))continue;
          if(ridge-Math.max(value(x-3,y),value(x+3,y))<27)continue;
          if(!bgMask[y*sw+x-3]&&!bgMask[y*sw+x-5]&&!bgMask[y*sw+x-8])continue;
          candidates.push([x,y,ridge]);
        }
      }
      if(!candidates.length)return null;
      const bins=new Float32Array(sw);
      let best=null;
      for(let q=-12;q<=12;q++){
        const a=q*.01;bins.fill(0);
        for(const [x,y,v] of candidates){
          const b=Math.round(x-a*(y-ym));
          if(b>=0&&b<sw)bins[b]+=Math.min(v,150);
        }
        for(let b=xLo;b<=xHi;b++){
          const score=bins[b]+.60*((bins[b-1]||0)+(bins[b+1]||0));
          if(!best||score>best.score)best={a,b,score};
        }
      }
      const points=candidates.filter(([x,y])=>Math.abs(x-best.b-best.a*(y-ym))<2);
      const distinct=new Set(points.map(p=>p[1]));
      const scanCount=Math.floor((yHi-yLo)/dy)+1;
      if(distinct.size<scanCount*.48||
         Math.max(...distinct)-Math.min(...distinct)<(yHi-yLo)*.72)return null;
      const n=points.length,mx=points.reduce((z,p)=>z+p[0],0)/n,my=points.reduce((z,p)=>z+p[1],0)/n;
      const denom=points.reduce((z,p)=>z+(p[1]-my)**2,0);
      if(denom<100)return null;
      const a=points.reduce((z,p)=>z+(p[1]-my)*(p[0]-mx),0)/denom;
      if(Math.abs(a)>.14)return null;
      const f=y=>sx1+mx+a*(y-my);
      return {rightCenter:f(ym), rightLine:[[f(yLo),yLo+sy1],[f(yHi),yHi+sy1]],
        support:distinct.size/scanCount, slope:a};
    }

    let cFirst = -1, cLast = -1, activeCols = 0;
    for (let x = 0; x < sw; x++) {
      if (colHits[x] / refH > 0.26) {
        if (cFirst === -1) cFirst = x;
        cLast = x;
        activeCols++;
      }
    }
    if (sideLabel === "1P" && cFirst >= 0) {
      const minW = Math.floor(w * 0.25);
      let gap = 0;
      for (let x = cFirst + minW; x <= cLast; x++) {
        if (colHits[x] / refH < 0.15) {
          gap++;
          if (gap >= 6) {
            cLast = x - gap;
            break;
          }
        } else {
          gap = 0;
        }
      }
      frame1P=fitGaugeRightFrame1P();
      // Never cut a 1P gauge because its color seed is wider than a ratio alone.
      // The silver rim is measured independently of the color's right extent.
      if(frame1P){
        frame1P.seedRight=sx1+cLast;
        const inset=Math.max(1,Math.round(w/720));
        const edge=Math.min(sw-1,Math.round(frame1P.rightCenter-sx1)-inset);
        if(edge>cFirst) cLast=edge;
        frame1P.usedRight=sx1+cLast;
      }else if(cLast-cFirst>Math.floor(w*.345)){
        frameUncertain=true;
      }
    } else if (sideLabel === "2P" && cFirst >= 0 && (cLast - cFirst) > Math.floor(w * 0.345)) {
      const searchLo = Math.max(cFirst, cLast - Math.floor(w * 0.33));
      const searchHi = Math.max(searchLo, cLast - Math.floor(w * 0.28));
      let minVal = Infinity, bestX = searchLo;
      for (let x = searchLo; x <= searchHi; x++) {
        if (colHits[x] < minVal) {
          minVal = colHits[x];
          bestX = x;
        }
      }
      cFirst = bestX;
    }

    const cSpan = Math.max(1, cLast - cFirst + 1);
    const rowHits = new Float32Array(sh);
    let rFirst = -1, rLast = -1, activeRows = 0;
    if (cFirst >= 0 && cLast > cFirst) {
      for (let y = 0; y < sh; y++) {
        let rCount = 0;
        for (let x = cFirst; x <= cLast; x++) {
          if (bgMask[y * sw + x] > 0) rCount++;
        }
        rowHits[y] = rCount / cSpan;
      }
      const minH = Math.floor(cSpan * 0.48);
      let gap = 0;
      for (let y = 0; y < sh; y++) {
        if (rowHits[y] > 0.42) {
          if (rFirst === -1) rFirst = y;
          rLast = y;
          gap = 0;
          activeRows++;
        } else if (rFirst !== -1 && rowHits[y] < 0.18) {
          gap++;
          if (y - rFirst < minH && gap >= 4) {
            rFirst = -1;
            rLast = -1;
            activeRows = 0;
            gap = 0;
          }
        } else {
          gap = 0;
        }
      }
      if (rFirst >= 0) {
        gap = 0;
        for (let y = rFirst + minH; y <= rLast; y++) {
          if (rowHits[y] < 0.18) {
            gap++;
            if (gap >= 3) {
              rLast = y - gap;
              break;
            }
          } else {
            gap = 0;
          }
        }
        let peakRow = 0;
        for (let y = Math.max(rFirst, rLast - 25); y <= rLast; y++) {
          if (rowHits[y] > peakRow) peakRow = rowHits[y];
        }
        if (peakRow >= 0.82) {
          let trim = 0;
          while (rLast > rFirst + minH && trim < 10 && rowHits[rLast] < 0.78) {
            rLast--;
            trim++;
          }
        }
      }
    }
    const candGx1 = sx1 + Math.max(0, cFirst);
    const candGx2 = sx1 + Math.max(10, cLast);
    const candGy1 = sy1 + Math.max(0, rFirst);
    const candGy2 = sy1 + Math.max(10, rLast);
    const candHasGauge = activeRows >= 10 && activeCols >= 15;
    let score = activeRows * activeCols;

    // Discriminate true Gauge Box from dark-red FAILED checkerboard background:
    // 1) Normal/Easy/Assist gauge has a dark-green lower half (bgMask === 1)
    // 2) ALL gauges (including HARD) have the orange "USE OPTION" pill directly below the left ~28% of the box
    if (candHasGauge && cLast > cFirst && rLast > rFirst) {
      let lowGrn = 0, lowTot = 0;
      const yMid = rFirst + Math.floor((rLast - rFirst) * 0.45);
      for (let y = yMid; y <= rLast; y += 2) {
        for (let x = cFirst; x <= cLast; x += 2) {
          lowTot++;
          if (bgMask[y * sw + x] === 1) lowGrn++;
        }
      }
      if (lowTot > 0 && (lowGrn / lowTot) >= 0.25) score *= 2.0;

      const candBw = Math.max(10, candGx2 - candGx1);
      const ox1 = Math.max(0, candGx1);
      const ox2 = Math.min(w, candGx1 + Math.floor(candBw * 0.28));
      const oy1 = Math.min(h - 1, candGy2);
      const oy2 = Math.min(h, candGy2 + Math.max(6, Math.floor(candBw * 0.14)));
      if (ox2 > ox1 + 4 && oy2 > oy1 + 3) {
        const opx = ctx.getImageData(ox1, oy1, ox2 - ox1, oy2 - oy1).data;
        let orangeCnt = 0;
        const oTot = (ox2 - ox1) * (oy2 - oy1);
        for (let i = 0; i < opx.length; i += 4) {
          const or = opx[i], og = opx[i + 1], ob = opx[i + 2];
          if (or > 160 && og > 80 && og < 220 && ob < 95 && or - ob > 85) orangeCnt++;
        }
        if (orangeCnt / oTot >= 0.08) score *= 3.0;
      }
    }

    return {
      hasGauge: candHasGauge,
      score,
      side: sideLabel,
      gx1: candGx1,
      gx2: candGx2,
      gy1: candGy1,
      gy2: candGy2,
      frame1P,frameUncertain
    };
  }

  // Check 2P right side and 1P left side
  const rightCand = scanSide(0.50, 0.98, "2P");
  const leftCand = scanSide(0.01, 0.48, "1P");
  const best = (leftCand.hasGauge && (!rightCand.hasGauge || leftCand.score > rightCand.score)) ? leftCand : rightCand;

  const hasGauge = best.hasGauge;
  const playerSide = best.side;
  const gy1 = hasGauge ? best.gy1 : (playerSide === "1P" ? Math.floor(h * 0.04) : Math.floor(h * 0.175));
  let gy2 = hasGauge ? best.gy2 : (playerSide === "1P" ? Math.floor(h * 0.28) : Math.floor(h * 0.375));
  const gx1 = hasGauge ? best.gx1 : (playerSide === "1P" ? Math.floor(w * 0.02) : Math.floor(w * 0.620));
  const gx2 = hasGauge ? best.gx2 : (playerSide === "1P" ? Math.floor(w * 0.36) : Math.floor(w * 0.925));
  const bw = Math.max(10, gx2 - gx1);

  // Critical safeguard: if only the top red 80%..100% strip was matched (because the lower green half was very dark),
  // enforce the full Gauge Box height right down to above USE OPTION (~0.55 * bw)!
  if (gy2 - gy1 < bw * 0.45) {
    gy2 = Math.max(gy2, Math.min(Math.floor(h * 0.395), gy1 + Math.floor(bw * 0.55)));
  }
  let bh = Math.max(10, gy2 - gy1);

  function medianOf(arr) {
    if (!arr.length) return 0;
    const s = Float32Array.from(arr).sort();
    const m = s.length >> 1;
    return s.length & 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
  }

  // Step 1b: Rectify tilted Gauge Box into an upright horizontal rectangle before measuring!
  // The top 20% of the Gauge Box is always dark red background across its width; fit its slope kTilt (dy/dx)
  // and vertically de-skew each column x by dy = Math.round(kTilt * (x - bw * 0.5)).
  const padY = Math.min(Math.floor(bw * 0.12), gy1, h - gy2);
  const rawY1 = Math.max(0, gy1 - padY);
  const rawY2 = Math.min(h, gy2 + padY);
  const rawH = Math.max(10, rawY2 - rawY1);
  const rawData = ctx.getImageData(gx1, rawY1, bw, rawH).data;

  const xsT = [], ysT = [];
  const ySearchHi = Math.min(rawH - 7, padY + Math.floor(bh * 0.45));
  for (let x = Math.floor(bw * 0.08); x < Math.floor(bw * 0.92); x++) {
    for (let y = 0; y < ySearchHi; y++) {
      let redRun = 0;
      for (let dy = 0; dy < 6; dy++) {
        const i = ((y + dy) * bw + x) * 4;
        const r = rawData[i], g = rawData[i + 1], b = rawData[i + 2];
        if (r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85) redRun++;
      }
      if (redRun >= 5) {
        xsT.push(x);
        ysT.push(y);
        break;
      }
    }
  }

  const xsB = [], ysB = [];
  const yBotLo = Math.max(6, padY + Math.floor(bh * 0.50));
  for (let x = Math.floor(bw * 0.08); x < Math.floor(bw * 0.92); x++) {
    for (let y = rawH - 1; y > yBotLo; y--) {
      let boxRun = 0;
      for (let dy = 0; dy < 6; dy++) {
        const i = ((y - dy) * bw + x) * 4;
        const r = rawData[i], g = rawData[i + 1], b = rawData[i + 2];
        const isRed = r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85;
        const isGrn = g > 16 && g - r >= 6 && g * 10 >= r * 13 && r < 55 && b < 85 && b <= g + 12;
        if (isRed || isGrn) boxRun++;
      }
      if (boxRun >= 5) {
        xsB.push(x);
        ysB.push(y);
        break;
      }
    }
  }

  let kTop = 0, kBot = 0;
  if (xsT.length >= 20) {
    const mid = xsT.length >> 1;
    const xl = medianOf(xsT.slice(0, mid)), yl = medianOf(ysT.slice(0, mid));
    const xr = medianOf(xsT.slice(mid)), yr = medianOf(ysT.slice(mid));
    if (xr > xl + 10) kTop = Math.max(-0.18, Math.min(0.18, (yr - yl) / (xr - xl)));
  }
  if (xsB.length >= 20) {
    const mid = xsB.length >> 1;
    const xl = medianOf(xsB.slice(0, mid)), yl = medianOf(ysB.slice(0, mid));
    const xr = medianOf(xsB.slice(mid)), yr = medianOf(ysB.slice(mid));
    if (xr > xl + 10) kBot = Math.max(-0.18, Math.min(0.18, (yr - yl) / (xr - xl)));
  }

  let kTilt = 0;
  if (Math.abs(kTop) >= 0.045) {
    if (kTop * kBot > 0) {
      kTilt = (kTop + kBot) * 0.5;
    } else {
      kTilt = kTop;
    }
  } else if (Math.abs(kBot) >= 0.045) {
    kTilt = kBot;
  }

  let boxData;
  if (Math.abs(kTilt) >= 0.045) {
    const uData = new Uint8ClampedArray(bw * rawH * 4);
    const xMid = bw * 0.5;
    for (let x = 0; x < bw; x++) {
      const dy = Math.round(kTilt * (x - xMid));
      for (let y = 0; y < rawH; y++) {
        const sy = y + dy;
        if (sy >= 0 && sy < rawH) {
          const dstIdx = (y * bw + x) * 4;
          const srcIdx = (sy * bw + x) * 4;
          uData[dstIdx] = rawData[srcIdx];
          uData[dstIdx + 1] = rawData[srcIdx + 1];
          uData[dstIdx + 2] = rawData[srcIdx + 2];
          uData[dstIdx + 3] = 255;
        }
      }
    }
    const uHits = new Float32Array(rawH);
    let uFirst = -1, uLast = -1;
    for (let y = 0; y < rawH; y++) {
      let rCount = 0, redCount = 0;
      for (let x = 0; x < bw; x++) {
        const i = (y * bw + x) * 4;
        const r = uData[i], g = uData[i + 1], b = uData[i + 2];
        const isRed = r > 34 && r - g >= 20 && r * 10 >= g * 16 && g < 65 && b < 85;
        const isGrn = g > 16 && g - r >= 6 && g * 10 >= r * 13 && r < 55 && b < 85 && b <= g + 12;
        if (isRed || isGrn) {
          rCount++;
          if (isRed) redCount++;
        }
      }
      uHits[y] = rCount / bw;
      if (uFirst === -1) {
        if (redCount / bw > 0.35) {
          uFirst = y;
          uLast = y;
        }
      } else if (uHits[y] > 0.42) {
        uLast = y;
      }
    }
    if (uFirst >= 0 && (uLast - uFirst) >= 20) {
      const minH = Math.floor(bw * 0.48);
      let gap = 0;
      for (let y = uFirst + minH; y <= uLast; y++) {
        if (uHits[y] < 0.18) {
          gap++;
          if (gap >= 3) {
            uLast = y - gap;
            break;
          }
        } else {
          gap = 0;
        }
      }
      if (uLast - uFirst < bw * 0.45) {
        uLast = Math.min(rawH - 1, uFirst + Math.floor(bw * 0.55));
      }
      bh = uLast - uFirst + 1;
      boxData = uData.subarray(uFirst * bw * 4, (uLast + 1) * bw * 4);
    } else {
      boxData = uData.subarray(padY * bw * 4, (padY + bh) * bw * 4);
    }
  } else {
    boxData = rawData.subarray(padY * bw * 4, (padY + bh) * bw * 4);
  }

  // Step 2a: Distinguish Gauge Type strictly by Lower-Half background color (y = 55%..88%, x = 42%..85%)
  const lowR = [], lowG = [];
  for (let y = Math.floor(bh * 0.55); y < Math.floor(bh * 0.88); y += 2) {
    for (let x = Math.floor(bw * 0.42); x < Math.floor(bw * 0.85); x += 2) {
      const i = (y * bw + x) * 4;
      lowR.push(boxData[i]);
      lowG.push(boxData[i + 1]);
    }
  }
  const lowRMean = medianOf(lowR);
  const lowGMean = medianOf(lowG);
  const isHard = lowRMean > lowGMean + 25 && lowRMean > 32;

  // Step 2b: Self-calibrating Red Zone bounds [yRedTop .. borderY] using row medians
  const xLo = Math.floor(bw * 0.30), xHi = Math.floor(bw * 0.75);
  const midR = new Float32Array(bh);
  const midG = new Float32Array(bh);
  for (let y = 0; y < bh; y++) {
    const rRow = [], gRow = [];
    for (let x = xLo; x < xHi; x += 2) {
      const i = (y * bw + x) * 4;
      rRow.push(boxData[i]);
      gRow.push(boxData[i + 1]);
    }
    midR[y] = medianOf(rRow);
    midG[y] = medianOf(gRow);
  }

  let yRedTop = Math.floor(bh * 0.04);
  for (let y = 0; y < bh; y++) {
    if (midR[y] - midG[y] >= 18) {
      yRedTop = y;
      break;
    }
  }

  let borderY = Math.floor(bh * 0.44);
  if (!isHard) {
    for (let y = yRedTop + 9; y < bh; y++) {
      if (midG[y] > midR[y] + 5) {
        borderY = y;
        break;
      }
    }
  }
  const redZoneH = Math.max(10, borderY - yRedTop);
  const borderRatio = Number((redZoneH / Math.max(1, bh - yRedTop)).toFixed(3));

  // Step 2c: Dual-zone Continuous Curve Tracking (using median background reference)
  const midRedBg = (() => {
    const vals = [];
    const yEnd = Math.max(yRedTop + 5, borderY - 5);
    for (let y = yRedTop + 4; y < yEnd; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4]);
      }
    }
    return vals.length ? medianOf(vals) : 80;
  })();

  const midGrnBg = (() => {
    const vals = [];
    for (let y = borderY + 6; y < bh - 6; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4 + 1]);
      }
    }
    return vals.length ? medianOf(vals) : 32;
  })();

  let gaugePct = 65;
  let exactGaugePct = 65.0;
  if (!isHard) {
    const yScanLo = yRedTop + 2;
    const yScanHi = bh - 6;
    const lineBand = Math.max(2, Math.floor(bh * 0.012));

    function lineY(x) {
      let bestY = null, bestV = 60.0;
      for (let y = yScanLo; y < yScanHi; y++) {
        const nearBorder = Math.abs(y - borderY) <= lineBand;
        const i = (y * bw + x) * 4;
        const pr = boxData[i], pg = boxData[i + 1], pb = boxData[i + 2];
        const gV = pg - Math.max(pr, pb) + (pg - midGrnBg);
        const rV = pr - Math.max(pg, pb) + (pr - midRedBg);
        // Only skip the faint border divider for green/weak pixels; a bright red curve
        // sitting right at 80% (on/just above borderY) must still be tracked!
        if (!nearBorder && pg >= 90 && pg - midGrnBg >= 28 && pg >= pr && pg >= pb - 5 && gV >= bestV) {
          bestY = y;
          bestV = gV;
        }
        const rThr = Math.abs(kTilt) >= 0.045 ? 135 : 140;
        const rDiff = Math.abs(kTilt) >= 0.045 ? 30 : 35;
        if (pr >= rThr && pr - midRedBg >= rDiff && (!nearBorder || pr - Math.max(pg, pb) >= 45) && rV >= bestV) {
          bestY = y;
          bestV = rV;
        }
      }
      return bestY;
    }

    const linePts = {};
    const xs = [];
    for (let x = bw - 2; x > Math.floor(bw * 0.5); x--) {
      const ly = lineY(x);
      if (ly !== null) {
        linePts[x] = ly;
        xs.push(x);
      }
    }

    let endY = null;
    let endX = bw - 4;
    const stepTol = Math.max(10, bh * 0.14);
    for (const x of xs) {
      // Check stepwise continuity leftward (allows steep last-second climbs/drops to 100% or 0%
      // without skipping back to an earlier flat valley, while still rejecting isolated 1px border noise!)
      const chain = [linePts[x]];
      let prevY = linePts[x];
      for (let xx = x - 1; xx >= Math.max(0, x - 6) && chain.length < 4; xx--) {
        if (linePts[xx] !== undefined && Math.abs(linePts[xx] - prevY) <= stepTol) {
          chain.push(linePts[xx]);
          prevY = linePts[xx];
        }
      }
      if (chain.length >= 3) {
        // Use the rightmost 2-3 pixels so a steep final climb isn't pulled down by earlier points
        const tip = chain.slice(0, Math.min(3, chain.length)).sort((a, b) => a - b);
        endY = tip[Math.floor(tip.length / 2)];
        endX = x;
        break;
      }
    }

    if (endY !== null) {
      // Measure top red-zone edge and red/green divider AT THE EXACT SAME right-edge column (endX)
      // so camera tilt cancels out completely (0px tilt error on 78% vs 80% ASSIST EASY borderlines!).
      const rx1 = Math.max(0, endX - Math.max(12, Math.floor(bw * 0.08)));
      const rx2 = Math.min(bw, endX + 4);
      let yRedTopLocal = yRedTop;
      let borderYLocal = borderY;
      if (rx2 - rx1 >= 4) {
        const rRight = new Float32Array(bh);
        const gRight = new Float32Array(bh);
        for (let y = 0; y < bh; y++) {
          const rArr = [], gArr = [];
          for (let x = rx1; x < rx2; x++) {
            const idx = (y * bw + x) * 4;
            rArr.push(boxData[idx]);
            gArr.push(boxData[idx + 1]);
          }
          rRight[y] = medianOf(rArr);
          gRight[y] = medianOf(gArr);
        }
        for (let y = 0; y < Math.floor(bh * 0.35); y++) {
          if (rRight[y] - gRight[y] >= 18) { yRedTopLocal = y; break; }
        }
        for (let y = yRedTopLocal + 9; y < Math.floor(bh * 0.75); y++) {
          if (gRight[y] > rRight[y] + 5) { borderYLocal = y; break; }
        }
      }

      const scaleBot = bh - 6;
      const scaleTop = yRedTopLocal;
      const localRedRatio = (borderYLocal - yRedTopLocal) / Math.max(1, bh - yRedTopLocal);
      // Detect EASY GAUGE (red zone ~20-25% height, borderY = 80%)
      // vs ASSIST EASY GAUGE (red zone ~40-44% height, borderY = 60%)!
      const borderPct = Math.max(borderRatio, localRedRatio) >= 0.32 ? 60 : 80;
      if (endY <= borderYLocal) {
        exactGaugePct = borderPct + (100 - borderPct) * (borderYLocal - endY) / Math.max(1, borderYLocal - scaleTop);
      } else {
        exactGaugePct = Math.min(borderPct - 1, borderPct * (scaleBot - endY) / Math.max(1, scaleBot - borderYLocal));
      }
      exactGaugePct = Math.max(0, Math.min(100, exactGaugePct));
      gaugePct = Math.round(exactGaugePct);
    }
  } else {
    gaugePct = 100;
    exactGaugePct = 100.0;
  }

  // IIDX game rule:
  // - EASY / NORMAL gauge (20% red zone, borderRatio < 0.32): passing (not FAILED) guarantees >= 80% -> E-CLEAR!
  // - Only ASSIST EASY gauge (40% red zone, borderRatio >= 0.32, 60% clear line) needs curve height check (>= 79.0% -> E-CLEAR, else A-CLEAR).
  const isAssistGauge = borderRatio >= 0.32;
  const inRedZone = !isHard && (!isAssistGauge || exactGaugePct >= 79.0);

  // Quick CLEAR TYPE red-FAILED check below USE OPTION
  let isFailed = false;
  try {
    const bwNorm = Math.max(0.14, (gx2 - gx1) / w);
    const gy2Norm = gy2 / h;
    const aspect = (w && h) ? (w / h) : (4 / 3);
    const vUnit = Math.min(bwNorm * aspect * 0.725, (0.985 - gy2Norm) / 1.92);
    const cx1 = Math.max(0, Math.floor((gx1 / w + 0.54 * bwNorm) * w));
    const cy1 = Math.max(0, Math.floor((gy2Norm + 0.24 * vUnit) * h));
    const cx2 = Math.min(w, Math.ceil((gx1 / w + 0.90 * bwNorm) * w));
    const cy2 = Math.min(h, Math.ceil((gy2Norm + 0.38 * vUnit) * h));
    if (cx2 > cx1 + 4 && cy2 > cy1 + 4) {
      const cpx = ctx.getImageData(cx1, cy1, cx2 - cx1, cy2 - cy1).data;
      let redOnly = 0;
      const ctot = (cx2 - cx1) * (cy2 - cy1);
      for (let i = 0; i < cpx.length; i += 4) {
        const cr = cpx[i], cg = cpx[i + 1], cb = cpx[i + 2];
        if ((cr > 110 && cr - cb > 45 && cb < 90) || (cr > 165 && cr - cg > 55 && cr - cb > 55)) redOnly++;
      }
      isFailed = redOnly / ctot > 0.024;
    }
  } catch (_) {}

  return {
    has_gauge: hasGauge,
    player_side: playerSide,
    gaugeFrame1P: best.frame1P || null,
    gaugeFrameUncertain: best.frameUncertain===true,
    gauge_box: {
      x1: Number((gx1 / w).toFixed(3)),
      y1: Number((gy1 / h).toFixed(3)),
      x2: Number((gx2 / w).toFixed(3)),
      y2: Number((gy2 / h).toFixed(3))
    },
    border_80_ratio: borderRatio,
    is_hard: isHard,
    is_failed: isFailed,
    green_ratio_bottom: isHard ? 0.0 : 1.0,
    gauge_pct: gaugePct,
    red_zone_spike: 0,
    green_zone_spike: 0,
    in_red_zone: inRedZone
  };
  } catch (err) {
    console.warn("analyzeGaugeAndMaskCanvas error:", err);
    return { has_gauge: false };
  }
}
window.analyzeGaugeAndMaskCanvas = analyzeGaugeAndMaskCanvas;

// ----------------- LIVE CAMERA REAL-TIME AR SCANNER (FULLSCREEN LANDSCAPE) -----------------
let liveMediaStream = null;
let liveScanInterval = null;
let isLiveScanningActive = false;
let isLiveScanInCooldown = false;
let isProcessingFrame = false;
// Rotation modes: 'auto' | 'ccw90' | 'cw90' | 'none'
let liveRotationMode = "auto";

function syncLiveHudOrientation() {
  const wrap = document.getElementById("live-viewport-wrap");
  const rotLabel = document.getElementById("live-rot-label");
  if (!wrap) return;

  const isPortraitScreen = window.innerHeight > window.innerWidth;
  if (liveRotationMode === "auto") {
    // When phone is portrait-locked (height > width), rotate HUD 90deg into full-screen landscape!
    wrap.classList.toggle("landscape-lock", isPortraitScreen);
    if (rotLabel) rotLabel.innerText = isPortraitScreen ? "横屏锁定" : "原生横屏";
  } else if (liveRotationMode === "ccw90" || liveRotationMode === "cw90") {
    wrap.classList.add("landscape-lock");
    if (rotLabel) rotLabel.innerText = liveRotationMode === "ccw90" ? "左横握90°" : "右横握90°";
  } else {
    wrap.classList.remove("landscape-lock");
    if (rotLabel) rotLabel.innerText = "竖屏直拍";
  }
}

window.addEventListener("resize", () => {
  if (isLiveScanningActive) syncLiveHudOrientation();
});

function toggleLiveRotation() {
  const modes = ["auto", "ccw90", "cw90", "none"];
  const idx = modes.indexOf(liveRotationMode);
  liveRotationMode = modes[(idx + 1) % modes.length];
  syncLiveHudOrientation();
}

function drawVideoFrameToCanvas(video, canvas, maxDim = 1024) {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const sw = Math.round(vw * scale);
  const sh = Math.round(vh * scale);

  // Determine rotation needed so output image is upright 16:9 landscape
  let rotDeg = 0;
  if (liveRotationMode === "ccw90") {
    rotDeg = -90;
  } else if (liveRotationMode === "cw90") {
    rotDeg = 90;
  } else if (liveRotationMode === "auto" && vh > vw) {
    // Phone has portrait orientation lock on while held sideways (top to left = -90deg)
    rotDeg = -90;
  }

  const ctx = canvas.getContext("2d");
  if (rotDeg === -90 || rotDeg === 90) {
    canvas.width = sh;
    canvas.height = sw;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotDeg * Math.PI) / 180);
    ctx.drawImage(video, -sw / 2, -sh / 2, sw, sh);
    ctx.restore();
  } else {
    canvas.width = sw;
    canvas.height = sh;
    ctx.drawImage(video, 0, 0, sw, sh);
  }
  // Run on-device local Gauge Box detection + Passport 2-ROI Masking directly in browser Canvas!
  return analyzeGaugeAndMaskCanvas(canvas);
}

async function toggleLiveCameraStream() {
  if (isLiveScanningActive) {
    stopLiveCamera();
  } else {
    await startLiveCamera();
  }
}

function updateLiveHudReadout(data, gaugeInfo) {
  const modeEl = document.getElementById("hud-readout-mode");
  const songEl = document.getElementById("hud-readout-song");
  const lampEl = document.getElementById("hud-readout-lamp");

  if (modeEl) {
    if (data && data.is_battle && data.battle_type) {
      modeEl.innerText = `${data.battle_type} (${data.mirror_type || ""})`;
      modeEl.style.background = data.battle_type === "DBM" ? "#ffd700" : "#00e5ff";
      modeEl.style.color = "#000";
    } else if (!data) {
      modeEl.innerText = "识别 DBM/DBR 中...";
      modeEl.style.background = "rgba(255,255,255,0.1)";
      modeEl.style.color = "#fff";
    }
  }

  if (songEl) {
    if (data && data.title) {
      const diffChar = data.difficulty ? data.difficulty.slice(0, 1) : "A";
      songEl.innerText = `${data.title} (${diffChar} ☆${data.level || "?"})`;
      songEl.style.background = "rgba(0, 230, 118, 0.28)";
      songEl.style.color = "#80ffdb";
    } else if (!data) {
      songEl.innerText = "识别正下方歌名中...";
      songEl.style.background = "rgba(255,255,255,0.1)";
      songEl.style.color = "#fff";
    }
  }

  if (lampEl) {
    let lamp = null;
    if ((data && (data.displayed_lamp === "FAILED" || data.true_lamp === "FAILED")) || (gaugeInfo && gaugeInfo.is_failed)) {
      lamp = "FAILED";
    } else if (data && data.true_lamp) {
      lamp = data.true_lamp;
    } else if (gaugeInfo) {
      lamp = gaugeInfo.is_hard ? "H-CLEAR" : (gaugeInfo.in_red_zone ? "E-CLEAR" : "A-CLEAR");
    }
    if (lamp) {
      const sideStr = (gaugeInfo && gaugeInfo.player_side) ? `${gaugeInfo.player_side} ` : "";
      const bgDesc = gaugeInfo ? (gaugeInfo.is_hard ? "下半红底" : "下半绿底") : "";
      lampEl.innerText = `${sideStr}${lamp}${bgDesc ? ` (${bgDesc})` : ""}`;
      lampEl.style.background = lamp === "FAILED" ? "rgba(120,120,120,0.5)" : (lamp === "H-CLEAR" ? "rgba(255,51,51,0.35)" : (lamp === "E-CLEAR" ? "rgba(0,230,118,0.3)" : "rgba(187,134,252,0.3)"));
      lampEl.style.color = "#fff";
    }
  }
}

let liveSessionCache = {};

function resetLiveSessionCache() {
  liveSessionCache = {
    is_battle: false,
    battle_type: null,
    mirror_type: null,
    mirror_desc: null,
    has_ascr: false,
    displayed_lamp: null,
    true_lamp: null,
    lamp_reason: null,
    song_key: null,
    title: null,
    artist: null,
    difficulty: null,
    level: null,
    notes: null,
    max_ex: null,
    ex_score: null,
    score_rate: null,
    dj_level: null,
    pgreat: null,
    great: null,
    good: null,
    bad: null,
    poor: null,
    fast: null,
    slow: null,
    combo_break: null,
    options: null,
    uploaded_file: null,
    auto_saved: false
  };
}

function mergeIntoLiveSessionCache(data) {
  if (!data) return liveSessionCache;
  const lampRank = { "FAILED": 4, "H-CLEAR": 3, "E-CLEAR": 2, "CLEAR": 2, "A-CLEAR": 1 };
  if (data.true_lamp) {
    const curRank = lampRank[liveSessionCache.true_lamp] || 0;
    const newRank = lampRank[data.true_lamp] || 0;
    if (newRank >= curRank) {
      liveSessionCache.true_lamp = data.true_lamp;
      liveSessionCache.displayed_lamp = data.displayed_lamp || liveSessionCache.displayed_lamp;
      liveSessionCache.lamp_reason = data.lamp_reason || liveSessionCache.lamp_reason;
    }
  }
  if (data.is_battle) {
    liveSessionCache.is_battle = true;
    liveSessionCache.battle_type = data.battle_type || liveSessionCache.battle_type;
    liveSessionCache.mirror_type = data.mirror_type || liveSessionCache.mirror_type;
    liveSessionCache.mirror_desc = data.mirror_desc || liveSessionCache.mirror_desc;
    liveSessionCache.has_ascr = data.has_ascr ?? liveSessionCache.has_ascr;
    liveSessionCache.options = data.options || liveSessionCache.options;
  }
  if (data.song_key && data.title) {
    liveSessionCache.song_key = data.song_key;
    liveSessionCache.title = data.title;
    liveSessionCache.artist = data.artist;
    liveSessionCache.difficulty = data.difficulty;
    liveSessionCache.level = data.level;
    liveSessionCache.notes = data.notes;
    liveSessionCache.max_ex = data.max_ex;
  }
  if (data.ex_score && data.ex_score >= 300) {
    if (!liveSessionCache.ex_score || data.checksum_passed) {
      liveSessionCache.ex_score = data.ex_score;
      liveSessionCache.score_rate = data.score_rate;
      liveSessionCache.dj_level = data.dj_level;
      liveSessionCache.pgreat = data.pgreat ?? liveSessionCache.pgreat;
      liveSessionCache.great = data.great ?? liveSessionCache.great;
      liveSessionCache.good = data.good ?? liveSessionCache.good;
      liveSessionCache.bad = data.bad ?? liveSessionCache.bad;
      liveSessionCache.poor = data.poor ?? liveSessionCache.poor;
      liveSessionCache.fast = data.fast ?? liveSessionCache.fast;
      liveSessionCache.slow = data.slow ?? liveSessionCache.slow;
      liveSessionCache.combo_break = data.combo_break ?? liveSessionCache.combo_break;
    }
  }
  if (data.uploaded_file) {
    liveSessionCache.uploaded_file = data.uploaded_file;
  }
  if (data.auto_saved) {
    liveSessionCache.auto_saved = true;
  }
  liveSessionCache.success = Boolean(
    liveSessionCache.is_battle &&
    liveSessionCache.song_key &&
    liveSessionCache.ex_score >= 300
  );
  return liveSessionCache;
}

async function startLiveCamera() {
  const video = document.getElementById("live-video");
  const wrap = document.getElementById("live-viewport-wrap");
  const btnText = document.getElementById("live-cam-btn-text");
  const icon = document.getElementById("live-cam-icon");
  const toast = document.getElementById("hud-toast");

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      },
      audio: false
    });

    liveMediaStream = stream;
    video.srcObject = stream;
    await video.play();

    wrap.style.display = "block";
    document.body.style.overflow = "hidden";
    syncLiveHudOrientation();
    resetLiveSessionCache();
    updateLiveHudReadout(null, null);

    // Try browser fullscreen + landscape lock where supported
    try {
      if (wrap.requestFullscreen) {
        await wrap.requestFullscreen();
      }
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock("landscape").catch(() => {});
      }
    } catch (_) {}

    btnText.innerText = "关闭全屏实时扫描";
    icon.innerText = "⏹️";
    document.getElementById("btn-toggle-live").classList.add("danger");
    toast.innerHTML = `<span class="hud-dot"></span> 极速快照扫描中：请稳拿对准屏幕，点击中央可一键抓拍`;

    isLiveScanningActive = true;
    isLiveScanInCooldown = false;
    isProcessingFrame = false;

    const canvas = document.createElement("canvas");

    // Adaptive live scan loop: 1 frame at a time, zero request queueing / race condition
    async function executeLiveScanTick() {
      if (!isLiveScanningActive || isLiveScanInCooldown || isProcessingFrame) return;
      if (video.videoWidth === 0 || video.videoHeight === 0 || video.paused) return;

      isProcessingFrame = true;
      try {
        // Run lightweight client-side gauge check (<2ms)
        const gaugeInfo = drawVideoFrameToCanvas(video, canvas, 1080);
        if (gaugeInfo && gaugeInfo.has_gauge) {
          const localLamp = gaugeInfo.is_failed ? "FAILED" : (gaugeInfo.is_hard ? "H-CLEAR" : (gaugeInfo.in_red_zone ? "E-CLEAR" : "A-CLEAR"));
          if (gaugeInfo.gauge_box && gaugeInfo.gauge_box.y1 >= 0.04) {
            mergeIntoLiveSessionCache({ true_lamp: localLamp, displayed_lamp: gaugeInfo.is_failed ? "FAILED" : null });
          }
          const bgHint = gaugeInfo.is_hard ? "下半红底" : "下半绿底";
          toast.innerHTML = `<span class="hud-dot"></span> 🎯 已锁定 ${gaugeInfo.player_side || "2P"} Gauge 框 [${bgHint} -> ${liveSessionCache.true_lamp || localLamp}] · 正在识别结算成绩...`;
        }
        updateLiveHudReadout(liveSessionCache.is_battle ? liveSessionCache : null, gaugeInfo);

        if (!isLiveScanningActive || isLiveScanInCooldown) {
          isProcessingFrame = false;
          return;
        }

        const data = await recognizeIIDXLocally(canvas);
        const merged = mergeIntoLiveSessionCache(data);
        updateLiveHudReadout(merged, gaugeInfo);
        if (merged.success) {
          await onLiveRecognized(merged);
          isProcessingFrame = false;
          return;
        } else if (merged.is_battle) {
          const bStr = `【${merged.battle_type}】`;
          const tStr = merged.title ? `《${merged.title}》` : "";
          toast.innerHTML = `<span class="hud-dot"></span> 🎯 已锁定 ${bStr} ${tStr} · 请对准正下方歌名与右侧成绩区...`;
        }
      } catch (e) {
        console.warn("Live scan frame error:", e);
      } finally {
        isProcessingFrame = false;
      }
    }

    // Schedule next tick cleanly with 320ms spacing, ensuring previous frame is 100% completed
    liveScanInterval = setInterval(() => {
      if (isLiveScanningActive && !isLiveScanInCooldown && !isProcessingFrame) {
        executeLiveScanTick();
      }
    }, 1200);

  } catch (err) {
    alert("无法启动相机: " + err.message + "\n请确保在浏览器弹出授权时点击了「允许访问相机」。");
  }
}

async function captureLiveFrameNow() {
  const video = document.getElementById("live-video");
  const toast = document.getElementById("hud-toast");
  if (!video || !video.videoWidth || isLiveScanInCooldown) return;

  isProcessingFrame = true;
  toast.innerHTML = `⏳ 已定格当前快照 (可放下手机)，正在秒级读取成绩与歌名...`;
  const canvas = document.createElement("canvas");
  const gaugeInfo = drawVideoFrameToCanvas(video, canvas, 1280);
  try { video.pause(); } catch (_) {}
  updateLiveHudReadout(liveSessionCache, gaugeInfo);

  try {
    // Pure device-local OCR (no server CPU load)
    const data = await recognizeIIDXLocally(canvas);

    const merged = mergeIntoLiveSessionCache(data);
    updateLiveHudReadout(merged, gaugeInfo);
    if (merged.success) {
      await onLiveRecognized(merged);
    } else {
      try { video.play(); } catch (_) {}
      const bStr = merged.battle_type ? `【${merged.battle_type}】` : "";
      const tStr = merged.title ? `《${merged.title}》` : "未读出完整歌名";
      toast.innerHTML = `⚠️ 已读出 ${bStr} ${tStr}，请稳拿对准正下方歌名与右侧成绩再点抓拍`;
    }
  } catch (e) {
    try { video.play(); } catch (_) {}
    toast.innerHTML = `❌ 识别异常: ${e.message || e}`;
  } finally {
    isProcessingFrame = false;
  }
}

function stopLiveCamera() {
  if (liveScanInterval) {
    clearInterval(liveScanInterval);
    liveScanInterval = null;
  }
  if (liveMediaStream) {
    liveMediaStream.getTracks().forEach(t => t.stop());
    liveMediaStream = null;
  }
  const video = document.getElementById("live-video");
  if (video) video.srcObject = null;

  try {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  } catch (_) {}

  document.body.style.overflow = "";
  const wrap = document.getElementById("live-viewport-wrap");
  if (wrap) {
    wrap.style.display = "none";
    wrap.classList.remove("landscape-lock");
  }
  document.getElementById("live-cam-btn-text").innerText = "开启横屏全屏实时扫码（免按拍照）";
  document.getElementById("live-cam-icon").innerText = "🎥";
  document.getElementById("btn-toggle-live").classList.remove("danger");

  isLiveScanningActive = false;
  isLiveScanInCooldown = false;
  isProcessingFrame = false;
}

async function onLiveRecognized(data) {
  isLiveScanInCooldown = true;
  isLiveScanningActive = false;
  if (liveScanInterval) {
    clearInterval(liveScanInterval);
    liveScanInterval = null;
  }

  const targetBox = document.getElementById("hud-target-box");
  const toast = document.getElementById("hud-toast");

  targetBox.classList.add("locked");
  if (navigator.vibrate) {
    navigator.vibrate([100, 50, 100]);
  }

  currentRecognizedData = data;
  updateLiveHudReadout(data, null);
  renderScanResult(data);

  toast.innerHTML = `✅ <b>设备本地识别完成</b> · 请在成绩卡片中确认后存入`;

  // Keep fullscreen HUD visible for 1100ms so player clearly sees the recognized DBM/DBR & Song Title before transitioning
  setTimeout(() => {
    targetBox.classList.remove("locked");
    stopLiveCamera();
    const resEl = document.getElementById("scanner-result");
    if (resEl) {
      resEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, 1100);
}

let lastUploadedPhotoFile = null;
let lastScanResultData = null;

async function compressFileToJpegBlob(file, maxDim = 1440, quality = 0.82) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round(img.naturalWidth * ratio));
    const h = Math.max(1, Math.round(img.naturalHeight * ratio));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d").drawImage(img, 0, 0, w, h);
    return await new Promise((resolve, reject) => {
      c.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("JPEG 压缩失败"))), "image/jpeg", quality);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

let batchFailedItems = [];

function buildOcrFeedbackMeta(data, extra = {}) {
  const base = data ? {
    song_key: data.song_key,
    title: data.title,
    difficulty: data.difficulty,
    battle_type: data.battle_type,
    mirror_type: data.mirror_type,
    has_ascr: data.has_ascr,
    is_battle: data.is_battle,
    displayed_lamp: data.displayed_lamp,
    true_lamp: data.true_lamp,
    ex_score: data.ex_score,
    pgreat: data.pgreat,
    great: data.great,
    good: data.good,
    bad: data.bad,
    poor: data.poor,
    fast: data.fast,
    slow: data.slow,
    combo_break: data.combo_break,
    gauge_pct: data.client_gauge && data.client_gauge.gauge_pct,
    border_80_ratio: data.client_gauge && data.client_gauge.border_80_ratio,
    player_side: data.client_gauge && data.client_gauge.player_side,
    gauge_box: data.client_gauge && data.client_gauge.gauge_box,
    debug_messages: data.debug_messages || [],
  } : {};
  return {
    ...base,
    ...extra,
    viewport: `${window.screen ? window.screen.width : 0}x${window.screen ? window.screen.height : 0}`
  };
}

async function uploadSingleBatchFailedItem(idx) {
  const item = batchFailedItems[idx];
  if (!item || item.uploaded) return true;
  const cardBtn = document.getElementById(`batch-fail-fb-btn-${idx}`);
  if (cardBtn) {
    cardBtn.disabled = true;
    cardBtn.innerText = "Uploading...";
  }
  try {
    const blob = await compressFileToJpegBlob(item.file, 1440, 0.82);
    const meta = buildOcrFeedbackMeta(item.data, {
      batch_failed: true,
      file_name: item.fileName || "",
      fail_reason: item.reason || ""
    });
    const fd = new FormData();
    fd.append("image", blob, "discrepancy.jpg");
    fd.append("metadata", JSON.stringify(meta));
    fd.append("note", `[batch failed] ${item.reason || ""}`.trim());
    const res = await fetch("/api/ocr-feedback", { method: "POST", body: fd });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.detail || `HTTP ${res.status}`);
    item.uploaded = true;
    if (cardBtn) {
      cardBtn.innerText = "✅ Uploaded";
      cardBtn.style.color = "#34d399";
    }
    return true;
  } catch (e) {
    if (cardBtn) {
      cardBtn.disabled = false;
      cardBtn.innerText = "Retry upload";
    }
    throw e;
  }
}

async function uploadBatchFailedDiscrepancies() {
  const pendingIndices = batchFailedItems
    .map((it, idx) => (!it.uploaded ? idx : -1))
    .filter((idx) => idx >= 0);
  if (!pendingIndices.length) return;

  const btn = document.getElementById("btn-batch-ocr-feedback");
  const statusEl = document.getElementById("batch-ocr-feedback-status");
  if (btn) btn.disabled = true;
  if (statusEl) {
    statusEl.style.display = "block";
    statusEl.style.color = "var(--text-muted)";
  }

  let okCount = 0;
  let lastErr = "";
  for (let i = 0; i < pendingIndices.length; i++) {
    const idx = pendingIndices[i];
    if (btn) btn.innerText = `Uploading ${i + 1} / ${pendingIndices.length}...`;
    try {
      await uploadSingleBatchFailedItem(idx);
      okCount++;
    } catch (e) {
      lastErr = e.message || String(e);
    }
  }

  const remaining = batchFailedItems.filter((it) => !it.uploaded).length;
  if (btn) {
    if (remaining === 0) {
      btn.innerText = `✅ Uploaded ${batchFailedItems.length} failed photo(s)`;
      btn.disabled = true;
    } else {
      btn.innerText = `📤 Retry ${remaining} remaining failed photo(s)`;
      btn.disabled = false;
    }
  }
  if (statusEl) {
    statusEl.style.display = "block";
    if (remaining === 0) {
      statusEl.style.color = "#34d399";
      statusEl.innerText = `Compressed & uploaded ${okCount} failed photo(s) for OCR tuning — thank you!`;
    } else {
      statusEl.style.color = "#f87171";
      statusEl.innerText = `Uploaded ${okCount}/${pendingIndices.length}. Error: ${lastErr}`;
    }
  }
}

async function uploadOcrFeedback() {
  const btn = document.getElementById("btn-ocr-feedback");
  const statusEl = document.getElementById("ocr-feedback-status");
  const noteEl = document.getElementById("ocr-feedback-note");
  if (!lastUploadedPhotoFile) {
    alert("没有可上传的图片");
    return;
  }
  if (btn) {
    btn.disabled = true;
    btn.innerText = "Compressing & uploading...";
  }
  try {
    const blob = await compressFileToJpegBlob(lastUploadedPhotoFile, 1440, 0.82);
    const meta = lastScanResultData ? {
      song_key: lastScanResultData.song_key,
      title: lastScanResultData.title,
      difficulty: lastScanResultData.difficulty,
      battle_type: lastScanResultData.battle_type,
      mirror_type: lastScanResultData.mirror_type,
      has_ascr: lastScanResultData.has_ascr,
      displayed_lamp: lastScanResultData.displayed_lamp,
      true_lamp: lastScanResultData.true_lamp,
      ex_score: lastScanResultData.ex_score,
      pgreat: lastScanResultData.pgreat,
      great: lastScanResultData.great,
      good: lastScanResultData.good,
      bad: lastScanResultData.bad,
      poor: lastScanResultData.poor,
      fast: lastScanResultData.fast,
      slow: lastScanResultData.slow,
      combo_break: lastScanResultData.combo_break,
      gauge_pct: lastScanResultData.client_gauge && lastScanResultData.client_gauge.gauge_pct,
      border_80_ratio: lastScanResultData.client_gauge && lastScanResultData.client_gauge.border_80_ratio,
      player_side: lastScanResultData.client_gauge && lastScanResultData.client_gauge.player_side,
      debug_messages: lastScanResultData.debug_messages || [],
      viewport: `${window.screen ? window.screen.width : 0}x${window.screen ? window.screen.height : 0}`
    } : {};
    const fd = new FormData();
    fd.append("image", blob, "discrepancy.jpg");
    fd.append("metadata", JSON.stringify(meta));
    fd.append("note", noteEl ? noteEl.value.trim() : "");

    const res = await fetch("/api/ocr-feedback", { method: "POST", body: fd });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.detail || `HTTP ${res.status}`);

    if (btn) btn.innerText = "Uploaded — thank you!";
    if (statusEl) {
      statusEl.style.display = "block";
      statusEl.style.color = "#34d399";
      statusEl.innerText = `Compressed (${Math.round((body.image_bytes || blob.size) / 1024)} KB) & uploaded for OCR tuning.`;
    }
  } catch (e) {
    if (btn) {
      btn.disabled = false;
      btn.innerText = "See discrepancies? Upload so we can improve";
    }
    if (statusEl) {
      statusEl.style.display = "block";
      statusEl.style.color = "#f87171";
      statusEl.innerText = `Upload failed: ${e.message}`;
    }
  }
}
let lastOverlayDataUrl = null;
let lastOverlayFileName = "iidx_dog_result.jpg";

async function renderTierOverlayForPhoto(file, data) {
  const card = document.getElementById("scanner-overlay-card");
  const imgEl = document.getElementById("scanner-overlay-preview");
  const tierTextEl = document.getElementById("scanner-overlay-tier-text");
  if (!card || !imgEl) return;

  card.style.display = "none";
  lastOverlayDataUrl = null;
  if (!file || !data || !data.song_key) return;

  try {
    const q = new URLSearchParams({
      song_key: data.song_key,
      difficulty: data.difficulty || "ANOTHER"
    });
    const res = await fetch(`/api/chart-tier?${q.toString()}`);
    if (!res.ok) return;
    const tierInfo = await res.json();

    const isDbm = (data.battle_type || "").toUpperCase() === "DBM";
    let badgeLabel = "";
    if (isDbm && tierInfo.dbm_label) {
      badgeLabel = tierInfo.dbm_label.replace(/\s+/, " · ");
    } else if (!isDbm && tierInfo.dbr_tier) {
      badgeLabel = `DBR · ${tierInfo.dbr_tier}`;
    } else if (tierInfo.dbr_tier) {
      badgeLabel = `DBR · ${tierInfo.dbr_tier}`;
    } else if (tierInfo.dbm_label) {
      badgeLabel = tierInfo.dbm_label.replace(/\s+/, " · ");
    }

    // Do not render overlay if unclassified (未划分)
    if (!badgeLabel) return;

    const imgUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = imgUrl;
    });
    URL.revokeObjectURL(imgUrl);

    const maxW = 1920;
    const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
    const cw = Math.round(img.naturalWidth * scale);
    const ch = Math.round(img.naturalHeight * scale);

    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, cw, ch);

    // Compact badge matching artist-name height, aligned on the exact artist row directly above ANOTHER/HYPER
    const anchor = data.overlay_anchor || null;
    let fontSize = Math.max(12, Math.round(ch * 0.0155));
    if (anchor && anchor.artist_y0 != null && anchor.artist_y1 != null) {
      const artistPxH = (anchor.artist_y1 - anchor.artist_y0) * ch;
      if (artistPxH > 8 && artistPxH < ch * 0.06) {
        fontSize = Math.max(11, Math.min(Math.round(ch * 0.018), Math.round(artistPxH * 0.80)));
      }
    } else if (anchor && anchor.diff_y0 != null && anchor.diff_y1 != null) {
      const diffPxH = (anchor.diff_y1 - anchor.diff_y0) * ch;
      if (diffPxH > 8 && diffPxH < ch * 0.06) {
        fontSize = Math.max(11, Math.min(Math.round(ch * 0.018), Math.round(diffPxH * 0.78)));
      }
    }
    const padX = Math.max(6, Math.round(fontSize * 0.48));
    const padY = Math.max(2, Math.round(fontSize * 0.18));

    ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    // Replace hard-to-read Unicode circled digits (①-⑳) with a crisp canvas-drawn filled circle + bold numeral
    const circledMatch = badgeLabel.match(/^(.*?)([\u2460-\u2473])(.*)$/);
    let circledInfo = null;
    let contentW = 0;
    let boxH = Math.round(fontSize + padY * 2);
    if (circledMatch) {
      const prefix = circledMatch[1];
      const numStr = String(circledMatch[2].charCodeAt(0) - 0x2460 + 1);
      const suffix = circledMatch[3];
      const prefixW = prefix ? ctx.measureText(prefix).width : 0;
      const suffixW = suffix ? ctx.measureText(suffix).width : 0;
      const circleR = Math.max(7, Math.round(fontSize * (numStr.length > 1 ? 0.62 : 0.56)));
      const gap = Math.max(2, Math.round(fontSize * 0.10));
      contentW = prefixW + (prefix ? gap : 0) + circleR * 2 + (suffix ? gap + suffixW : 0);
      boxH = Math.max(boxH, circleR * 2 + Math.max(4, Math.round(padY * 1.5)));
      circledInfo = { prefix, numStr, suffix, prefixW, circleR, gap };
    } else {
      contentW = ctx.measureText(badgeLabel).width;
    }
    const boxW = Math.round(contentW + padX * 2);

    let bx, by;
    if (anchor && anchor.diff_y0 != null && anchor.diff_x0 != null) {
      const diffTopY = anchor.diff_y0 * ch;
      const diffH = Math.max(12, (anchor.diff_y1 - anchor.diff_y0) * ch);
      // Place vertically centered on the exact artist row
      const artistCy = (anchor.artist_y0 != null && anchor.artist_y1 != null)
        ? ((anchor.artist_y0 + anchor.artist_y1) * 0.5) * ch
        : (diffTopY - diffH * 0.82);
      by = Math.round(artistCy - boxH / 2);
      // Keep bottom cleanly above the difficulty bar
      if (by + boxH > diffTopY - 3) {
        by = Math.round(diffTopY - 3 - boxH);
      }
      // Place horizontally over the left side of ANOTHER/HYPER, nudging left if needed to avoid artist text
      bx = Math.round(anchor.diff_x0 * cw + Math.round(boxW * 0.05));
      if (anchor.artist_x0 != null) {
        const artistLeftX = anchor.artist_x0 * cw;
        const minGap = Math.max(8, Math.round(fontSize * 0.55));
        if (bx + boxW > artistLeftX - minGap) {
          bx = Math.round(artistLeftX - minGap - boxW);
        }
      }
    } else {
      // Fallback using gauge geometry (artist row sits around gy2 + 1.72 * vUnit)
      let anchorCx = cw * 0.285;
      let anchorCy = ch * 0.858;
      const g = data.client_gauge;
      if (g && g.gauge_box) {
        const gx1 = g.gauge_box.x1;
        const gx2 = g.gauge_box.x2;
        const gy2 = g.gauge_box.y2;
        const bw = Math.max(0.14, gx2 - gx1);
        const aspect = (cw && ch) ? (cw / ch) : (4 / 3);
        const vUnit = Math.min(bw * aspect * 0.725, (0.985 - gy2) / 1.92);
        const is2P = g.player_side !== "1P";
        anchorCx = (is2P ? (gx1 - 1.06 * bw) : (gx2 + 0.52 * bw)) * cw;
        anchorCy = Math.min(0.92, gy2 + 1.72 * vUnit) * ch;
      }
      bx = Math.round(anchorCx - boxW / 2);
      by = Math.round(anchorCy - boxH / 2);
    }

    bx = Math.min(cw - boxW - 12, Math.max(12, bx));
    by = Math.min(ch - boxH - 12, Math.max(12, by));
    const radius = Math.round(boxH * 0.26);

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;

    ctx.beginPath();
    ctx.moveTo(bx + radius, by);
    ctx.lineTo(bx + boxW - radius, by);
    ctx.quadraticCurveTo(bx + boxW, by, bx + boxW, by + radius);
    ctx.lineTo(bx + boxW, by + boxH - radius);
    ctx.quadraticCurveTo(bx + boxW, by + boxH, bx + boxW - radius, by + boxH);
    ctx.lineTo(bx + radius, by + boxH);
    ctx.quadraticCurveTo(bx, by + boxH, bx, by + boxH - radius);
    ctx.lineTo(bx, by + radius);
    ctx.quadraticCurveTo(bx, by, bx + radius, by);
    ctx.closePath();

    ctx.fillStyle = "rgba(11, 16, 32, 0.88)";
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.lineWidth = Math.max(1.2, ch * 0.0016);
    ctx.strokeStyle = isDbm ? "#fcd34d" : "#38bdf8";
    ctx.stroke();

    const accentColor = isDbm ? "#fcd34d" : "#38bdf8";
    ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.fillStyle = accentColor;
    ctx.textBaseline = "middle";
    const midY = by + boxH / 2;
    if (circledInfo) {
      let curX = bx + padX;
      if (circledInfo.prefix) {
        ctx.textAlign = "left";
        ctx.fillText(circledInfo.prefix, curX, midY + 0.5);
        curX += circledInfo.prefixW + circledInfo.gap;
      }
      const cx = curX + circledInfo.circleR;
      ctx.beginPath();
      ctx.arc(cx, midY, circledInfo.circleR, 0, Math.PI * 2);
      ctx.fillStyle = accentColor;
      ctx.fill();

      const numFont = Math.max(10, Math.round(fontSize * (circledInfo.numStr.length > 1 ? 0.74 : 0.88)));
      ctx.font = `900 ${numFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
      ctx.fillStyle = "#0b1020";
      ctx.textAlign = "center";
      ctx.fillText(circledInfo.numStr, cx, midY + 0.5);

      if (circledInfo.suffix) {
        curX += circledInfo.circleR * 2 + circledInfo.gap;
        ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillStyle = accentColor;
        ctx.textAlign = "left";
        ctx.fillText(circledInfo.suffix, curX, midY + 0.5);
      }
    } else {
      ctx.textAlign = "left";
      ctx.fillText(badgeLabel, bx + padX, midY + 0.5);
    }
    ctx.restore();

    lastOverlayDataUrl = canvas.toDataURL("image/jpeg", 0.92);
    const safeTitle = String(data.title || "result").replace(/[^a-zA-Z0-9\u3040-\u30ff\u4e00-\u9fff_-]/g, "_").slice(0, 32);
    lastOverlayFileName = `${safeTitle}_${badgeLabel.replace(/\s+/g, "_")}.jpg`;

    imgEl.src = lastOverlayDataUrl;
    if (tierTextEl) tierTextEl.innerText = badgeLabel;
    card.style.display = "block";
  } catch (e) {
    console.warn("Tier overlay generation failed:", e);
  }
}

function downloadTierOverlayPhoto() {
  if (!lastOverlayDataUrl) return;
  const a = document.createElement("a");
  a.href = lastOverlayDataUrl;
  a.download = lastOverlayFileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function handleImageUpload(file) {
  lastUploadedPhotoFile = file;
  const loadingEl = document.getElementById("scanner-loading");
  const batchContainer = document.getElementById("scanner-batch-container");
  if (batchContainer) batchContainer.style.display = "none";
  document.getElementById("scanner-placeholder").style.display = "none";
  document.getElementById("scanner-result").style.display = "none";
  loadingEl.style.display = "block";

  const previewImg = document.getElementById("preview-img");
  const previewWrapper = document.getElementById("preview-wrapper");
  if (previewImg.dataset.objectUrl) URL.revokeObjectURL(previewImg.dataset.objectUrl);
  try {
    file=(await snapshotSelectedPhoto(file)).file;
    lastUploadedPhotoFile=file;
    previewImg.dataset.objectUrl=URL.createObjectURL(file);
    previewImg.src=previewImg.dataset.objectUrl;
  } catch(e){
    loadingEl.style.display="none";
    document.getElementById("scanner-placeholder").style.display="block";
    alert(e.message);
    return;
  }
  previewWrapper.querySelector(".ocr-crop-debug-panel")?.remove();
  const debugEpoch = await prepareOcrCropDebug();
  const showCrops = debugEpoch !== null;
  let cropDebug = null;
  previewWrapper.style.display = "block";

  loadingEl.innerHTML = `
    <div class="spinner" style="width: 40px; height: 40px; margin-bottom: 1.2rem;"></div>
    <div id="local-ocr-status" style="font-size: 0.95rem; color: var(--accent-gold); font-weight: 800; letter-spacing: 0.5px; margin-bottom: 0.4rem;">正在优化并解析成绩图...</div>
    <div style="font-size: 0.88rem; color: var(--text-secondary); line-height: 1.7; text-align: left; max-width: 360px; margin: 0.5rem auto 0;">
      通过本地/服务端 Vision 引擎解析曲名、难度、真灯与判定分数...
    </div>
  `;
  try {
    const status = document.getElementById("local-ocr-status");
    if (status) status.innerText = "正在压缩与预处理照片...";
    const compressedBlob = await compressImageForUpload(file, 1440, 0.85);

    let data = null;
    if (typeof window.recognizeIIDXLocally === "function") {
      if (status) status.innerText = "正在设备本地识别成绩图...";
      data = await recognizeIIDXLocally(compressedBlob, (percent) => {
        if (status) status.innerText = `正在设备本地识别成绩图... ${percent}%`;
      }, showCrops ? value => {
        if (debugEpoch === ocrDebugPermissionEpoch && ocrCropDebugEnabled()) cropDebug = value;
      } : undefined);
    } else {
      throw new Error("浏览器本地识别引擎未加载，请刷新页面重试");
    }

    if (!data) throw new Error("未能完成识别");

    currentRecognizedData = data;
    if (cropDebug && debugEpoch === ocrDebugPermissionEpoch) mountOcrCropDebug(previewWrapper, previewImg.dataset.objectUrl, cropDebug);
    renderScanResult(data);

    if (data.success && data.auto_saved) {
      loadScores();
      const saveBtn = document.getElementById("btn-save-score");
      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerText = "✅ 成绩已自动存入 Battle 库";
        saveBtn.style.backgroundColor = "#00e676";
      }
      const viewDashBtn = document.getElementById("btn-view-dashboard");
      if (viewDashBtn) viewDashBtn.style.display = "inline-block";
    }
  } catch (err) {
    alert("识别失败: " + (err.message || err));
    loadingEl.style.display = "none";
    document.getElementById("scanner-placeholder").style.display = "block";
  }
}

async function saveScoreData(d, {signal, refresh = true} = {}) {
  const payload = {
    song_key: d.song_key || "unknown",
    user_id: getCurrentUserId(),
    style: d.style || "DP",
    difficulty: d.difficulty || "ANOTHER",
    battle_type: d.battle_type || "DBM",
    mirror_type: d.mirror_type || "OFF/MIR",
    mirror_desc: d.mirror_desc,
    has_ascr: d.has_ascr,
    displayed_lamp: d.displayed_lamp,
    true_lamp: d.true_lamp,
    lamp_reason: d.lamp_reason,
    dj_level: d.dj_level || "B",
    score: d.ex_score || 0,
    score_rate: d.score_rate,
    miss_count: d.miss_count,
    pgreat: d.pgreat,
    great: d.great,
    good: d.good,
    bad: d.bad,
    poor: d.poor,
    fast: d.fast,
    slow: d.slow,
    combo_break: d.combo_break,
    play_options: d.options ? d.options.join(", ") : "",
    image_path: d.uploaded_file || "local://device",
    source: "photo"
  };

  const res = await fetch("/api/scores", {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await res.json();
  if (!res.ok || !result.success) {
    const error=new Error(typeof result.detail==="string"?result.detail:"保存成绩失败");
    // FastAPI's request-body validation rejects before the score handler.
    // Other server/network errors may occur after commit: keep those uncertain.
    if(res.status===422&&Array.isArray(result.detail)&&result.detail.length&&
       result.detail.every(item=>Array.isArray(item?.loc)&&item.loc[0]==="body"))error.code="PHOTO_SAVE_REJECTED";
    throw error;
  }
  if (refresh) refreshAfterScoreUpload();
  return result;
}

function refreshAfterScoreUpload() {
  loadScores();
  currentDbrData = null;
  currentDbm9Data = null;
  currentDbm10Data = null;
  currentDbm11Data = null;
}

// Debug observations are delivered only by an in-memory callback; neither the
// original nor the boxes are serialized into score data or feedback metadata.
function canUseOcrCropDebug() {
  return !ocrDebugRolePending && ocrDebugAdminId !== null;
}

function syncOcrCropDebugUI() {
  const allowed = canUseOcrCropDebug();
  const active = allowed && ocrDebugRequested;
  document.documentElement.classList.toggle("ocr-crop-debug-enabled", active);
  document.querySelectorAll(".ocr-crop-debug-admin").forEach(label => { label.hidden = !allowed; });
  document.querySelectorAll(".ocr-crop-debug-toggle").forEach(input => {
    input.checked = active;
    input.disabled = !allowed;
  });
  if (!ocrDebugRequested) {
    document.querySelectorAll(".ocr-crop-debug-panel").forEach(panel => panel.remove());
  }
}

function clearOcrDebugRole() {
  ++ocrDebugRoleVersion;
  ++ocrDebugPermissionEpoch;
  ocrDebugRolePending = false;
  ocrDebugAdminId = null;
  ocrDebugRequested = false;
  syncOcrCropDebugUI();
}

function beginOcrDebugRoleCheck() {
  ocrDebugRolePending = true;
  syncOcrCropDebugUI();
  return ++ocrDebugRoleVersion;
}

function endOcrDebugRoleCheck(version, data) {
  if (version !== ocrDebugRoleVersion) return;
  const nextId = data?.authenticated === true && data.user?.is_admin === true &&
    Number.isSafeInteger(data.user.id) && data.user.id > 0 ? data.user.id : null;
  if (nextId === null || nextId !== ocrDebugAdminId) {
    ocrDebugRequested = false;
    ++ocrDebugPermissionEpoch;
  }
  ocrDebugAdminId = nextId;
  ocrDebugRolePending = false;
  syncOcrCropDebugUI();
}

async function refreshOcrDebugRole() {
  const version = beginOcrDebugRoleCheck();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  let data = null;
  try {
    const response = await fetch("/api/auth/me", {cache: "no-store", signal: controller.signal});
    if (response.ok) data = await response.json();
  } catch (_) {
    // A missing, expired, or unreachable session never enables debug.
  } finally {
    clearTimeout(timer);
    endOcrDebugRoleCheck(version, data);
  }
}

function ocrCropDebugEnabled() {
  return canUseOcrCropDebug() && ocrDebugRequested;
}

function setOcrCropDebug(on) {
  const next = on === true && canUseOcrCropDebug();
  if (next !== ocrDebugRequested) ++ocrDebugPermissionEpoch;
  ocrDebugRequested = next;
  syncOcrCropDebugUI();
}

async function prepareOcrCropDebug() {
  if (!ocrCropDebugEnabled()) return null;
  await refreshOcrDebugRole();
  return ocrCropDebugEnabled() ? ocrDebugPermissionEpoch : null;
}

function mountOcrCropDebug(host, source, debug) {
  if (!host || !source || !ocrCropDebugEnabled()) return;
  const panel = document.createElement("div");
  panel.className = "ocr-crop-debug-panel";
  const title = document.createElement("strong");
  title.textContent = "OCR Debug · 实际裁框（仅在本机）";
  const bar = document.createElement("div");
  bar.className = "ocr-crop-debug-heading";
  bar.append(title);
  const zoom = document.createElement("button");
  zoom.type = "button"; zoom.className = "btn-secondary";
  zoom.textContent = "放大"; zoom.setAttribute("aria-pressed","false");
  bar.append(zoom);
  panel.append(bar);
  const scroller = document.createElement("div");
  scroller.className="ocr-crop-debug-scroll"; panel.append(scroller);
  const frame = document.createElement("div"); frame.className = "ocr-crop-debug-frame"; scroller.append(frame);
  zoom.addEventListener("click",()=>{
    const on=frame.classList.toggle("is-zoomed");
    zoom.textContent=on?"缩小":"放大"; zoom.setAttribute("aria-pressed",String(on));
  });
  const img = new Image();
  img.alt = "显示完整结算画面与 OCR 裁框";
  const isFile = source instanceof Blob;
  const imageUrl = isFile ? URL.createObjectURL(source) : source;
  if (isFile) {
    img.addEventListener("load",()=>URL.revokeObjectURL(imageUrl),{once:true});
    img.addEventListener("error",()=>URL.revokeObjectURL(imageUrl),{once:true});
  }
  img.src = imageUrl; frame.append(img);
  if (debug?.width && debug?.height && debug.regions.length) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox",`0 0 ${debug.width} ${debug.height}`);
    svg.setAttribute("preserveAspectRatio","none");
    svg.setAttribute("aria-hidden","true");
    const colors={cyan:"#20f4ff",yellow:"#fff357",orange:"#ffab46",violet:"#e1a5ff",green:"#60ff95",pink:"#ff7fbe"};
    const legend=document.createElement("div");legend.className="ocr-crop-debug-legend";
    for (const r of debug.regions) {
      const projected = Array.isArray(r.points);
      const rect=document.createElementNS(svg.namespaceURI,projected?"polygon":"rect");
      const geometry=projected ? {points:r.points.map(p=>p.join(",")).join(" ")}
        : {x:r.x,y:r.y,width:r.w,height:r.h};
      for (const [name,value] of Object.entries({...geometry,fill:"none",stroke:colors[r.color]||"#fff",
        "stroke-width":r.inner?1:2,"vector-effect":"non-scaling-stroke"})) rect.setAttribute(name,value);
      if (r.inner) rect.setAttribute("stroke-dasharray","2 2");
      rect.setAttribute("data-crop",r.name);
      svg.append(rect);
      if (!r.inner) {
        const key=document.createElement("span");key.style.color=colors[r.color]||"#fff";key.textContent=r.name;
        legend.append(key);
      }
    }
    frame.append(svg);panel.append(legend);
  } else {
    const note=document.createElement("div");
    note.textContent="这张图没有可显示的裁框（可能在定位结算画面时就失败了）。";panel.append(note);
  }
  if(debug?.numeric){
    const n=debug.numeric, format=x=>x??"—";
    const summary=document.createElement("div");summary.className="ocr-crop-debug-values";
    summary.textContent=`EX ${format(n.exScore)}（${n.exSource}，SCORE 首选 ${format(n.visualEx)}） · PGREAT ${format(n.pgreat)} · GREAT ${format(n.great)} · GOOD ${format(n.good)} · BAD ${format(n.bad)} · POOR ${format(n.poor)}`;
    panel.append(summary);
  }
  host.append(panel);
}

// On phone-width screens render at most one full-size debug preview.
  // A closed result keeps only lightweight crop coordinates, not a decoded
  // cabinet image and SVG for every image in a long batch.
function mountBatchOcrCropDebug(host,source,debug) {
  if(!host||!source||!debug||!ocrCropDebugEnabled())return;
  if(!matchMedia("(max-width: 767px)").matches){
    mountOcrCropDebug(host,source,debug);
    return;
  }
  const details=document.createElement("details");
  details.className="ocr-batch-debug-lazy";
  const summary=document.createElement("summary");
  summary.textContent="查看 OCR 裁框";
  summary.setAttribute("data-no-i18n","");
  details.append(summary);
  const content=document.createElement("div");
  details.append(content);
  const clear=element=>{
    for(const image of element.querySelectorAll("img"))image.removeAttribute("src");
    element.replaceChildren();
  };
  details.addEventListener("toggle",()=>{
    if(!details.open){clear(content);return;}
    if(!ocrCropDebugEnabled()){details.open=false;return;}
    for(const other of document.querySelectorAll("#scanner-batch-list details.ocr-batch-debug-lazy[open]"))
      if(other!==details){other.open=false;const panel=other.querySelector("div");if(panel)clear(panel);}
    if(!content.children.length)mountOcrCropDebug(content,source,debug);
  });
  host.append(details);
}

function batchRecognitionFailure(data) {
  if (data?.is_battle === false) return "非 BATTLE 模式成绩图（仅收录 DBM/DBR 双侧成绩）";
  if (!data?.title) return "未能匹配到曲库谱面";
  const fmt = count => Number.isFinite(count) ? String(count) : "未读到";
  const reason = data.ex_score == null ? "EX 数字未读到"
    : data.pgreat == null || data.great == null ? "判定数字不齐"
    : data.ex_score !== data.pgreat * 2 + data.great ? "EX 与判定校验不符"
    : data.max_ex != null && data.ex_score > data.max_ex ? "EX 超过这个谱面的上限"
    : data.ex_score < 300 ? "EX 未达保存门槛" : "未通过成绩校验";
  const script = document.querySelector('script[src*="/local-recognition.js"]');
  const version = script ? new URL(script.src).searchParams.get("v") : null;
  return reason + "（EX " + fmt(data.ex_score) + " · PGREAT " + fmt(data.pgreat) + " · GREAT " + fmt(data.great)
    + (version ? " · OCR " + version : "") + "）";
}

const PHOTO_MODEL_INIT_LIMIT_MS = 105000;
const BATCH_STAGE_LIMIT_MS = Object.freeze({identity:15000, debug:4000, prewarm:25000, decode:22000, ocr:75000, save:20000});
let activePhotoBatch = null;
const submittedPhotoFingerprints = new Map();
const PHOTO_SUBMISSION_STORAGE_PREFIX = "iidx-photo-submission-v1:";
function photoSubmissionKey(fingerprint, userId) {
  return typeof fingerprint==="string" ? `${userId}:${fingerprint}` : fingerprint;
}
function readPhotoSubmission(key) {
  let state=submittedPhotoFingerprints.get(key);
  if(!state&&typeof key==="string"){
    try{state=sessionStorage.getItem(PHOTO_SUBMISSION_STORAGE_PREFIX+key);}catch(_){}
  }
  return state==="saved"||state==="unknown"?state:null;
}
function setPhotoSubmission(key,state) {
  if(state)submittedPhotoFingerprints.set(key,state);
  else submittedPhotoFingerprints.delete(key);
  if(typeof key!=="string")return;
  try{
    if(state)sessionStorage.setItem(PHOTO_SUBMISSION_STORAGE_PREFIX+key,state);
    else sessionStorage.removeItem(PHOTO_SUBMISSION_STORAGE_PREFIX+key);
  }catch(_){} // Memory-only protection when session storage is unavailable.
}

const batchPhotoPreviewUrls = new Set();
function releaseBatchPhotoPreviews(){
  for(const url of batchPhotoPreviewUrls)URL.revokeObjectURL(url);
  batchPhotoPreviewUrls.clear();
}

function endPhotoBatchStage(batch, stop) {
  if (!batch || batch !== activePhotoBatch) return;
  if (stop) batch.stopRequested = true;
  // Once a POST has left the device, let its bounded acknowledgement finish.
  if (batch.phase !== "save") batch.cancelStage?.();
}

function snapshotSelectedPhoto(file) {
  const readWithReader=()=>new Promise((resolve,reject)=>{
    const reader=new FileReader();
    const timer=setTimeout(()=>{
      if(reader.readyState===FileReader.LOADING)reader.abort();
      reject(new Error("读取照片超时"));
    },18000);
    const finish=()=>clearTimeout(timer);
    reader.onload=()=>{finish();resolve(reader.result);};
    reader.onerror=()=>{finish();reject(reader.error||new Error("读取照片失败"));};
    reader.onabort=()=>{finish();reject(new Error("读取照片已中断"));};
    try{reader.readAsArrayBuffer(file);}catch(e){finish();reject(e);}
  });
  return readWithReader().catch(error=>{
    if(typeof file.arrayBuffer!=="function"||/超时|中断/.test(error.message))throw error;
    let timer;
    return Promise.race([file.arrayBuffer(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("读取照片超时")),10000);
    })]).finally(()=>clearTimeout(timer));
  }).then(bytes=>{
    if(!(bytes instanceof ArrayBuffer)||!bytes.byteLength)throw new Error("照片没有可读内容");
    const head=new Uint8Array(bytes,0,Math.min(8,bytes.byteLength));
    const type=head[0]===0x89&&head[1]===0x50&&head[2]===0x4e&&head[3]===0x47?"image/png":
      head[0]===0xff&&head[1]===0xd8?"image/jpeg":file.type;
    return {file:new File([bytes],file.name,{type,lastModified:file.lastModified}),bytes};
  }).catch(error=>{
    const result=new Error("未读取到完整的所选照片；请在相簿打开原图，并只重新选择这一张。");
    result.cause=error;
    throw result;
  });
}

async function photoBatchFingerprint(file, bytes, signal) {
  if (!globalThis.crypto?.subtle) return file;
  if(signal.aborted)throw signal.reason;
  const hash=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
}

function runPhotoBatchStage(batch, phase, work) {
  const labels={identity:"核对照片",debug:"核对调试权限",prewarm:"准备识别模型和曲库",decode:"解码／压缩照片",ocr:"识别结算画面",save:"等待保存回执"};
  const limit=BATCH_STAGE_LIMIT_MS[phase];
  const controller=new AbortController();
  batch.phase=phase;
  batch.step=labels[phase];
  batch.update();
  // Race the promise as well as aborting its signal; not all image/browser
  // APIs can be interrupted. Late results never rejoin this file's workflow.
  return new Promise((resolve,reject)=>{
    const abort=error=>{controller.abort(error);reject(error);};
    let timer, started=performance.now(), kind="scan", scanLeft=limit, modelLeft=PHOTO_MODEL_INIT_LIMIT_MS;
    const arm=()=>{
      clearTimeout(timer);
      started=performance.now();
      timer=setTimeout(()=>{
        const model=kind==="model";
        const error=new Error(phase==="ocr"||phase==="prewarm"
          ? `${model?"模型加载":labels[phase]}超时（${(model?PHOTO_MODEL_INIT_LIMIT_MS:limit)/1000} 秒） · 停在：${batch.step}`
          : `${labels[phase]}超时（${limit/1000} 秒）`);
        if(model)error.code="PHOTO_OCR_MODEL_TIMEOUT";
        abort(error);
      },Math.max(0,kind==="model"?modelLeft:scanLeft));
    };
    arm();
    batch.cancelStage=()=>abort(new Error(batch.stopRequested?"已停止，未提交":"已跳过，未提交"));
    if(batch.stopRequested&&phase!=="save")batch.cancelStage();
    else Promise.resolve().then(()=>{
      if(controller.signal.aborted)throw controller.signal.reason;
      return work(controller.signal, (label,details)=>{
        if(controller.signal.aborted || typeof label!=="string")return;
        const next=(phase==="ocr"||phase==="prewarm")&&details==="model"?"model":"scan";
        if(next!==kind){
          if(kind==="model")modelLeft-=performance.now()-started;
          else scanLeft-=performance.now()-started;
          kind=next;arm();
        }
        if(batch.step!==label){batch.step=label;batch.update();}
      });
    }).then(resolve,reject);
    controller.signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
    // The timeout/cancel race and the work are both handled, even if an
    // uninterruptible browser decoder resolves after the file has advanced.
    batch.stageCleanup=()=>{clearTimeout(timer);batch.cancelStage=null;};
  }).finally(()=>batch.stageCleanup());
}

// A duplicate can still be useful to verify a new recognizer. This path
// cannot enter batch saving (or its manual save/vote UI).
async function recognizeDuplicatePhotoOnly(file, host, button) {
  if(activePhotoBatch)return;
  const batch={phase:null,step:"准备只读识别",stopRequested:false,cancelStage:null,
    update:()=>{status.textContent=batch.step;}};
  const status=document.createElement("div");
  status.dataset.noI18n="";
  status.dataset.photoPreviewState="processing";
  status.textContent=batch.step;
  host.append(status);
  button.disabled=true;
  activePhotoBatch=batch;
  try {
    if(typeof window.prepareIIDXPhotoRecognition==="function"){
      await runPhotoBatchStage(batch,"prewarm",(signal,notify)=>window.prepareIIDXPhotoRecognition(signal,notify));
    }
    const debugEpoch=await runPhotoBatchStage(batch,"debug",()=>prepareOcrCropDebug());
    const source=await runPhotoBatchStage(batch,"decode",()=>compressImageForUpload(file,1440,.85));
    let crops;
    const data=await runPhotoBatchStage(batch,"ocr",(signal,notify)=>recognizeIIDXLocally(
      source,(_,label,detail)=>notify(label,detail),
      debugEpoch===null?undefined:r=>{if(!signal.aborted&&ocrCropDebugEnabled()&&debugEpoch===ocrDebugPermissionEpoch)crops=r;},
      true,signal));
    status.textContent=data?.success
      ? `仅识别，未保存：${data.title??data.song_key??"未知曲目"} · ${data.difficulty??"—"} · EX ${data.ex_score??"—"} · 机显 ${data.displayed_lamp??"—"}／推定 ${data.true_lamp??"—"} · PG/G/GOOD/BAD/POOR ${[data.pgreat,data.great,data.good,data.bad,data.poor].map(x=>x??"—").join("/")} · FAST/SLOW ${data.fast??"—"}/${data.slow??"—"} · CB ${data.combo_break??"—"}`
      : `仅识别，未保存：${batchRecognitionFailure(data)}`;
    if(crops&&ocrCropDebugEnabled()&&debugEpoch===ocrDebugPermissionEpoch){
      const previewUrl=URL.createObjectURL(source);
      host.dataset.debugPhotoUrl=previewUrl;
      batchPhotoPreviewUrls.add(previewUrl);
      mountBatchOcrCropDebug(host,previewUrl,crops);
    }
  }catch(error){status.textContent=`仅识别，未保存：${error?.message||"识别失败"}`;}
  finally{status.dataset.photoPreviewState="complete";activePhotoBatch=null;button.disabled=false;}
}

async function handleBatchImageUpload(fileList, retryUnknownKey=null, reloadModel=false, retainedSnapshots=null) {
  const files = Array.from(fileList);
  if (!files.length || activePhotoBatch) return;
  let eagerRemaining=8*1024*1024;
  const selectedPhotos=retainedSnapshots||files.map(file=>{
    if(file.size>eagerRemaining)return null;
    eagerRemaining-=file.size;
    return snapshotSelectedPhoto(file).then(value=>({value}),error=>({error}));
  });

  const placeholderEl = document.getElementById("scanner-placeholder");
  const singleResultEl = document.getElementById("scanner-result");
  const loadingEl = document.getElementById("scanner-loading");
  const batchContainer = document.getElementById("scanner-batch-container");
  const batchSummary = document.getElementById("scanner-batch-summary");
  const batchList = document.getElementById("scanner-batch-list");
  const previewWrapper = document.getElementById("preview-wrapper");

  if (placeholderEl) placeholderEl.style.display = "none";
  if (singleResultEl) singleResultEl.style.display = "none";
  if (loadingEl) loadingEl.style.display = "none";
  if (previewWrapper) previewWrapper.style.display = "none";
  if (batchContainer) batchContainer.style.display = "block";
  releaseBatchPhotoPreviews();
  if (batchList) batchList.innerHTML = "";

  let savedCount = 0;
  let skippedCount = 0;
  let doneCount = 0, unknownCount = 0, duplicateCount = 0;
  const retryable = [];
  const seen = new Set();
  const userId=getCurrentUserId();
  const batch = {phase:null,step:"准备照片",startupError:null,stopRequested:false,cancelStage:null,update:null};
  activePhotoBatch=batch;
  const batchRecognizedItems = [];
  batchFailedItems = [];

  const updateSummary = (inProgress = true) => {
    if (!batchSummary) return;
    const progressPercent = Math.min(100, Math.round((doneCount / files.length) * 100));
    const jumpPillsHtml = batchRecognizedItems.length > 1 ? `
      <div style="display: flex; gap: 0.4rem; flex-wrap: wrap; margin-top: 0.8rem; border-top: 1px solid var(--border-color); padding-top: 0.6rem;">
        <span style="font-size: 0.78rem; color: var(--text-muted); align-self: center;">快捷定位:</span>
        ${batchRecognizedItems.map((item, idx) => `
          <button type="button" class="btn-secondary" style="font-size: 0.75rem; padding: 0.25rem 0.6rem; border-radius: 4px;" onclick="document.getElementById('batch-card-${idx}').scrollIntoView({ behavior: 'smooth', block: 'center' })">
            #${idx + 1} ${escapeHtml(item.title || '曲目')}
          </button>
        `).join('')}
      </div>
    ` : '';

    if (inProgress) {
      batchSummary.innerHTML = `
        <div style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 10px; padding: 1.1rem; box-shadow: 0 4px 12px rgba(0,0,0,0.3);">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap;">
            <div style="display: flex; align-items: center; gap: 0.8rem;">
              <span class="spinner" style="display: inline-block; width: 22px; height: 22px;"></span>
              <div>
                <div style="font-weight: 800; color: #fff; font-size: 1.05rem;">正在批量解析成绩图 (${doneCount} / ${files.length})... ${progressPercent}%</div>
                <div style="font-size: 0.82rem; color: var(--text-secondary); margin-top: 0.2rem;">
                  已识别存入 ${savedCount} 首 · ${batch.phase==="prewarm"?"开始前":`第 ${Math.min(doneCount+1,files.length)} 张`} · ${escapeHtml(batch.step)}
                </div>
              </div>
            </div>
            <div style="font-size: 0.82rem; color: var(--accent-cyan); font-weight: 700;">
              <button type="button" id="batch-skip-photo" class="btn-secondary" ${(batch.phase==="save"||batch.phase==="prewarm")?"disabled":""}>跳过这张</button>
              <button type="button" id="batch-stop-photos" class="btn-secondary" ${batch.stopRequested?"disabled":""}>停止剩余</button>
            </div>
          </div>
          ${jumpPillsHtml}
        </div>
      `;
    } else {
      batchSummary.innerHTML = `
        <div style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 10px; padding: 1.1rem; box-shadow: 0 4px 12px rgba(0,0,0,0.3);">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap;">
            <div>
              <div style="font-weight: 800; color: #fff; font-size: 1.1rem; display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap;">
                <span>${batch.stopRequested?"已停止":batch.startupError?"未开始识别":"🎉 批量解析完成"}（处理 ${doneCount} / ${files.length} 张）</span>
                <span style="font-size: 0.8rem; background: rgba(0,230,118,0.2); color: #00e676; border: 1px solid #00e676; padding: 2px 8px; border-radius: 4px; font-weight: 700;">
                  ✅ 成功存入 ${savedCount} 首
                </span>
                ${skippedCount > 0 ? `<span>跳过 ${skippedCount} 张</span>` : ''}
                ${duplicateCount ? `<span>重复照片 ${duplicateCount} 张</span>` : ''}
                ${unknownCount ? `<span>保存结果未知 ${unknownCount} 张，请先核对成绩列表</span>` : ''}
              </div>
              <div ${batch.startupError?"data-no-i18n":""} style="font-size: 0.84rem; color: var(--text-secondary); margin-top: 0.35rem;">
                ${batch.startupError?escapeHtml(batch.startupError):"💬 所有识别结果已在下方全部展开，您可以逐个查看判定数据，并在各曲卡片内直接输入评语与提案定级。"}
              </div>
            </div>
            <div style="display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center;">
              ${batchFailedItems.length > 0 ? `
                <button type="button" id="btn-batch-ocr-feedback" class="btn-secondary" style="font-size: 0.8rem; padding: 0.45rem 0.9rem; border-color: rgba(255,152,0,0.6); color: #ffb74d;" onclick="uploadBatchFailedDiscrepancies()" data-no-i18n>
                  📤 Upload ${batchFailedItems.length} failed photo(s) as discrepancies
                </button>
              ` : ''}
              ${retryable.length?`<button type="button" id="batch-retry-not-sent" class="btn-secondary" data-no-i18n>重试 ${retryable.length} 张未提交照片</button>`:""}
              ${batch.startupError&&retryable.length&&typeof window.prepareIIDXPhotoRecognition==="function"?`<button type="button" id="batch-reload-model" class="btn-secondary" data-no-i18n>重新加载识别模型并重试</button>`:""}
              <button type="button" class="btn-secondary" style="font-size: 0.8rem; padding: 0.45rem 0.9rem;" onclick="clearBatchScanResults()">
                🗑️ 清空列表
              </button>
            </div>
          </div>
          <div id="batch-ocr-feedback-status" style="display: none; font-size: 0.76rem; margin-top: 0.5rem;"></div>
          ${jumpPillsHtml}
        </div>
      `;
    }
  };

  batch.update=()=>{
    updateSummary(doneCount<files.length && !batch.startupError && !(batch.stopRequested&&!batch.phase));
    document.getElementById("batch-skip-photo")?.addEventListener("click",()=>endPhotoBatchStage(batch,false));
    document.getElementById("batch-stop-photos")?.addEventListener("click",()=>endPhotoBatchStage(batch,true));
    document.getElementById("batch-retry-not-sent")?.addEventListener("click",()=>handleBatchImageUpload(retryable,
      batch.startupError?retryUnknownKey:null,false,batch.startupError?selectedPhotos:null));
    document.getElementById("batch-reload-model")?.addEventListener("click",()=>handleBatchImageUpload(
      retryable,retryUnknownKey,true,selectedPhotos));
  };
  batch.update();

  const problem=(file, preview, reason, data, debug, reportable, unknownKey=null, duplicate=false)=>{
    let index=null;
    if(reportable){
      index=batchFailedItems.length;
      batchFailedItems.push({file,fileName:file.name,reason,data,uploaded:false});
    }
    appendBatchSkippedCard(file.name,preview,reason,index,debug?{cropDebug:debug}:null,
      unknownKey!==null?"保存结果未知":duplicate?"重复照片":"未能存入");
    const last=batchList?.lastElementChild;
    if(last){
      last.dataset.batchPhotoIndex=String(doneCount+1);
      if(duplicate){
        const button=document.createElement("button");
        button.type="button";button.className="btn-secondary";
        button.textContent="重新识别（不保存）";
        button.dataset.noI18n="";
        let host;
        button.addEventListener("click",()=>{
          if(activePhotoBatch)return;
          const previousUrl=host?.dataset.debugPhotoUrl;
          if(previousUrl){URL.revokeObjectURL(previousUrl);batchPhotoPreviewUrls.delete(previousUrl);}
          host?.remove();
          host=document.createElement("div");
          last.appendChild(host);
          recognizeDuplicatePhotoOnly(file,host,button);
        });
        last.appendChild(button);
      }
      if(unknownKey!==null){
        const button=document.createElement("button");
        button.type="button";button.className="btn-secondary";
        button.textContent="核对后重试此图";
        button.addEventListener("click",()=>{
          if(activePhotoBatch)return;
          if(getCurrentUserId()!==userId||readPhotoSubmission(unknownKey)!=="unknown")return;
          if(window.confirm("请先到成绩列表确认这张没有存入。确定没有该成绩，要只重试这张照片吗？")){
            handleBatchImageUpload([file],unknownKey);
          }
        });
        last.appendChild(button);
      }
    }
  };

  try {
    try {
      // An already-open/cached tab can still have the previous recognizer.
      // Keep its legacy entry functional instead of requiring a mid-batch reload.
      if(typeof window.prepareIIDXPhotoRecognition==="function"){
        await runPhotoBatchStage(batch,"prewarm",(signal,notify)=>window.prepareIIDXPhotoRecognition(signal,notify,reloadModel));
      }
    } catch(error) {
      const detail=typeof error==="string"?error:
        (typeof error?.message==="string"&&error.message?error.message:String(error??"未知错误"));
      if(!batch.stopRequested)batch.startupError=`识别未启动：${batch.step}失败 · ${detail}。这批照片都未提交。`;
      retryable.push(...files);
      // Keep the bounded picker snapshots for a startup retry. No photo was
      // decoded/recognized/submitted in this batch yet.
      if(batch.stopRequested)selectedPhotos.fill(null);
      return;
    } finally {
      batch.phase=null;
    }
    for (const [sourceIndex,rawFile] of files.entries()) {
      if (batch.stopRequested) {selectedPhotos[sourceIndex]=null;retryable.push(rawFile);continue;}
      let cropDebug=null, previewUrl="", data=null, fingerprint=null, submissionKey=null, debugEpoch=null, saveStarted=false;
      const safeDebug=()=>cropDebug && debugEpoch===ocrDebugPermissionEpoch && ocrCropDebugEnabled()?cropDebug:null;
      try {
        let stableFile;
        fingerprint=await runPhotoBatchStage(batch,"identity",async signal=>{
          const staged=selectedPhotos[sourceIndex] ? await selectedPhotos[sourceIndex] : {value:await snapshotSelectedPhoto(rawFile)};
          selectedPhotos[sourceIndex]=null;
          if(staged.error)throw staged.error;
          stableFile=staged.value.file;
          return photoBatchFingerprint(rawFile,staged.value.bytes,signal);
        });
        submissionKey=photoSubmissionKey(fingerprint,userId);
        const known=readPhotoSubmission(submissionKey);
        if(known==="unknown"&&submissionKey!==retryUnknownKey){
          unknownCount++;
          problem(typeof submissionKey==="string"?stableFile:rawFile,previewUrl,"曾提交但未确认；请先核对成绩。本次没重复提交。",null,null,false,submissionKey);
          continue;
        }
        if(known==="saved"||seen.has(fingerprint)){
          duplicateCount++;
          problem(stableFile,previewUrl,known==="saved"?"这张原图在本标签页已确认保存；本次未重复提交。":"与本批较早的照片内容完全相同，只处理一次。",null,null,false,null,true);
          continue;
        }
        seen.add(fingerprint);
        debugEpoch=await runPhotoBatchStage(batch,"debug",()=>prepareOcrCropDebug());
        const source=await runPhotoBatchStage(batch,"decode",()=>compressImageForUpload(stableFile,1440,.85));
        try {
          previewUrl=URL.createObjectURL(source);
          batchPhotoPreviewUrls.add(previewUrl);
        } catch(_){}
        if(typeof window.recognizeIIDXLocally!=="function")throw new Error("浏览器本地识别引擎未加载");
        data=await runPhotoBatchStage(batch,"ocr",(signal,notify)=>recognizeIIDXLocally(source,(_,label,details)=>notify(label,details),debugEpoch===null?undefined:value=>{
          if(!signal.aborted && debugEpoch===ocrDebugPermissionEpoch && ocrCropDebugEnabled())cropDebug=value;
        },true,signal));
        if(!data?.success||!data?.is_battle||!data.ex_score){
          skippedCount++;
          retryable.push(rawFile);
          problem(stableFile,previewUrl,batchRecognitionFailure(data),data,safeDebug(),true);
          continue;
        }

        await runPhotoBatchStage(batch,"save",signal=>{
          if(getCurrentUserId()!==userId)throw new Error("批处理期间已切换账号，未提交。请重新选择照片。");
          saveStarted=true;
          setPhotoSubmission(submissionKey,"unknown");
          return saveScoreData(data,{signal,refresh:false});
        });
        setPhotoSubmission(submissionKey,"saved");
        data.auto_saved=true;
        const itemIdx=batchRecognizedItems.length;
        data._previewUrl=previewUrl;
        data._fileName=rawFile.name;
        batchRecognizedItems.push(data);
        savedCount++;
        appendBatchResultCard(data,itemIdx,safeDebug()?{cropDebug:safeDebug()}:null);
        const last=batchList?.lastElementChild;
        if(last) last.dataset.batchPhotoIndex=String(doneCount+1);
      } catch (e) {
        if(saveStarted&&e.code==="PHOTO_SAVE_REJECTED"){
          const priorUnknown=submissionKey===retryUnknownKey;
          if(!priorUnknown)setPhotoSubmission(submissionKey,null);
          skippedCount++;
          if(!priorUnknown)retryable.push(rawFile);
          problem(rawFile,previewUrl,`本次成绩未提交：${e.message}${priorUnknown?"。上次保存结果仍未知。":""}`,data,safeDebug(),false,priorUnknown?submissionKey:null);
        }else if(saveStarted && readPhotoSubmission(submissionKey)==="unknown"){

          unknownCount++;
          problem(rawFile,previewUrl,`保存结果未知：${e.message||"没有收到保存回执"}。未自动重试，请先核对成绩列表。`,null,safeDebug(),false,submissionKey);
        } else if(!saveStarted){
          skippedCount++;
          retryable.push(rawFile);
          problem(rawFile,previewUrl,e.message||"识别未完成，未提交",data,safeDebug(),!batch.stopRequested);
        } else {
          console.error("Batch result card error after verified save:",e);
        }
      } finally {
        batch.phase=null;
        doneCount++;
        batch.update();
      }
    }
  } finally {
    activePhotoBatch=null;
    batch.phase=null;
    batch.update();
    if(savedCount||unknownCount)refreshAfterScoreUpload();
  }
}

function appendBatchResultCard(data, idx, debug) {
  const batchList = document.getElementById("scanner-batch-list");
  if (!batchList) return;

  const card = document.createElement("div");
  card.className = "result-card batch-result-card";
  card.id = `batch-card-${idx}`;
  card.style.marginBottom = "1.2rem";

  const lamp = data.true_lamp || data.displayed_lamp || "CLEAR";
  const lampClass = getLampBadgeClass(lamp);
  const photoUrl = data._previewUrl || (data.uploaded_file && !data.uploaded_file.startsWith("local://") ? data.uploaded_file : "");
  const containerId = `batch-tier-vote-${idx}`;

  card.innerHTML = `
    <!-- Top Header with Photo Thumbnail & Song Meta -->
    <div style="display: flex; gap: 1rem; align-items: flex-start; margin-bottom: 0.8rem;">
      ${photoUrl ? `
        <div style="width: 105px; height: 75px; flex-shrink: 0; border-radius: 6px; overflow: hidden; background: #000; border: 1px solid var(--border-color); cursor: pointer;" onclick="openPhotoModal('${escapeHtml(photoUrl)}', '${escapeHtml(data.title)}')">
          <img src="${escapeHtml(photoUrl)}" style="width: 100%; height: 100%; object-fit: cover;" alt="Score photo" title="点击查看大图">
        </div>
      ` : ''}
      <div style="flex: 1; min-width: 0;">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;">
          <h3 style="font-size: 1.15rem; font-weight: 800; margin: 0; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            ${escapeHtml(data.title || '未知曲目')}
          </h3>
          <span class="badge-lamp ${lampClass}">${escapeHtml(lamp)}</span>
        </div>
        <div style="font-size: 0.8rem; color: var(--text-secondary); margin-top: 0.2rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          ${escapeHtml(data.artist || '-')}
        </div>
        <div class="badges-row" style="margin-top: 0.4rem; display: flex; gap: 0.4rem; flex-wrap: wrap;">
          <span class="badge" style="background-color: #ffd700; color: #000; font-weight: 700;">${escapeHtml(data.battle_type || 'DBM')} (${escapeHtml(data.mirror_desc || data.mirror_type || '右M')})</span>
          ${data.has_ascr ? '<span class="badge" style="background-color: #bb86fc; color: #000;">免盘开启</span>' : ''}
          <span class="badge badge-diff">${escapeHtml(data.style || 'DP')} ${escapeHtml(data.difficulty || '')} ${data.level ? '☆' + data.level : ''}</span>
          ${data.notes ? `<span class="badge" style="background-color: rgba(255,255,255,0.08);">${data.notes} NOTES</span>` : ''}
          ${data.auto_saved ? '<span class="badge" style="background-color: rgba(0,230,118,0.2); color: #00e676; border: 1px solid #00e676;">✅ 已存入 Battle 库</span>' : ''}
        </div>
      </div>
    </div>

    <!-- Stats Grid -->
    <div class="score-stats-grid" style="margin-bottom: 0.8rem;">
      <div class="score-stat-box">
        <div class="score-stat-label">EX SCORE</div>
        <div class="score-stat-num" style="color: var(--accent-cyan); font-size: 1.25rem;">${data.ex_score ?? '-'}</div>
      </div>
      <div class="score-stat-box">
        <div class="score-stat-label">DJ LEVEL</div>
        <div class="score-stat-num" style="color: var(--accent-gold); font-size: 1.25rem;">${data.dj_level ?? '-'}</div>
      </div>
      <div class="score-stat-box">
        <div class="score-stat-label">达成率 / MAX</div>
        <div class="score-stat-num" style="font-size: 1.05rem;">
          ${data.score_rate != null ? data.score_rate + '%' : '-'}
          ${data.max_ex ? `<span style="font-size: 0.72rem; color: var(--text-muted);">/ ${data.max_ex}</span>` : ''}
        </div>
      </div>
      <div class="score-stat-box">
        <div class="score-stat-label">判定明细 (PG/GR/GD/BD/PR)</div>
        <div class="score-stat-num" style="font-size: 0.85rem; font-family: monospace; color: #fff;">
          ${data.pgreat ?? '-'} / ${data.great ?? '-'} / ${data.good ?? '-'} / ${data.bad ?? '-'} / ${data.poor ?? '-'}
        </div>
      </div>
    </div>

    <!-- Tier Voting & Comment Section directly inside this card! -->
    <div id="${containerId}" class="tier-vote-container" style="margin-top: 0.6rem; border-top: 1px solid var(--border-color); padding-top: 0.8rem;"></div>
  `;

  if (debug) mountBatchOcrCropDebug(card, photoUrl, debug.cropDebug);
  batchList.appendChild(card);

  // Immediately load Tier Voting & Comments for this song!
  if (data.song_key && data.difficulty) {
    const tableType = data.battle_type || "DBM";
    loadChartVotesAndRender(containerId, data.song_key, data.difficulty, tableType, true);
  }
}

function appendBatchSkippedCard(fileName, previewUrl, reason, failIdx, debug, label="未能存入") {
  const batchList = document.getElementById("scanner-batch-list");
  if (!batchList) return;

  const card = document.createElement("div");
  card.className = "result-card";
  card.style.cssText = "margin-bottom: 1.2rem; border-left: 4px solid #ff5252; opacity: 0.9;";

  card.innerHTML = `
    <div style="display: flex; gap: 1rem; align-items: center; flex-wrap: wrap;">
      ${previewUrl ? `
        <div style="width: 80px; height: 55px; flex-shrink: 0; border-radius: 4px; overflow: hidden; background: #000; border: 1px solid var(--border-color); cursor: pointer;" onclick="openPhotoModal('${escapeHtml(previewUrl)}', '${escapeHtml(fileName)}')">
          <img src="${escapeHtml(previewUrl)}" style="width: 100%; height: 100%; object-fit: cover;" alt="Skipped photo">
        </div>
      ` : ''}
      <div style="flex: 1; min-width: 160px;">
        <div style="font-weight: 700; color: #ff5252; font-size: 0.95rem;">
          ⚠️ ${escapeHtml(label)}: ${escapeHtml(fileName || '照片')}
        </div>
        <div style="font-size: 0.82rem; color: var(--text-secondary); margin-top: 0.25rem;">
          ${escapeHtml(reason || '未通过校验')}
        </div>
      </div>
      ${typeof failIdx === "number" ? `
        <button type="button" id="batch-fail-fb-btn-${failIdx}" class="btn-secondary" style="font-size: 0.75rem; padding: 0.35rem 0.65rem; white-space: nowrap;" onclick="uploadSingleBatchFailedItem(${failIdx}).catch(e => alert('Upload failed: ' + e.message))" data-no-i18n>
          Upload discrepancy
        </button>
      ` : ''}
    </div>
  `;
  if (debug) mountBatchOcrCropDebug(card, previewUrl, debug.cropDebug);
  for(const img of card.querySelectorAll("img"))img.addEventListener("error",()=>img.remove(),{once:true});
  batchList.appendChild(card);
}

function clearBatchScanResults() {
  if (activePhotoBatch) return;
  releaseBatchPhotoPreviews();
  batchFailedItems = [];
  const batchContainer = document.getElementById("scanner-batch-container");
  const batchList = document.getElementById("scanner-batch-list");
  const batchSummary = document.getElementById("scanner-batch-summary");
  const placeholderEl = document.getElementById("scanner-placeholder");
  const singleResultEl = document.getElementById("scanner-result");
  const previewWrapper = document.getElementById("preview-wrapper");

  if (batchContainer) batchContainer.style.display = "none";
  if (batchList) batchList.innerHTML = "";
  if (batchSummary) batchSummary.innerHTML = "";
  if (singleResultEl) singleResultEl.style.display = "none";
  if (placeholderEl) placeholderEl.style.display = "block";
  if (previewWrapper) previewWrapper.style.display = "none";
}

function renderScanResult(data) {
  document.getElementById("scanner-loading").style.display = "none";

  if (!data.success || !data.is_battle) {
    if (data.is_battle === false) {
      alert("⚠️ 识别未通过：非 BATTLE 模式成绩图。\n本工具专用于 DBM / DBR 模式，仅收录双侧 BATTLE 成绩。");
    } else {
      const reason = batchRecognitionFailure(data);
      alert(`⚠️ 识别未通过：${reason}。\n请保持结算画面完整、横向拍摄并避免反光后重试。`);
    }
    document.getElementById("scanner-placeholder").style.display = "block";
    return;
  }

  lastScanResultData = data;
  document.getElementById("scanner-result").style.display = "block";
  renderTierOverlayForPhoto(lastUploadedPhotoFile, data);

  // Reset discrepancy feedback button for the new scan
  const fbBtn = document.getElementById("btn-ocr-feedback");
  const fbNote = document.getElementById("ocr-feedback-note");
  const fbStatus = document.getElementById("ocr-feedback-status");
  if (fbBtn) {
    fbBtn.disabled = false;
    fbBtn.innerText = "See discrepancies? Upload so we can improve";
  }
  if (fbNote) fbNote.value = "";
  if (fbStatus) fbStatus.style.display = "none";

  // Reset save button and dashboard button
  const saveBtn = document.getElementById("btn-save-score");
  if (saveBtn) {
    if (data.auto_saved) {
      saveBtn.disabled = true;
      saveBtn.innerText = "✅ 成绩已自动存入 Battle 库";
      saveBtn.style.backgroundColor = "#00e676";
    } else {
      saveBtn.disabled = false;
      saveBtn.innerText = "💾 确认并存入 Battle 成绩库";
      saveBtn.style.backgroundColor = "";
    }
  }
  const viewDashBtn = document.getElementById("btn-view-dashboard");
  if (viewDashBtn) {
    viewDashBtn.style.display = data.auto_saved ? "inline-block" : "none";
  }

  // Header info
  document.getElementById("res-title").innerText = data.title || "未知曲目";
  document.getElementById("res-artist").innerText = data.artist || "-";

  // Lamp
  const lampEl = document.getElementById("res-true-lamp");
  lampEl.innerText = data.true_lamp || "CLEAR";
  lampEl.className = "badge-lamp " + getLampBadgeClass(data.true_lamp);

  // Battle Type & Mirror Badge
  const bTypeEl = document.getElementById("res-battle-type");
  bTypeEl.innerText = `${data.battle_type} (${data.mirror_desc || data.mirror_type})`;
  bTypeEl.style.backgroundColor = data.battle_type === "DBM" ? "#ffd700" : "#00e5ff";

  // A-SCR Badge
  const ascrEl = document.getElementById("res-ascr-badge");
  ascrEl.innerText = data.has_ascr ? "免盘开启 (A-SCR)" : "无免盘 (手打盘)";
  ascrEl.style.backgroundColor = data.has_ascr ? "#bb86fc" : "#00e676";

  // Raw Lamp
  document.getElementById("res-raw-lamp").innerText = `机台结算: ${data.displayed_lamp || "A-CLEAR"}`;

  // Difficulty & Notes
  document.getElementById("res-difficulty").innerText = `${data.style} ${data.difficulty} ${data.level ? data.level : ""}`;
  document.getElementById("res-notes").innerText = `${data.notes || "-"} NOTES (SP×2)`;

  // Stats
  document.getElementById("res-score").innerText = data.ex_score || "-";
  document.getElementById("res-dj-level").innerText = data.dj_level || "-";
  document.getElementById("res-rate").innerText = `${data.score_rate ? data.score_rate + "%" : "-"} (${data.max_ex || "-"})`;

  // Judge numbers
  document.getElementById("res-pgreat").innerText = data.pgreat ?? "-";
  document.getElementById("res-great").innerText = data.great ?? "-";
  document.getElementById("res-good").innerText = data.good ?? "-";
  document.getElementById("res-bad").innerText = data.bad ?? "-";
  document.getElementById("res-poor").innerText = data.poor ?? "-";
  document.getElementById("res-combo-break").innerText = data.combo_break ?? "-";
  document.getElementById("res-fast-slow").innerText = `${data.fast ?? "-"} / ${data.slow ?? "-"}`;

  // Load Tier Voting & Comment Section
  if (data.song_key && data.difficulty) {
    const tableType = data.battle_type || "DBM";
    loadChartVotesAndRender("scanner-tier-vote-container", data.song_key, data.difficulty, tableType);
  }
}

async function saveCurrentScore() {
  if (!currentRecognizedData) return;
  const d = currentRecognizedData;
  try {
    await saveScoreData(d);
    const saveBtn = document.getElementById("btn-save-score");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerText = "✅ 成绩字段已同步";
      saveBtn.style.backgroundColor = "#00e676";
    }
    const viewDashBtn = document.getElementById("btn-view-dashboard");
    if (viewDashBtn) viewDashBtn.style.display = "inline-block";
    if (d.song_key && d.difficulty) {
      loadChartVotesAndRender("scanner-tier-vote-container", d.song_key, d.difficulty, d.battle_type || "DBM", true);
    }
    const voteSec = document.getElementById("scanner-tier-vote-container");
    if (voteSec) voteSec.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    alert("成绩字段同步失败: " + (err.message || err));
  }
}

// ----------------- TAB 3: SONG LIBRARY -----------------
function setupLibraryFilters() {
  const searchInput = document.getElementById("lib-search");
  const tagFilter = document.getElementById("lib-tag-filter");
  const levelFilter = document.getElementById("lib-level-filter");
  const styleFilter = document.getElementById("lib-style-filter");

  let debounceTimer;
  searchInput.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      libraryOffset = 0;
      loadLibrary();
    }, 300);
  });

  tagFilter.addEventListener("change", () => {
    libraryOffset = 0;
    loadLibrary();
  });

  levelFilter.addEventListener("change", () => {
    libraryOffset = 0;
    loadLibrary();
  });

  styleFilter.addEventListener("change", () => {
    libraryOffset = 0;
    loadLibrary();
  });

  document.getElementById("lib-prev-btn").addEventListener("click", () => {
    if (libraryOffset >= libraryLimit) {
      libraryOffset -= libraryLimit;
      loadLibrary();
    }
  });

  document.getElementById("lib-next-btn").addEventListener("click", () => {
    libraryOffset += libraryLimit;
    loadLibrary();
  });
}

async function loadLibrary() {
  const search = document.getElementById("lib-search").value.trim();
  const tag = document.getElementById("lib-tag-filter").value;
  const level = document.getElementById("lib-level-filter").value;
  const style = document.getElementById("lib-style-filter").value;

  const params = new URLSearchParams({
    limit: libraryLimit,
    offset: libraryOffset
  });
  if (search) params.append("search", search);
  if (tag) params.append("tag", tag);
  if (level) params.append("level", level);
  if (style) params.append("style", style);

  try {
    const res = await fetch(`/api/songs?${params.toString()}`);
    const data = await res.json();
    renderLibrary(data.songs || []);
  } catch (e) {
    console.error("Failed to load library:", e);
  }
}

function renderLibrary(songs) {
  const tbody = document.getElementById("library-table-body");
  if (!songs || songs.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align: center; color: var(--text-muted); padding: 2rem;">
          没有找到符合筛选条件的曲目
        </td>
      </tr>
    `;
    document.getElementById("lib-count-text").innerText = `第 ${libraryOffset + 1} 项起 (无数据)`;
    return;
  }

  tbody.innerHTML = songs.map(s => {
    const spCharts = (s.charts || []).filter(c => c.style === "SP");
    const dpCharts = (s.charts || []).filter(c => c.style === "DP");

    const formatCharts = (charts, isSp = false) => {
      if (!charts.length) return `<span style="color: var(--text-muted);">-</span>`;
      return charts.map(c => {
        let diffColor = "#66bb6a";
        if (c.difficulty === "HYPER") diffColor = "#ffa726";
        if (c.difficulty === "ANOTHER") diffColor = "#ef5350";
        if (c.difficulty === "LEGGENDARIA") diffColor = "#c084fc";

        const notesLabel = isSp ? `${c.notes * 2}n (SP ${c.notes}n)` : `${c.notes}n`;

        return `
          <div style="margin-bottom: 0.2rem; font-size: 0.85rem;">
            <b style="color: ${diffColor};">${c.difficulty.slice(0, 1)}</b>
            <span>L${c.level}</span>
            <span style="color: var(--text-secondary); font-size: 0.8rem;">(${notesLabel})</span>
          </div>
        `;
      }).join("");
    };

    return `
      <tr>
        <td>
          <div style="font-weight: 700; font-size: 1rem;">
            ${escapeHtml(s.title)}
            ${s.subtitle ? `<span style="font-size: 0.8rem; color: #58a6ff; font-weight: 600; margin-left: 0.4rem;">${escapeHtml(s.subtitle)}</span>` : ""}
          </div>
          <div style="font-size: 0.8rem; color: var(--text-secondary);">${s.artist || "-"}</div>
        </td>
        <td>
          <div>${s.version_name || "-"}</div>
          <div style="font-size: 0.75rem; color: var(--text-muted);">${s.genre || ""}</div>
        </td>
        <td>
          <span class="tag-pill tag-${s.tag}">${s.tag_cn}</span>
        </td>
        <td style="font-family: monospace; font-size: 0.85rem;">${s.bpm || "-"}</td>
        <td>${formatCharts(spCharts, true)}</td>
        <td>${formatCharts(dpCharts, false)}</td>
      </tr>
    `;
  }).join("");

  document.getElementById("lib-count-text").innerText = `正在显示第 ${libraryOffset + 1} - ${libraryOffset + songs.length} 项`;
}

// ==============================================================
// TAB: DBR DIFFICULTY TABLE (小狗狗DBR難易度表)
// ==============================================================

let currentDbrData = null;
let currentDbrBattleMode = "DBR";
let currentDbrChapter = "";
let currentDbrLevel = "";
let currentDbrLamp = "";
let currentDbrSearch = "";
let currentDbrAvail = "AC_PLAYABLE";
let currentDbrVersion = "";
let currentDbrSort = "level_title";
let currentDbrCheckCn = false;
let selectedModalChart = null;
let pendingModalRecognition = null;

const IIDX_VERSION_OPTIONS = [
  { value: "34", label: "34 ZINRAI" },
  { value: "33", label: "33 Sparkle Shower" },
  { value: "32", label: "32 Pinky Crush" },
  { value: "31", label: "31 EPOLIS" },
  { value: "30", label: "30 RESIDENT" },
  { value: "29", label: "29 CastHour" },
  { value: "28", label: "28 BISTROVER" },
  { value: "27", label: "27 HEROIC VERSE" },
  { value: "26", label: "26 Rootage" },
  { value: "25", label: "25 CANNON BALLERS" },
  { value: "24", label: "24 SINOBUZ" },
  { value: "23", label: "23 copula" },
  { value: "22", label: "22 PENDUAL" },
  { value: "21", label: "21 SPADA" },
  { value: "20", label: "20 tricoro" },
  { value: "19", label: "19 Lincle" },
  { value: "18", label: "18 Resort Anthem" },
  { value: "17", label: "17 SIRIUS" },
  { value: "16", label: "16 EMPRESS" },
  { value: "15", label: "15 DJ TROOPERS" },
  { value: "14", label: "14 GOLD" },
  { value: "13", label: "13 DistorteD" },
  { value: "12", label: "12 HAPPY SKY" },
  { value: "11", label: "11 IIDX RED" },
  { value: "10", label: "10th Style" },
  { value: "9", label: "9th Style" },
  { value: "8", label: "8th Style" },
  { value: "7", label: "7th Style" },
  { value: "6", label: "6th Style" },
  { value: "5", label: "5th Style" },
  { value: "4", label: "4th Style" },
  { value: "3", label: "3rd Style" },
  { value: "2", label: "2nd Style" },
  { value: "1", label: "1st Style / Substream" },
  { value: "0", label: "CS (家用版)" }
];

function ensureVersionSelectPopulated(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel || sel.options.length > 1) return;
  for (const opt of IIDX_VERSION_OPTIONS) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    sel.appendChild(o);
  }
}

function getVersionSortOrder(version) {
  return Number(version);
}

function matchChartAvail(ch, availMode) {
  if (!availMode || availMode === "ALL") return true;
  if (availMode === "AC_PLAYABLE") return Boolean(ch.in_ac || ch.availability === "AC");
  if (availMode === "INF_PLAYABLE") return Boolean(ch.in_inf || ch.availability === "INF");
  if (availMode === "INF_ONLY") return ch.availability === "INF";
  if (availMode === "DEL_ONLY") return ch.availability === "DEL";
  return ch.availability === availMode;
}

function matchChartSearchText(ch, query) {
  if (!query) return true;
  const qRaw = query.trim().toLowerCase();
  const qNorm = qRaw.normalize("NFKC");
  const tNorm = (ch.song_title || "").normalize("NFKC").toLowerCase();
  const rNorm = (ch.raw_title || "").normalize("NFKC").toLowerCase();
  const subNorm = (ch.subtitle || "").normalize("NFKC").toLowerCase();
  const keyNorm = (ch.song_key || "").toLowerCase();

  if (tNorm.includes(qRaw) || tNorm.includes(qNorm) ||
      rNorm.includes(qRaw) || rNorm.includes(qNorm) ||
      subNorm.includes(qRaw) || subNorm.includes(qNorm) ||
      keyNorm.includes(qRaw) || keyNorm.includes(qNorm)) {
    return true;
  }
  if ((qRaw.includes("matsuken") || qRaw.includes("matuken")) && (tNorm.includes("マツケン") || keyNorm.includes("matuken"))) {
    return true;
  }
  return false;
}

function sortTierCharts(charts, sortMode) {
  const arr = charts.slice();
  arr.sort((a, b) => {
    if (sortMode === "ver_desc") {
      const va = getVersionSortOrder(a.version);
      const vb = getVersionSortOrder(b.version);
      if (vb !== va) return vb - va;
    } else if (sortMode === "ver_asc") {
      const va = getVersionSortOrder(a.version);
      const vb = getVersionSortOrder(b.version);
      if (va !== vb) return va - vb;
    } else if (sortMode === "lamp_desc") {
      if ((b.rank || 0) !== (a.rank || 0)) return (b.rank || 0) - (a.rank || 0);
    } else if (sortMode === "lamp_asc") {
      if ((a.rank || 0) !== (b.rank || 0)) return (a.rank || 0) - (b.rank || 0);
    }
    if ((b.level || 0) !== (a.level || 0)) return (b.level || 0) - (a.level || 0);
    return (a.song_title || "").localeCompare(b.song_title || "", "ja");
  });
  return arr;
}

function computeDynamicStats(tiers, availMode, versionFilter, levelFilter, checkCn) {
  let total = 0;
  let cleared = 0;
  let greenCleared = 0;
  const lamps = { "FC": 0, "EXH": 0, "H-CLEAR": 0, "CLEAR": 0, "E-CLEAR": 0, "A-CLEAR": 0, "FAILED": 0, "NO_PLAY": 0 };
  const chapters = {};
  const tierStats = {};

  for (const t of (tiers || [])) {
    let tTotal = 0;
    let tCleared = 0;
    let tGreen = 0;
    for (const ch of (t.charts || [])) {
      if (!matchChartAvail(ch, availMode)) continue;
      if (versionFilter && String(ch.version) !== String(versionFilter)) continue;
      if (levelFilter && ch.level !== parseInt(levelFilter)) continue;
      if (checkCn && !ch.is_cn_isolated) continue;

      total++;
      tTotal++;
      lamps[ch.lamp] = (lamps[ch.lamp] || 0) + 1;
      if (ch.rank >= 2) { cleared++; tCleared++; }
      if (ch.rank >= 3) { greenCleared++; tGreen++; }
    }
    tierStats[t.tier] = {
      total: tTotal,
      cleared: tCleared,
      green_cleared: tGreen,
      green_clear_rate: tTotal > 0 ? Number((tGreen / tTotal * 100).toFixed(1)) : 0.0
    };
    const chName = t.chapter || "";
    if (!chapters[chName]) chapters[chName] = { chapter: chName, total: 0, cleared: 0, green_cleared: 0 };
    chapters[chName].total += tTotal;
    chapters[chName].cleared += tCleared;
    chapters[chName].green_cleared += tGreen;
  }

  return {
    summary: {
      total_charts: total,
      cleared_charts: cleared,
      green_cleared_charts: greenCleared,
      clear_rate: total > 0 ? Number((cleared / total * 100).toFixed(2)) : 0.0,
      green_clear_rate: total > 0 ? Number((greenCleared / total * 100).toFixed(2)) : 0.0,
      lamp_breakdown: lamps,
      chapters: Object.values(chapters)
    },
    tierStats
  };
}

// Track collapse state per tier (default: "未划分" collapsed, classified tiers expanded)
let dbrTierCollapsed = {
  "未划分": true
};
// Track pagination limit for 未划分 to keep DOM blazing fast
let unassignedDisplayLimit = 80;

async function loadDbrTable() {
  ensureVersionSelectPopulated("dbr-version-select");
  const container = document.getElementById("dbr-tiers-container");
  if (!currentDbrData) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-secondary);">
        <div class="spinner"></div>
        <div style="margin-top: 1rem;">正在加载 DBR 难易度表点灯数据...</div>
      </div>
    `;
  }

  try {
    const uid = getCurrentUserId();
    const url = `/api/dbr-table?battle_type=${currentDbrBattleMode}&user_id=${uid}`;
    const res = await fetch(url);
    const data = await res.json();
    currentDbrData = data;
    renderDbrTiers();
  } catch (err) {
    console.error("Failed to load DBR table:", err);
    container.innerHTML = `
      <div style="text-align: center; padding: 2rem; color: #ff5252;">
        加载 DBR 难易度表失败，请检查网络或后端状态。
      </div>
    `;
  }
}

function setDbrBattleMode(mode) {
  currentDbrBattleMode = mode;
  document.getElementById("dbr-mode-dbr").className = "btn-secondary" + (mode === "DBR" ? " active" : "");
  document.getElementById("dbr-mode-dbm").className = "btn-secondary" + (mode === "DBM" ? " active" : "");
  document.getElementById("dbr-mode-all").className = "btn-secondary" + (mode === "ALL" ? " active" : "");
  loadDbrTable();
}

function renderLampStackedBar(containerId, lamps) {
  const el = document.getElementById(containerId);
  if (!el) return;

  const specs = [
    { key: "FC", cls: "fc", label: "FULL COMBO" },
    { key: "EXH", cls: "exh", label: "EX HARD" },
    { key: "H-CLEAR", cls: "hard", label: "HARD CLEAR" },
    { key: "CLEAR", cls: "clear", label: "CLEAR" },
    { key: "E-CLEAR", cls: "easy", label: "EASY CLEAR" },
    { key: "A-CLEAR", cls: "assist", label: "ASSIST CLEAR" },
    { key: "FAILED", cls: "failed", label: "FAILED" },
    { key: "NO_PLAY", cls: "noplay", label: "NO PLAY" }
  ];

  const total = specs.reduce((sum, s) => sum + (Number((lamps || {})[s.key]) || 0), 0);
  if (total <= 0) {
    el.innerHTML = `<div class="lamp-stacked-bar"></div>`;
    return;
  }

  const segs = specs
    .map(s => {
      const count = Number((lamps || {})[s.key]) || 0;
      if (count <= 0) return "";
      const pct = ((count / total) * 100).toFixed(1);
      return `<div class="lamp-bar-seg ${s.cls}" style="flex: ${count} 0 0%;" title="${s.label}: ${count} (${pct}%)">${count}</div>`;
    })
    .filter(Boolean)
    .join("");

  el.innerHTML = `<div class="lamp-stacked-bar">${segs}</div>`;
}

function renderDbrOverview(summary) {
  if (!summary) return;
  document.getElementById("dbr-stat-total").innerText = summary.total_charts.toLocaleString();

  renderLampStackedBar("dbr-lamp-bar", summary.lamp_breakdown || {});

  // Chapter badges
  const chMap = {};
  (summary.chapters || []).forEach(ch => {
    chMap[ch.chapter] = `${ch.green_cleared}/${ch.total}`;
  });
  document.getElementById("ch-badge-all").innerText = `${summary.green_cleared_charts}/${summary.total_charts}`;
  document.getElementById("ch-badge-alien").innerText = chMap["外星人篇"] || "0";
  document.getElementById("ch-badge-kaiden").innerText = chMap["皆传篇"] || "0";
  document.getElementById("ch-badge-adv").innerText = chMap["进阶篇"] || "0";
  document.getElementById("ch-badge-intro").innerText = chMap["入门篇"] || "0";
  document.getElementById("ch-badge-unassigned").innerText = chMap["未划分"] || "0";
}

function renderDbrTierNav(tiers, tierStats = {}) {
  const navContainer = document.getElementById("dbr-tier-nav");
  if (!navContainer || !tiers) return;

  navContainer.innerHTML = tiers.map(t => {
    let chClass = "unassigned";
    if (t.chapter === "外星人篇") chClass = "alien";
    else if (t.chapter === "皆传篇") chClass = "kaiden";
    else if (t.chapter === "进阶篇") chClass = "adv";
    else if (t.chapter === "入门篇") chClass = "intro";

    const st = tierStats[t.tier] || t;
    const isAllClear = st.total > 0 && st.green_cleared === st.total;
    const extraClass = isAllClear ? " all-cleared" : "";

    return `
      <button class="tier-nav-pill ${chClass}${extraClass}" onclick="jumpToTier('${t.tier}')" title="${t.chapter} - ${t.tier}: 已绿灯通关 ${st.green_cleared}/${st.total}">
        <span>${t.tier}</span>
        <span style="font-size: 0.7rem; opacity: 0.85;">${st.green_cleared}/${st.total}</span>
      </button>
    `;
  }).join("");
}

function filterDbrChapter(chapter) {
  currentDbrChapter = chapter;
  document.querySelectorAll(".dbr-ch-btn").forEach(btn => {
    if (btn.getAttribute("data-ch") === chapter) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });
  renderDbrTiers();
}

function onDbrFilterChange() {
  currentDbrLevel = document.getElementById("dbr-level-select").value;
  currentDbrLamp = document.getElementById("dbr-lamp-select").value;
  currentDbrAvail = document.getElementById("dbr-avail-select")?.value || "AC_PLAYABLE";
  currentDbrVersion = document.getElementById("dbr-version-select")?.value || "";
  currentDbrSort = document.getElementById("dbr-sort-select")?.value || "level_title";
  currentDbrCheckCn = document.getElementById("dbr-check-cn").checked;
  renderDbrTiers();
}

function onDbrSearchInput() {
  const input = document.getElementById("dbr-search-input");
  currentDbrSearch = input.value.trim().toLowerCase();
  document.getElementById("dbr-clear-search").style.display = currentDbrSearch ? "block" : "none";
  renderDbrTiers();
}

function clearDbrSearch() {
  document.getElementById("dbr-search-input").value = "";
  currentDbrSearch = "";
  document.getElementById("dbr-clear-search").style.display = "none";
  renderDbrTiers();
}

function jumpToTier(tierName) {
  // If chapter filter is active and doesn't match this tier, reset chapter filter to all
  if (currentDbrChapter) {
    const tierObj = (currentDbrData?.tiers || []).find(t => t.tier === tierName);
    if (tierObj && tierObj.chapter !== currentDbrChapter) {
      filterDbrChapter("");
    }
  }

  // Ensure tier is expanded
  dbrTierCollapsed[tierName] = false;
  renderDbrTiers();

  setTimeout(() => {
    const el = document.getElementById(`dbr-tier-sec-${tierName}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.style.borderColor = "var(--accent-cyan)";
      el.style.boxShadow = "0 0 15px rgba(0, 229, 255, 0.4)";
      setTimeout(() => {
        el.style.borderColor = "";
        el.style.boxShadow = "";
      }, 1500);
    }
  }, 50);
}

function toggleTier(tierName) {
  dbrTierCollapsed[tierName] = !dbrTierCollapsed[tierName];
  const sec = document.getElementById(`dbr-tier-sec-${tierName}`);
  if (sec) {
    if (dbrTierCollapsed[tierName]) {
      sec.classList.add("collapsed");
    } else {
      sec.classList.remove("collapsed");
    }
  }
}

function toggleAllDbrTiers(expand) {
  (currentDbrData?.tiers || []).forEach(t => {
    dbrTierCollapsed[t.tier] = !expand;
  });
  renderDbrTiers();
}

function loadMoreUnassigned() {
  unassignedDisplayLimit += 100;
  renderDbrTiers();
}

function renderDbrTiers() {
  const container = document.getElementById("dbr-tiers-container");
  if (!currentDbrData || !currentDbrData.tiers) return;

  const tiers = currentDbrData.tiers;
  const dyn = computeDynamicStats(tiers, currentDbrAvail, currentDbrVersion, currentDbrLevel, currentDbrCheckCn);
  renderDbrOverview(dyn.summary);
  renderDbrTierNav(tiers, dyn.tierStats);

  let visibleTiersHtml = [];

  for (const t of tiers) {
    // Chapter filter
    if (currentDbrChapter && t.chapter !== currentDbrChapter) continue;

    // Filter charts
    const filteredCharts = sortTierCharts(t.charts.filter(ch => {
      if (currentDbrLevel && ch.level !== parseInt(currentDbrLevel)) return false;
      if (currentDbrCheckCn && !ch.is_cn_isolated) return false;
      if (!matchChartAvail(ch, currentDbrAvail)) return false;
      if (currentDbrVersion && String(ch.version) !== String(currentDbrVersion)) return false;
      if (!matchChartSearchText(ch, currentDbrSearch)) return false;
      if (currentDbrLamp) {
        const l = currentDbrLamp;
        if (l === "green_cleared" && ch.rank < 3) return false;
        if (l === "cleared" && ch.rank < 2) return false;
        if (l === "not_cleared" && ch.rank >= 2) return false;
        if (l === "noplay" && ch.lamp !== "NO_PLAY") return false;
        if (l === "failed" && ch.lamp !== "FAILED") return false;
        if (l === "assist" && ch.lamp !== "A-CLEAR") return false;
        if (l === "easy" && ch.lamp !== "E-CLEAR") return false;
        if (l === "clear" && ch.lamp !== "CLEAR") return false;
        if (l === "hard" && ch.lamp !== "H-CLEAR" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "exh" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "fc" && ch.lamp !== "FC") return false;
      }
      return true;
    }), currentDbrSort);

    const st = dyn.tierStats[t.tier] || t;

    // If searching or filtering and no charts match in this tier, skip
    if (filteredCharts.length === 0) {
      continue;
    }

    let chBadgeClass = "unassigned";
    if (t.chapter === "外星人篇") chBadgeClass = "alien";
    else if (t.chapter === "皆传篇") chBadgeClass = "kaiden";
    else if (t.chapter === "进阶篇") chBadgeClass = "adv";
    else if (t.chapter === "入门篇") chBadgeClass = "intro";

    const isCollapsed = dbrTierCollapsed[t.tier] ?? (t.tier === "未划分");
    const collapsedClass = isCollapsed ? " collapsed" : "";

    // Handle large unassigned list with pagination button
    let displayCharts = filteredCharts;
    let hasMoreUnassigned = false;
    if (t.tier === "未划分" && filteredCharts.length > unassignedDisplayLimit) {
      displayCharts = filteredCharts.slice(0, unassignedDisplayLimit);
      hasMoreUnassigned = true;
    }

    const chartsHtml = displayCharts.map(ch => renderChartCard(ch, t)).join("");

    visibleTiersHtml.push(`
      <div class="dbr-tier-section${collapsedClass}" id="dbr-tier-sec-${t.tier}">
        <div class="dbr-tier-header" onclick="toggleTier('${t.tier}')">
          <div class="tier-badge ${chBadgeClass}">${t.tier}</div>
          <div class="tier-meta">
            <span class="tier-chapter-tag">${t.chapter}</span>
            ${t.ref_level ? `<span class="tier-ref-level">${t.ref_level}</span>` : ""}
            <span class="tier-counts">
              通关: <b>${st.green_cleared}</b> / ${st.total} (${st.green_clear_rate}%)
              ${filteredCharts.length !== st.total ? `<span style="color: var(--accent-cyan); font-size: 0.75rem; margin-left: 0.4rem;">(匹配 ${filteredCharts.length})</span>` : ""}
            </span>
          </div>

          <div class="tier-progress-bar">
            <div class="tier-progress-fill" style="width: ${st.green_clear_rate}%;"></div>
          </div>

          <button type="button" class="tier-bingo-btn" onclick="event.stopPropagation(); openBingoModal('DBR', '${escapeHtml(t.tier)}')" title="从 ${escapeHtml(t.tier)} 随机抽歌创建 Bingo">
            🎲 Bingo
          </button>

          <div class="tier-collapse-arrow">▼</div>
        </div>

        <div class="dbr-charts-grid">
          ${chartsHtml}
          ${hasMoreUnassigned ? `
            <div style="grid-column: 1 / -1; text-align: center; padding: 1rem;">
              <button class="btn-secondary" onclick="loadMoreUnassigned()">
                ⬇️ 加载更多「未划分」曲目 (当前已显示 ${displayCharts.length} / ${filteredCharts.length} 首)
              </button>
            </div>
          ` : ""}
        </div>
      </div>
    `);
  }

  if (visibleTiersHtml.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-muted); background: var(--bg-card); border-radius: 8px;">
        🔍 没有找到符合当前筛选条件的曲目。
      </div>
    `;
  } else {
    container.innerHTML = visibleTiersHtml.join("");
  }
}

function formatSongVersion(version, versionName) {
  const v = Number(version);
  const name = versionName || "";
  if (v === 1) return "1st Style / Substream";
  if (v >= 2 && v <= 10) return name || `${v}th Style`;
  if (v === 33) return "33 Sparkle Shower";
  if (v === 34) return "34 ZINRAI";
  if (v >= 11) return `${v} ${name}`;
  if (v === 0) return "CS";
  return name || "-";
}

function renderChartCard(ch, tier) {
  const lampClass = getLampCardClass(ch.lamp);
  const diffChar = ch.difficulty.slice(0, 1);
  const diffBadgeClass = `card-diff-${diffChar}`;

  const verLabel = formatSongVersion(ch.version, ch.version_name);
  let bottomLeftText = `<span>${escapeHtml(verLabel)}</span>`;
  const isStreaming = ch.is_streaming || ch.source === "streaming" || (typeof ch.image_path === "string" && ch.image_path.startsWith("stream:"));
  if (isStreaming && ch.score && ch.score > 0) {
    bottomLeftText = `<span>${escapeHtml(verLabel)} · <b class="card-score-val" title="🎥 直播流识别成绩" style="color: #00e5ff;">🎥 ${ch.score}</b>${ch.dj_level ? ` (${ch.dj_level})` : ""}</span>`;
  } else if (ch.has_image && ch.score && ch.score > 0) {
    const sourceIcon = typeof ch.image_path === "string" && ch.image_path.startsWith("local://") ? "📱" : "📷";
    const sourceTitle = sourceIcon === "📱" ? "设备本地识别成绩" : "照片实录成绩";
    bottomLeftText = `<span>${escapeHtml(verLabel)} · <b class="card-score-val" title="${sourceTitle}">${sourceIcon} ${ch.score}</b>${ch.dj_level ? ` (${ch.dj_level})` : ""}</span>`;
  } else if ((ch.is_manual || (ch.lamp && ch.lamp !== "NO_PLAY")) && !ch.score) {
    bottomLeftText = `<span>${escapeHtml(verLabel)} · <span class="card-manual-tag" title="⚡ 手动点灯 (未拍照存分)">⚡点灯</span></span>`;
  }

  // Escape title for html
  const safeTitle = escapeHtml(ch.song_title);
  const safeBase = escapeHtml(ch.base_title || ch.song_title);
  const safeSub = escapeHtml(ch.subtitle || "");

  let tagBadgeHtml = "";
  if (ch.availability === "INF") {
    tagBadgeHtml = `<span class="card-tag-inf" title="INFINITAS 收录曲 (现行街机未收录)">INF</span>`;
  } else if (ch.availability === "DEL") {
    tagBadgeHtml = `<span class="card-tag-del" title="街机 / INF 均未收录 (CS独占或版权削除)">DEL</span>`;
  }

  let titleHtml = `<div class="card-title-text" title="${safeTitle}">${safeTitle}</div>`;
  if (ch.subtitle) {
    titleHtml = `
      <div class="card-title-text" title="${safeTitle}">
        <span class="card-title-main">${safeBase}</span>
        <span class="card-title-sub">${safeSub}</span>
      </div>
    `;
  }

  return `
    <div class="dbr-chart-card ${lampClass}" id="card-${ch.song_key}-${ch.difficulty}" onclick="openDbrModalByKey('${ch.song_key}', '${ch.difficulty}')">
      <div class="card-top-row">
        <div class="card-badges-left">
          <span class="card-diff-badge ${diffBadgeClass}">${diffChar}</span>
          <span class="card-lvl-badge">☆${ch.level}</span>
          ${ch.is_cn_isolated ? `<span class="card-tag-cn" title="CN隔離 谱面">CN</span>` : ""}
          ${tagBadgeHtml}
        </div>
        <span class="card-lamp-badge ${getLampPillClass(ch.lamp)}">${formatLampShort(ch.lamp)}</span>
      </div>

      ${titleHtml}

      <div class="card-bottom-row">
        ${bottomLeftText}
        <div class="card-bottom-right">
          ${ch.dbm_label ? `<span class="card-sub-tier-label" title="DBM 难易度表档位">${escapeHtml(ch.dbm_label)}</span>` : ""}
          <span class="card-main-tier-label">${tier.tier}</span>
        </div>
      </div>
    </div>
  `;
}

function getLampCardClass(lamp) {
  switch (lamp) {
    case "FC": return "lamp-fc";
    case "EXH": return "lamp-exh";
    case "H-CLEAR": return "lamp-hard";
    case "CLEAR": return "lamp-clear";
    case "E-CLEAR": return "lamp-easy";
    case "A-CLEAR": return "lamp-assist";
    case "FAILED": return "lamp-failed";
    default: return "lamp-noplay";
  }
}

function getLampPillClass(lamp) {
  switch (lamp) {
    case "FC": return "fc";
    case "EXH": return "exh";
    case "H-CLEAR": return "hard";
    case "CLEAR": return "clear";
    case "E-CLEAR": return "easy";
    case "A-CLEAR": return "assist";
    case "FAILED": return "failed";
    default: return "noplay";
  }
}

function formatLampShort(lamp) {
  switch (lamp) {
    case "FC": return "FC";
    case "EXH": return "EXH";
    case "H-CLEAR": return "HARD";
    case "CLEAR": return "CLEAR";
    case "E-CLEAR": return "E-CLR";
    case "A-CLEAR": return "A-CLR";
    case "FAILED": return "FAIL";
    default: return "NO PLAY";
  }
}

function escapeHtml(str) {
  if (!str) return "";
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// ----------------- DBR QUICK LAMP & DETAIL MODAL -----------------

function openDbrModalByKey(songKey, difficulty) {
  // Find chart and tier
  if (!currentDbrData || !currentDbrData.tiers) return;
  for (const t of currentDbrData.tiers) {
    for (const ch of t.charts) {
      if (ch.song_key === songKey && ch.difficulty === difficulty) {
        openDbrModal(ch, t);
        return;
      }
    }
  }
}

function updateModalScoreDisplay(chart) {
  const lampPill = document.getElementById("modal-current-lamp");
  if (lampPill) {
    lampPill.innerHTML = `<span class="card-lamp-badge ${getLampPillClass(chart.lamp)}" style="font-size: 0.9rem; padding: 0.2rem 0.6rem;">${chart.lamp}</span>`;
  }

  const sourcePill = document.getElementById("modal-source-pill");
  const scoreEl = document.getElementById("modal-current-score");
  const descEl = document.getElementById("modal-source-desc");
  const viewPhotoBtn = document.getElementById("modal-view-photo-btn");

  const isStreaming = chart.source === "streaming" || chart.is_streaming || (typeof chart.image_path === "string" && chart.image_path.startsWith("stream:"));
  const hasPhoto = Boolean((chart.source === "photo" || chart.has_image) && chart.score && chart.score > 0 && !isStreaming);
  const isLocalPhoto = typeof chart.image_path === "string" && chart.image_path.startsWith("local://");
  const hasScore = Boolean(chart.score && chart.score > 0);
  const isManual = Boolean((chart.is_manual || (chart.lamp && chart.lamp !== "NO_PLAY")) && !hasScore);

  if (isStreaming) {
    if (sourcePill) sourcePill.innerHTML = `<span class="badge-source-streaming">🎥 直播流识别</span>`;
    if (scoreEl) {
      scoreEl.innerHTML = `
        <span style="display: flex; align-items: baseline; gap: 0.6rem;">
          <b style="color: var(--accent-cyan); font-size: 1.3rem;">EX ${chart.score}</b>
          <span style="color: var(--text-secondary); font-size: 0.9rem;">(${chart.score_rate || "-"}%) · DJ: <b style="color: var(--accent-gold);">${chart.dj_level || "-"}</b></span>
        </span>
      `;
    }
    if (descEl) descEl.innerText = "💡 成绩由街机 YouTube 直播流状态机自动分析存库，已完整保存 EX 分数、判定明细与通关灯况。";
    if (viewPhotoBtn) viewPhotoBtn.style.display = "none";
  } else if (hasPhoto) {
    if (sourcePill) sourcePill.innerHTML = isLocalPhoto
      ? `<span class="badge-source-photo">📱 设备本地识别</span>`
      : `<span class="badge-source-photo">📷 照片实录</span>`;
    if (scoreEl) {
      scoreEl.innerHTML = `
        <span style="display: flex; align-items: baseline; gap: 0.6rem;">
          <b style="color: var(--accent-cyan); font-size: 1.3rem;">EX ${chart.score}</b>
          <span style="color: var(--text-secondary); font-size: 0.9rem;">(${chart.score_rate || "-"}%) · DJ: <b style="color: var(--accent-gold);">${chart.dj_level || "-"}</b></span>
        </span>
      `;
    }
    if (descEl) descEl.innerText = isLocalPhoto
      ? "💡 成绩由设备本地 OCR 与 Gauge 分析识别，原图未上传。下方点灯仅修改通关状态。"
      : "💡 分数与达成率由拍照识别精确录入。下方点灯仅修改通关状态，不会抹掉已有照片分数。";
    if (viewPhotoBtn) viewPhotoBtn.style.display = chart.image_path && !chart.image_path.startsWith("local://") ? "inline-block" : "none";
  } else if (isManual) {
    if (sourcePill) sourcePill.innerHTML = `<span class="badge-source-manual">⚡ 手动点灯</span>`;
    if (scoreEl) {
      scoreEl.innerHTML = `
        <span style="color: #ffb300; font-weight: 700; font-size: 1.05rem;">未录入 EX 分数</span>
        <span style="font-size: 0.85rem; color: var(--text-muted); margin-left: 0.4rem;">(已手动标记通关灯)</span>
      `;
    }
    if (descEl) descEl.innerText = "💡 分数只靠照片识别记录。此曲目已手动点灯，若要录入 EX 分、达成率与判定明细，请前往扫图存分。";
    if (viewPhotoBtn) viewPhotoBtn.style.display = "none";
  } else {
    if (sourcePill) sourcePill.innerHTML = `<span style="font-size: 0.75rem; color: var(--text-muted);">⚪ 未游玩</span>`;
    if (scoreEl) scoreEl.innerHTML = `<span style="color: var(--text-muted);">暂无记录</span>`;
    if (descEl) descEl.innerText = "💡 点击下方通关灯直接完成手动点灯，无需输入分数。";
    if (viewPhotoBtn) viewPhotoBtn.style.display = "none";
  }
}

function updateModalToggleButtons(currentContext) {
  const toggle = document.getElementById("modal-mode-toggle");
  const dbrBtn = document.getElementById("modal-switch-dbr-btn");
  const dbmBtn = document.getElementById("modal-switch-dbm-btn");
  if (!toggle) return;
  toggle.style.display = "inline-flex";
  if (dbrBtn) {
    dbrBtn.className = "modal-toggle-btn" + (currentContext === "DBR" ? " active" : "");
  }
  if (dbmBtn) {
    dbmBtn.className = "modal-toggle-btn" + (currentContext === "DBM" ? " active" : "");
  }
}

function switchModalContext(targetContext) {
  if (!selectedModalChart) return;
  if (selectedModalChart.context === targetContext) return;

  const isDbm = targetContext === "DBM";
  selectedModalChart.context = targetContext;

  const dbrTier = selectedModalChart.dbr_tier || (selectedModalChart.context === "DBR" ? selectedModalChart.tier : "") || "未划分";
  const dbrChapter = selectedModalChart.dbr_chapter || (selectedModalChart.context === "DBR" ? selectedModalChart.chapter : "") || "未划分";
  const dbmTier = selectedModalChart.dbm_tier || (selectedModalChart.context === "DBM" ? selectedModalChart.tier : "") || "未划分";
  const dbmTable = selectedModalChart.dbm_table || (selectedModalChart.level ? `☆${selectedModalChart.level} DBM 难易度表` : "DBM 难易度表");
  const dbmLabel = selectedModalChart.dbm_label || (dbmTier && dbmTier !== "未划分" ? (selectedModalChart.level ? `${selectedModalChart.level}DBM ${dbmTier}` : dbmTier) : "");

  const tierBadgeEl = document.getElementById("modal-tier-badge");
  if (isDbm) {
    selectedModalChart.chapter = dbmTable;
    selectedModalChart.tier = dbmTier;
    const dbrSuffix = dbrTier && dbrTier !== "未划分" ? ` (DBR: ${dbrTier})` : "";
    if (tierBadgeEl) tierBadgeEl.innerText = `DBM (右M) · ${dbmTable} · ${dbmTier}${dbrSuffix}`;
  } else {
    selectedModalChart.chapter = dbrChapter;
    selectedModalChart.tier = dbrTier;
    const dbmSuffix = dbmLabel ? ` (${dbmLabel})` : "";
    if (tierBadgeEl) tierBadgeEl.innerText = `DBR · ${dbrChapter} · ${dbrTier}${dbmSuffix}`;
  }

  updateModalToggleButtons(targetContext);
  applyModalAuthVisibility();
  loadChartVotesAndRender("modal-tier-vote-container", selectedModalChart.song_key, selectedModalChart.difficulty, targetContext);
  loadChartLeaderboard(selectedModalChart.song_key, selectedModalChart.difficulty, targetContext);
}

function toggleManualLampDrawer() {
  const drawer = document.getElementById("modal-manual-lamp-drawer");
  const arrow = document.getElementById("modal-manual-lamp-arrow");
  if (!drawer) return;
  const opening = drawer.style.display === "none";
  drawer.style.display = opening ? "block" : "none";
  if (arrow) arrow.innerText = opening ? "▴" : "▾";
}

function applyModalAuthVisibility() {
  const isGuest = !authUser && getCurrentUserId() === 0;
  const editable = canEditCurrentProfile();

  const lampBox = document.getElementById("modal-lamp-info-box");
  const scoreBox = document.getElementById("modal-score-info-box");
  if (lampBox) lampBox.style.display = isGuest ? "none" : "";
  if (scoreBox) scoreBox.style.display = isGuest ? "none" : "";

  const manualSection = document.getElementById("modal-manual-lamp-section");
  const manualDrawer = document.getElementById("modal-manual-lamp-drawer");
  const manualArrow = document.getElementById("modal-manual-lamp-arrow");
  if (manualSection) {
    manualSection.style.display = editable ? "block" : "none";
  }
  if (manualDrawer) manualDrawer.style.display = "none";
  if (manualArrow) manualArrow.innerText = "▾";
}

async function loadChartLeaderboard(songKey, difficulty, battleType) {
  const container = document.getElementById("modal-leaderboard-container");
  const modeBadge = document.getElementById("modal-leaderboard-mode");
  if (!container) return;
  const bType = battleType === "DBM" ? "DBM" : "DBR";
  if (modeBadge) modeBadge.innerText = bType;
  container.innerHTML = `<div style="font-size: 0.82rem; color: var(--text-muted); padding: 0.5rem 0;">加载中...</div>`;

  try {
    const q = new URLSearchParams({ song_key: songKey, difficulty: difficulty || "ANOTHER", battle_type: bType });
    const res = await fetch(`/api/chart-leaderboard?${q.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = data.leaderboard || [];
    if (!list.length) {
      container.innerHTML = `<div style="font-size: 0.82rem; color: var(--text-muted); padding: 0.5rem 0;">暂无排行记录</div>`;
      return;
    }

    const rowsHtml = list.map((row) => {
      const exStr = row.ex_score != null
        ? `<b style="color: var(--accent-cyan);">${row.ex_score}</b>${row.score_rate != null ? ` <span style="font-size:0.74rem; color:var(--text-muted);">(${row.score_rate}%)</span>` : ""}`
        : `<span style="color: var(--text-muted);">-</span>`;
      const lampBadge = `<span class="card-lamp-badge ${getLampPillClass(row.clear_lamp)}" style="font-size: 0.72rem; padding: 0.12rem 0.45rem;">${row.clear_lamp}</span>`;
      const dateStr = row.updated_at ? String(row.updated_at).slice(0, 10) : "-";
      return `
        <tr style="border-bottom: 1px solid rgba(255,255,255,0.06);">
          <td style="padding: 0.45rem 0.4rem; color: var(--text-muted); font-weight: 700; width: 28px;">#${row.rank}</td>
          <td style="padding: 0.45rem 0.5rem; font-weight: 700; color: var(--text-primary);" data-no-i18n>${row.dj_name}</td>
          <td style="padding: 0.45rem 0.5rem; white-space: nowrap;">${exStr}</td>
          <td style="padding: 0.45rem 0.5rem; white-space: nowrap;">${lampBadge}</td>
          <td style="padding: 0.45rem 0.5rem; font-size: 0.78rem; color: var(--text-secondary); white-space: nowrap;">${dateStr}</td>
        </tr>
      `;
    }).join("");

    container.innerHTML = `
      <table style="width: 100%; border-collapse: collapse; font-size: 0.84rem;">
        <thead>
          <tr style="border-bottom: 1px solid var(--border-color); color: var(--text-muted); font-size: 0.74rem; text-align: left;">
            <th style="padding: 0.35rem 0.4rem;">#</th>
            <th style="padding: 0.35rem 0.5rem;" data-no-i18n>DJ Name</th>
            <th style="padding: 0.35rem 0.5rem;" data-no-i18n>EX Score</th>
            <th style="padding: 0.35rem 0.5rem;" data-no-i18n>Clear Lamp</th>
            <th style="padding: 0.35rem 0.5rem;" data-no-i18n>Update Date</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
  } catch (e) {
    container.innerHTML = `<div style="font-size: 0.82rem; color: #ff6b6b; padding: 0.5rem 0;">排行榜加载失败</div>`;
  }
}

function openDbrModal(chart, tier) {
  pendingModalRecognition = null;
  selectedModalChart = { ...chart, tier: tier.tier, chapter: tier.chapter, context: "DBR" };

  const verStr = formatSongVersion(chart.version, chart.version_name);
  const dbmSuffix = chart.dbm_label ? ` (${chart.dbm_label})` : "";
  document.getElementById("modal-tier-badge").innerText = `DBR · ${tier.chapter} · ${tier.tier}${dbmSuffix}`;
  document.getElementById("modal-song-title").innerText = chart.song_title;
  document.getElementById("modal-song-meta").innerText = `${verStr} · ${chart.raw_title} · ID: #${chart.id}`;
  document.getElementById("modal-diff-level").innerText = `${chart.difficulty} ☆${chart.level}`;
  document.getElementById("modal-notes-count").innerText = `${chart.notes * 2} notes`;

  updateModalScoreDisplay(chart);
  updateModalToggleButtons("DBR");
  applyModalAuthVisibility();
  document.getElementById("dbr-modal").style.display = "flex";

  loadChartVotesAndRender("modal-tier-vote-container", chart.song_key, chart.difficulty, "DBR");
  loadChartLeaderboard(chart.song_key, chart.difficulty, "DBR");
}

function closeDbrModal(e) {
  if (e && e.target && e.target.id !== "dbr-modal" && !e.target.classList.contains("modal-close-btn")) {
    return;
  }
  pendingModalRecognition = null;
  document.getElementById("dbr-modal").style.display = "none";
  const statusEl = document.getElementById("modal-scan-status");
  if (statusEl) {
    statusEl.style.display = "none";
    statusEl.innerHTML = "";
  }
  const toggle = document.getElementById("modal-mode-toggle");
  if (toggle) toggle.style.display = "none";
  selectedModalChart = null;
}

async function setQuickLamp(lamp) {
  if (!selectedModalChart) return;

  const isDbm = selectedModalChart.context === "DBM";
  const songKey = selectedModalChart.song_key;
  const difficulty = selectedModalChart.difficulty;
  const battleType = isDbm ? "DBM" : "DBR";
  const endpoint = isDbm ? "/api/dbm-table/lamp" : "/api/dbr-table/lamp";

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        song_key: songKey,
        difficulty: difficulty,
        lamp: lamp,
        battle_type: battleType,
        user_id: getCurrentUserId()
      })
    });
    const result = await res.json();
    if (result.success) {
      selectedModalChart.lamp = lamp;
      if (lamp === "NO_PLAY") {
        selectedModalChart.has_image = false;
        selectedModalChart.is_manual = false;
        selectedModalChart.is_streaming = false;
        selectedModalChart.score = null;
        selectedModalChart.image_path = null;
      } else if (!selectedModalChart.has_image && !selectedModalChart.is_streaming && !selectedModalChart.score) {
        selectedModalChart.is_manual = true;
      }

      updateModalScoreDisplay(selectedModalChart);

      // Auto-refresh votes & comment section (and auto-expand proposal panel if unassigned)
      loadChartVotesAndRender("modal-tier-vote-container", songKey, difficulty, battleType, true);

      if (isDbm) {
        if (selectedModalChart.level === 11 || (selectedModalChart.chapter && selectedModalChart.chapter.includes("11"))) {
          loadDbm11Table();
        } else if (selectedModalChart.level === 10 || (selectedModalChart.chapter && selectedModalChart.chapter.includes("10"))) {
          loadDbm10Table();
        } else {
          loadDbm9Table();
        }
      } else {
        loadDbrTable();
      }
      loadScores(); // Sync tab 1 scores
    }
  } catch (err) {
    console.error("Failed to update quick lamp:", err);
    alert("更新点灯失败，请检查连接");
  }
}

function openPhotoModal(imgUrl, title) {
  if (!imgUrl) return;
  const modal = document.getElementById("photo-modal");
  const img = document.getElementById("photo-modal-img");
  const titleEl = document.getElementById("photo-modal-title");
  if (img) img.src = imgUrl;
  if (titleEl) titleEl.innerText = `📷 ${title || "成绩结算凭证"}`;
  if (modal) modal.style.display = "flex";
}

function closePhotoModal(e) {
  if (e && e.target && e.target.id !== "photo-modal" && !e.target.classList.contains("modal-close-btn")) {
    return;
  }
  const modal = document.getElementById("photo-modal");
  if (modal) modal.style.display = "none";
}

function viewCurrentModalPhoto() {
  if (!selectedModalChart || !selectedModalChart.image_path) return;
  openPhotoModal(selectedModalChart.image_path, selectedModalChart.song_title);
}

async function handleModalScanFile(file) {
  if (!file || !selectedModalChart) return;
  const debugEpoch = await prepareOcrCropDebug();
  const showCrops = debugEpoch !== null;
  let cropDebug = null;
  pendingModalRecognition = null;
  const statusEl = document.getElementById("modal-scan-status");
  if (statusEl) {
    statusEl.style.display = "block";
    statusEl.style.borderColor = "var(--accent-gold)";
    statusEl.innerHTML = `
      <div style="display: flex; align-items: center; gap: 0.6rem; color: var(--accent-gold); font-weight: 600;">
        <span class="spinner" style="display: inline-block; width: 14px; height: 14px; border-width: 2px;"></span>
        <span id="modal-scan-loading-text">正在优化与解析成绩图...</span>
      </div>
    `;
  }

  try {
    const loadingText = document.getElementById("modal-scan-loading-text");
    if (loadingText) loadingText.innerText = "正在压缩与预处理照片...";
    const compressedBlob = await compressImageForUpload(file, 1440, 0.85);

    let data = null;
    // Device-local OCR only (fast, zero cloud CPU load)
    if (typeof window.recognizeIIDXLocally === "function") {
      if (loadingText) loadingText.innerText = "正在设备本地识别成绩图...";
      data = await recognizeIIDXLocally(compressedBlob, undefined, showCrops ? value => {
        if (debugEpoch === ocrDebugPermissionEpoch && ocrCropDebugEnabled()) cropDebug = value;
      } : undefined);
    } else {
      throw new Error("浏览器本地识别引擎未加载，请刷新页面重试");
    }

    if (!data || !data.success || !data.is_battle) {
      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.borderColor = "#ff5252";
        const failReason = escapeHtml(batchRecognitionFailure(data));
        statusEl.innerHTML = `
          <div style="color: #ff5252; font-weight: 700;">
            ❌ 识别失败: ${failReason}
          </div>
        `;
      }
      if (cropDebug && debugEpoch === ocrDebugPermissionEpoch) mountOcrCropDebug(statusEl, file, cropDebug);
      return;
    }

    pendingModalRecognition = data;
    const isCurrentChart = data.song_key === selectedModalChart.song_key &&
      data.difficulty === selectedModalChart.difficulty;
    if (statusEl) {
      statusEl.style.display = "block";
      statusEl.style.borderColor = "var(--accent-gold)";
      const note = isCurrentChart
        ? `✅ 识别成功，请确认后同步成绩字段。` 
        : `⚠️ 识别到《${escapeHtml(data.title)}》[${escapeHtml(data.difficulty)}]，与当前曲目不同；确认后将存入识别出的曲目。`;

      statusEl.innerHTML = `
        <div style="color: var(--accent-gold); font-weight: 700; margin-bottom: 0.25rem;">
          ${note}
        </div>
        <div style="font-size: 0.8rem; color: var(--text-secondary); display: flex; gap: 0.6rem; flex-wrap: wrap;">
          <span>真灯: <b style="color: #fff;">${escapeHtml(data.true_lamp)}</b></span>
          <span>EX: <b style="color: var(--accent-cyan);">${data.ex_score}</b> (${data.score_rate}%)</span>
          <span>模式: <b>${escapeHtml(data.battle_type)}</b></span>
          <span>判定: PG ${data.pgreat} / GR ${data.great}</span>
        </div>
        <button type="button" class="btn-primary" onclick="confirmModalRecognition()" style="margin-top: 0.6rem;">
          确认并同步成绩字段
        </button>
      `;
    }
    if (cropDebug && debugEpoch === ocrDebugPermissionEpoch) mountOcrCropDebug(statusEl, file, cropDebug);
  } catch (err) {
    console.error("Modal scan error:", err);
    if (statusEl) {
      statusEl.style.display = "block";
      statusEl.style.borderColor = "#ff5252";
      statusEl.innerHTML = `<div style="color: #ff5252;">识别出错: ${escapeHtml(err.message || err)}</div>`;
    }
  }
}

async function confirmModalRecognition() {
  if (!pendingModalRecognition || !selectedModalChart) return;
  const data = pendingModalRecognition;
  const statusEl = document.getElementById("modal-scan-status");
  try {
    await saveScoreData(data);
    if (data.song_key === selectedModalChart.song_key &&
        data.difficulty === selectedModalChart.difficulty) {
      selectedModalChart.lamp = data.true_lamp;
      selectedModalChart.has_image = true;
      selectedModalChart.is_manual = false;
      selectedModalChart.score = data.ex_score;
      selectedModalChart.score_rate = data.score_rate;
      selectedModalChart.dj_level = data.dj_level;
      selectedModalChart.image_path = "local://device";
      updateModalScoreDisplay(selectedModalChart);
      loadChartVotesAndRender(
        "modal-tier-vote-container",
        selectedModalChart.song_key,
        selectedModalChart.difficulty,
        selectedModalChart.context || "DBR",
        true
      );
    }
    if (selectedModalChart.context === "DBM") {
      if (selectedModalChart.chapter && selectedModalChart.chapter.includes("11")) loadDbm11Table();
      else if (selectedModalChart.chapter && selectedModalChart.chapter.includes("10")) loadDbm10Table();
      else loadDbm9Table();
    } else {
      loadDbrTable();
    }
    pendingModalRecognition = null;
    if (statusEl) {
      statusEl.style.borderColor = "#00e676";
      statusEl.innerHTML = `<div style="color: #00e676; font-weight: 700;">✅ 成绩字段已同步；原图始终保留在本机。</div>`;
    }
  } catch (err) {
    if (statusEl) {
      statusEl.style.borderColor = "#ff5252";
      statusEl.innerHTML += `<div style="color: #ff5252; margin-top: 0.4rem;">同步失败: ${escapeHtml(err.message || err)}</div>`;
    }
  }
}

function startLiveScanFromModal() {
  closeDbrModal();
  const scannerTabBtn = document.querySelector('[data-tab="tab-scanner"]');
  if (scannerTabBtn) scannerTabBtn.click();
  setTimeout(() => {
    if (!liveMediaStream) {
      startLiveCamera();
    }
  }, 250);
}

function setupModalScanEvents() {
  const box = document.getElementById("modal-scan-box");
  if (box) {
    ["dragenter", "dragover"].forEach(name => {
      box.addEventListener(name, (e) => {
        e.preventDefault();
        e.stopPropagation();
        box.classList.add("drag-over");
      }, false);
    });
    ["dragleave", "drop"].forEach(name => {
      box.addEventListener(name, (e) => {
        e.preventDefault();
        e.stopPropagation();
        box.classList.remove("drag-over");
      }, false);
    });
    box.addEventListener("drop", (e) => {
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        handleModalScanFile(files[0]);
      }
    });
  }

  // Paste image directly on modal
  window.addEventListener("paste", (e) => {
    const modal = document.getElementById("dbr-modal");
    if (modal && modal.style.display !== "none" && selectedModalChart) {
      const items = e.clipboardData?.items;
      if (items) {
        for (const item of items) {
          if (item.type && item.type.indexOf("image") !== -1) {
            const file = item.getAsFile();
            if (file) {
              handleModalScanFile(file);
              break;
            }
          }
        }
      }
    }
  });
}

function goToScannerWithSong() {
  if (!selectedModalChart) return;
  closeDbrModal();
  // Switch to Scanner tab
  document.querySelectorAll(".nav-btn").forEach(b => {
    if (b.getAttribute("data-tab") === "tab-scanner") b.click();
  });
}


// ==============================================================
// TAB: DBM ☆9 & ☆10 DIFFICULTY TABLES (小狗狗DBM難易度表 - 独立分Tab)
// ==============================================================

let currentDbm9Data = null;
let currentDbm9Lamp = "";
let currentDbm9Search = "";
let currentDbm9Avail = "AC_PLAYABLE";
let currentDbm9Version = "";
let currentDbm9Sort = "level_title";
let dbm9TierCollapsed = { "未划分": true };
let unassignedDbm9Limit = 80;

let currentDbm10Data = null;
let currentDbm10Lamp = "";
let currentDbm10Search = "";
let currentDbm10Avail = "AC_PLAYABLE";
let currentDbm10Version = "";
let currentDbm10Sort = "level_title";
let dbm10TierCollapsed = { "未划分": true };
let unassignedDbm10Limit = 80;

let currentDbm11Data = null;
let currentDbm11Lamp = "";
let currentDbm11Search = "";
let currentDbm11Avail = "AC_PLAYABLE";
let currentDbm11Version = "";
let currentDbm11Sort = "level_title";
let dbm11TierCollapsed = { "未划分": true };
let unassignedDbm11Limit = 80;

// ------------------- DBM ☆9 TABLE -------------------

async function loadDbm9Table() {
  ensureVersionSelectPopulated("dbm9-version-select");
  const container = document.getElementById("dbm9-tiers-container");
  if (!currentDbm9Data) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-secondary);">
        <div class="spinner"></div>
        <div style="margin-top: 1rem;">正在加载 ☆9 DBM 难易度表数据...</div>
      </div>
    `;
  }

  try {
    const uid = getCurrentUserId();
    const res = await fetch("/api/dbm-table?table_name=" + encodeURIComponent("☆9 DBM 难易度表") + "&user_id=" + uid);
    const data = await res.json();
    currentDbm9Data = data;
    renderDbm9Tiers();
  } catch (err) {
    console.error("Failed to load DBM9 table:", err);
    container.innerHTML = `
      <div style="text-align: center; padding: 2rem; color: #ff5252;">
        加载 ☆9 DBM 难易度表失败，请检查网络或后端状态。
      </div>
    `;
  }
}

function renderDbm9Overview(summary) {
  if (!summary) return;
  document.getElementById("dbm9-stat-total").innerText = summary.total_charts.toLocaleString();

  renderLampStackedBar("dbm9-lamp-bar", summary.lamp_breakdown || {});
}

function renderDbm9TierNav(tiers, tierStats = {}) {
  const navContainer = document.getElementById("dbm9-tier-nav");
  if (!navContainer || !tiers) return;

  navContainer.innerHTML = tiers.map(t => {
    const chClass = t.tier === "未划分" ? "unassigned" : "adv";
    const st = tierStats[t.tier] || t;
    const isAllClear = st.total > 0 && st.green_cleared === st.total;
    const extraClass = isAllClear ? " all-cleared" : "";

    return `
      <button class="tier-nav-pill ${chClass}${extraClass}" onclick="jumpToDbm9Tier('${t.tier}')" title="☆9 DBM ${t.tier}: 已绿灯通关 ${st.green_cleared}/${st.total}">
        <span>${t.tier}</span>
        <span style="font-size: 0.7rem; opacity: 0.85;">${st.green_cleared}/${st.total}</span>
      </button>
    `;
  }).join("");
}

function onDbm9FilterChange() {
  currentDbm9Lamp = document.getElementById("dbm9-lamp-select").value;
  currentDbm9Avail = document.getElementById("dbm9-avail-select")?.value || "AC_PLAYABLE";
  currentDbm9Version = document.getElementById("dbm9-version-select")?.value || "";
  currentDbm9Sort = document.getElementById("dbm9-sort-select")?.value || "level_title";
  renderDbm9Tiers();
}

function onDbm9SearchInput() {
  const input = document.getElementById("dbm9-search-input");
  currentDbm9Search = input.value.trim().toLowerCase();
  document.getElementById("dbm9-clear-search").style.display = currentDbm9Search ? "block" : "none";
  renderDbm9Tiers();
}

function clearDbm9Search() {
  document.getElementById("dbm9-search-input").value = "";
  currentDbm9Search = "";
  document.getElementById("dbm9-clear-search").style.display = "none";
  renderDbm9Tiers();
}

function jumpToDbm9Tier(tierName) {
  dbm9TierCollapsed[tierName] = false;
  renderDbm9Tiers();

  setTimeout(() => {
    const el = document.getElementById(`dbm9-tier-sec-${tierName}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.style.borderColor = "var(--accent-gold)";
      el.style.boxShadow = "0 0 15px rgba(255, 215, 0, 0.4)";
      setTimeout(() => {
        el.style.borderColor = "";
        el.style.boxShadow = "";
      }, 1500);
    }
  }, 50);
}

function toggleDbm9Tier(tierName) {
  dbm9TierCollapsed[tierName] = !dbm9TierCollapsed[tierName];
  const sec = document.getElementById(`dbm9-tier-sec-${tierName}`);
  if (sec) {
    if (dbm9TierCollapsed[tierName]) {
      sec.classList.add("collapsed");
    } else {
      sec.classList.remove("collapsed");
    }
  }
}

function toggleAllDbm9Tiers(expand) {
  (currentDbm9Data?.tiers || []).forEach(t => {
    dbm9TierCollapsed[t.tier] = !expand;
  });
  renderDbm9Tiers();
}

function loadMoreUnassignedDbm9() {
  unassignedDbm9Limit += 100;
  renderDbm9Tiers();
}

function renderDbm9Tiers() {
  const container = document.getElementById("dbm9-tiers-container");
  if (!currentDbm9Data || !currentDbm9Data.tiers) return;

  const tiers = currentDbm9Data.tiers;
  const dyn = computeDynamicStats(tiers, currentDbm9Avail, currentDbm9Version, "", false);
  renderDbm9Overview(dyn.summary);
  renderDbm9TierNav(tiers, dyn.tierStats);

  let visibleTiersHtml = [];

  for (const t of tiers) {
    const filteredCharts = sortTierCharts(t.charts.filter(ch => {
      if (!matchChartAvail(ch, currentDbm9Avail)) return false;
      if (currentDbm9Version && String(ch.version) !== String(currentDbm9Version)) return false;
      if (!matchChartSearchText(ch, currentDbm9Search)) return false;
      if (currentDbm9Lamp) {
        const l = currentDbm9Lamp;
        if (l === "green_cleared" && ch.rank < 3) return false;
        if (l === "cleared" && ch.rank < 2) return false;
        if (l === "not_cleared" && ch.rank >= 2) return false;
        if (l === "noplay" && ch.lamp !== "NO_PLAY") return false;
        if (l === "failed" && ch.lamp !== "FAILED") return false;
        if (l === "assist" && ch.lamp !== "A-CLEAR") return false;
        if (l === "easy" && ch.lamp !== "E-CLEAR") return false;
        if (l === "clear" && ch.lamp !== "CLEAR") return false;
        if (l === "hard" && ch.lamp !== "H-CLEAR" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "exh" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "fc" && ch.lamp !== "FC") return false;
      }
      return true;
    }), currentDbm9Sort);

    const st = dyn.tierStats[t.tier] || t;

    if (filteredCharts.length === 0) {
      continue;
    }

    const chBadgeClass = t.tier === "未划分" ? "unassigned" : "adv";
    const isCollapsed = dbm9TierCollapsed[t.tier] ?? (t.tier === "未划分");
    const collapsedClass = isCollapsed ? " collapsed" : "";

    let displayCharts = filteredCharts;
    let hasMoreUnassigned = false;
    if (t.tier === "未划分" && filteredCharts.length > unassignedDbm9Limit) {
      displayCharts = filteredCharts.slice(0, unassignedDbm9Limit);
      hasMoreUnassigned = true;
    }

    const chartsHtml = displayCharts.map(ch => renderDbmChartCard(ch, t, "dbm9")).join("");

    visibleTiersHtml.push(`
      <div class="dbr-tier-section${collapsedClass}" id="dbm9-tier-sec-${t.tier}">
        <div class="dbr-tier-header" onclick="toggleDbm9Tier('${t.tier}')">
          <div class="tier-badge ${chBadgeClass}">☆9 DBM ${t.tier}</div>
          <div class="tier-meta">
            <span class="tier-chapter-tag">${t.table_name}</span>
            <span class="tier-counts">
              通关: <b>${st.green_cleared}</b> / ${st.total} (${st.green_clear_rate}%)
              ${filteredCharts.length !== st.total ? `<span style="color: var(--accent-gold); font-size: 0.75rem; margin-left: 0.4rem;">(匹配 ${filteredCharts.length})</span>` : ""}
            </span>
          </div>

          <div class="tier-progress-bar">
            <div class="tier-progress-fill" style="width: ${st.green_clear_rate}%; background: linear-gradient(90deg, #ff9100, #ffd700);"></div>
          </div>

          <button type="button" class="tier-bingo-btn dbm" onclick="event.stopPropagation(); openBingoModal('DBM9', '${escapeHtml(t.tier)}')" title="从 ☆9 DBM ${escapeHtml(t.tier)} 随机抽歌创建 Bingo">
            🎲 Bingo
          </button>

          <div class="tier-collapse-arrow">▼</div>
        </div>

        <div class="dbr-charts-grid">
          ${chartsHtml}
          ${hasMoreUnassigned ? `
            <div style="grid-column: 1 / -1; text-align: center; padding: 1rem;">
              <button class="btn-secondary" onclick="loadMoreUnassignedDbm9()">
                ⬇️ 加载更多「未划分」☆9 曲目 (当前已显示 ${displayCharts.length} / ${filteredCharts.length} 首)
              </button>
            </div>
          ` : ""}
        </div>
      </div>
    `);
  }

  if (visibleTiersHtml.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-muted); background: var(--bg-card); border-radius: 8px;">
        🔍 没有找到符合当前筛选条件的 ☆9 DBM 曲目。
      </div>
    `;
  } else {
    container.innerHTML = visibleTiersHtml.join("");
  }
}

// ------------------- DBM ☆10 TABLE -------------------

async function loadDbm10Table() {
  ensureVersionSelectPopulated("dbm10-version-select");
  const container = document.getElementById("dbm10-tiers-container");
  if (!currentDbm10Data) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-secondary);">
        <div class="spinner"></div>
        <div style="margin-top: 1rem;">正在加载 ☆10 DBM 难易度表数据...</div>
      </div>
    `;
  }

  try {
    const uid = getCurrentUserId();
    const res = await fetch("/api/dbm-table?table_name=" + encodeURIComponent("☆10 DBM 难易度表") + "&user_id=" + uid);
    const data = await res.json();
    currentDbm10Data = data;
    renderDbm10Tiers();
  } catch (err) {
    console.error("Failed to load DBM10 table:", err);
    container.innerHTML = `
      <div style="text-align: center; padding: 2rem; color: #ff5252;">
        加载 ☆10 DBM 难易度表失败，请检查网络或后端状态。
      </div>
    `;
  }
}

function renderDbm10Overview(summary) {
  if (!summary) return;
  document.getElementById("dbm10-stat-total").innerText = summary.total_charts.toLocaleString();

  renderLampStackedBar("dbm10-lamp-bar", summary.lamp_breakdown || {});
}

function renderDbm10TierNav(tiers, tierStats = {}) {
  const navContainer = document.getElementById("dbm10-tier-nav");
  if (!navContainer || !tiers) return;

  navContainer.innerHTML = tiers.map(t => {
    const chClass = t.tier === "未划分" ? "unassigned" : "kaiden";
    const st = tierStats[t.tier] || t;
    const isAllClear = st.total > 0 && st.green_cleared === st.total;
    const extraClass = isAllClear ? " all-cleared" : "";

    return `
      <button class="tier-nav-pill ${chClass}${extraClass}" onclick="jumpToDbm10Tier('${t.tier}')" title="☆10 DBM ${t.tier}: 已绿灯通关 ${st.green_cleared}/${st.total}">
        <span>${t.tier}</span>
        <span style="font-size: 0.7rem; opacity: 0.85;">${st.green_cleared}/${st.total}</span>
      </button>
    `;
  }).join("");
}

function onDbm10FilterChange() {
  currentDbm10Lamp = document.getElementById("dbm10-lamp-select").value;
  currentDbm10Avail = document.getElementById("dbm10-avail-select")?.value || "AC_PLAYABLE";
  currentDbm10Version = document.getElementById("dbm10-version-select")?.value || "";
  currentDbm10Sort = document.getElementById("dbm10-sort-select")?.value || "level_title";
  renderDbm10Tiers();
}

function onDbm10SearchInput() {
  const input = document.getElementById("dbm10-search-input");
  currentDbm10Search = input.value.trim().toLowerCase();
  document.getElementById("dbm10-clear-search").style.display = currentDbm10Search ? "block" : "none";
  renderDbm10Tiers();
}

function clearDbm10Search() {
  document.getElementById("dbm10-search-input").value = "";
  currentDbm10Search = "";
  document.getElementById("dbm10-clear-search").style.display = "none";
  renderDbm10Tiers();
}

function jumpToDbm10Tier(tierName) {
  dbm10TierCollapsed[tierName] = false;
  renderDbm10Tiers();

  setTimeout(() => {
    const el = document.getElementById(`dbm10-tier-sec-${tierName}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.style.borderColor = "var(--accent-gold)";
      el.style.boxShadow = "0 0 15px rgba(255, 215, 0, 0.4)";
      setTimeout(() => {
        el.style.borderColor = "";
        el.style.boxShadow = "";
      }, 1500);
    }
  }, 50);
}

function toggleDbm10Tier(tierName) {
  dbm10TierCollapsed[tierName] = !dbm10TierCollapsed[tierName];
  const sec = document.getElementById(`dbm10-tier-sec-${tierName}`);
  if (sec) {
    if (dbm10TierCollapsed[tierName]) {
      sec.classList.add("collapsed");
    } else {
      sec.classList.remove("collapsed");
    }
  }
}

function toggleAllDbm10Tiers(expand) {
  (currentDbm10Data?.tiers || []).forEach(t => {
    dbm10TierCollapsed[t.tier] = !expand;
  });
  renderDbm10Tiers();
}

function loadMoreUnassignedDbm10() {
  unassignedDbm10Limit += 100;
  renderDbm10Tiers();
}

function renderDbm10Tiers() {
  const container = document.getElementById("dbm10-tiers-container");
  if (!currentDbm10Data || !currentDbm10Data.tiers) return;

  const tiers = currentDbm10Data.tiers;
  const dyn = computeDynamicStats(tiers, currentDbm10Avail, currentDbm10Version, "", false);
  renderDbm10Overview(dyn.summary);
  renderDbm10TierNav(tiers, dyn.tierStats);

  let visibleTiersHtml = [];

  for (const t of tiers) {
    const filteredCharts = sortTierCharts(t.charts.filter(ch => {
      if (!matchChartAvail(ch, currentDbm10Avail)) return false;
      if (currentDbm10Version && String(ch.version) !== String(currentDbm10Version)) return false;
      if (!matchChartSearchText(ch, currentDbm10Search)) return false;
      if (currentDbm10Lamp) {
        const l = currentDbm10Lamp;
        if (l === "green_cleared" && ch.rank < 3) return false;
        if (l === "cleared" && ch.rank < 2) return false;
        if (l === "not_cleared" && ch.rank >= 2) return false;
        if (l === "noplay" && ch.lamp !== "NO_PLAY") return false;
        if (l === "failed" && ch.lamp !== "FAILED") return false;
        if (l === "assist" && ch.lamp !== "A-CLEAR") return false;
        if (l === "easy" && ch.lamp !== "E-CLEAR") return false;
        if (l === "clear" && ch.lamp !== "CLEAR") return false;
        if (l === "hard" && ch.lamp !== "H-CLEAR" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "exh" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "fc" && ch.lamp !== "FC") return false;
      }
      return true;
    }), currentDbm10Sort);

    const st = dyn.tierStats[t.tier] || t;

    if (filteredCharts.length === 0) {
      continue;
    }

    const chBadgeClass = t.tier === "未划分" ? "unassigned" : "kaiden";
    const isCollapsed = dbm10TierCollapsed[t.tier] ?? (t.tier === "未划分");
    const collapsedClass = isCollapsed ? " collapsed" : "";

    let displayCharts = filteredCharts;
    let hasMoreUnassigned = false;
    if (t.tier === "未划分" && filteredCharts.length > unassignedDbm10Limit) {
      displayCharts = filteredCharts.slice(0, unassignedDbm10Limit);
      hasMoreUnassigned = true;
    }

    const chartsHtml = displayCharts.map(ch => renderDbmChartCard(ch, t, "dbm10")).join("");

    visibleTiersHtml.push(`
      <div class="dbr-tier-section${collapsedClass}" id="dbm10-tier-sec-${t.tier}">
        <div class="dbr-tier-header" onclick="toggleDbm10Tier('${t.tier}')">
          <div class="tier-badge ${chBadgeClass}">☆10 DBM ${t.tier}</div>
          <div class="tier-meta">
            <span class="tier-chapter-tag">${t.table_name}</span>
            <span class="tier-counts">
              通关: <b>${st.green_cleared}</b> / ${st.total} (${st.green_clear_rate}%)
              ${filteredCharts.length !== st.total ? `<span style="color: var(--accent-gold); font-size: 0.75rem; margin-left: 0.4rem;">(匹配 ${filteredCharts.length})</span>` : ""}
            </span>
          </div>

          <div class="tier-progress-bar">
            <div class="tier-progress-fill" style="width: ${st.green_clear_rate}%; background: linear-gradient(90deg, #ff9100, #ffd700);"></div>
          </div>

          <button type="button" class="tier-bingo-btn dbm" onclick="event.stopPropagation(); openBingoModal('DBM10', '${escapeHtml(t.tier)}')" title="从 ☆10 DBM ${escapeHtml(t.tier)} 随机抽歌创建 Bingo">
            🎲 Bingo
          </button>

          <div class="tier-collapse-arrow">▼</div>
        </div>

        <div class="dbr-charts-grid">
          ${chartsHtml}
          ${hasMoreUnassigned ? `
            <div style="grid-column: 1 / -1; text-align: center; padding: 1rem;">
              <button class="btn-secondary" onclick="loadMoreUnassignedDbm10()">
                ⬇️ 加载更多「未划分」☆10 曲目 (当前已显示 ${displayCharts.length} / ${filteredCharts.length} 首)
              </button>
            </div>
          ` : ""}
        </div>
      </div>
    `);
  }

  if (visibleTiersHtml.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-muted); background: var(--bg-card); border-radius: 8px;">
        🔍 没有找到符合当前筛选条件的 ☆10 DBM 曲目。
      </div>
    `;
  } else {
    container.innerHTML = visibleTiersHtml.join("");
  }
}

// ------------------- DBM ☆11 TABLE -------------------

async function loadDbm11Table() {
  ensureVersionSelectPopulated("dbm11-version-select");
  const container = document.getElementById("dbm11-tiers-container");
  if (!currentDbm11Data) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-secondary);">
        <div class="spinner"></div>
        <div style="margin-top: 1rem;">正在加载 ☆11 DBM 难易度表数据...</div>
      </div>
    `;
  }

  try {
    const uid = getCurrentUserId();
    const res = await fetch("/api/dbm-table?table_name=" + encodeURIComponent("☆11 DBM 难易度表") + "&user_id=" + uid);
    const data = await res.json();
    currentDbm11Data = data;
    renderDbm11Tiers();
  } catch (err) {
    console.error("Failed to load DBM11 table:", err);
    container.innerHTML = `
      <div style="text-align: center; padding: 2rem; color: #ff5252;">
        加载 ☆11 DBM 难易度表失败，请检查网络或后端状态。
      </div>
    `;
  }
}

function renderDbm11Overview(summary) {
  if (!summary) return;
  document.getElementById("dbm11-stat-total").innerText = summary.total_charts.toLocaleString();
  renderLampStackedBar("dbm11-lamp-bar", summary.lamp_breakdown || {});
}

function renderDbm11TierNav(tiers, tierStats = {}) {
  const navContainer = document.getElementById("dbm11-tier-nav");
  if (!navContainer || !tiers) return;

  navContainer.innerHTML = tiers.map(t => {
    const chClass = t.tier === "未划分" ? "unassigned" : "kaiden";
    const st = tierStats[t.tier] || t;
    const isAllClear = st.total > 0 && st.green_cleared === st.total;
    const extraClass = isAllClear ? " all-cleared" : "";

    return `
      <button class="tier-nav-pill ${chClass}${extraClass}" onclick="jumpToDbm11Tier('${t.tier}')" title="☆11 DBM ${t.tier}: 已绿灯通关 ${st.green_cleared}/${st.total}">
        <span>${t.tier}</span>
        <span style="font-size: 0.7rem; opacity: 0.85;">${st.green_cleared}/${st.total}</span>
      </button>
    `;
  }).join("");
}

function onDbm11FilterChange() {
  currentDbm11Lamp = document.getElementById("dbm11-lamp-select").value;
  currentDbm11Avail = document.getElementById("dbm11-avail-select")?.value || "AC_PLAYABLE";
  currentDbm11Version = document.getElementById("dbm11-version-select")?.value || "";
  currentDbm11Sort = document.getElementById("dbm11-sort-select")?.value || "level_title";
  renderDbm11Tiers();
}

function onDbm11SearchInput() {
  const input = document.getElementById("dbm11-search-input");
  currentDbm11Search = input.value.trim().toLowerCase();
  document.getElementById("dbm11-clear-search").style.display = currentDbm11Search ? "block" : "none";
  renderDbm11Tiers();
}

function clearDbm11Search() {
  document.getElementById("dbm11-search-input").value = "";
  currentDbm11Search = "";
  document.getElementById("dbm11-clear-search").style.display = "none";
  renderDbm11Tiers();
}

function jumpToDbm11Tier(tierName) {
  dbm11TierCollapsed[tierName] = false;
  renderDbm11Tiers();

  setTimeout(() => {
    const el = document.getElementById(`dbm11-tier-sec-${tierName}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.style.borderColor = "var(--accent-gold)";
      el.style.boxShadow = "0 0 15px rgba(255, 215, 0, 0.4)";
      setTimeout(() => {
        el.style.borderColor = "";
        el.style.boxShadow = "";
      }, 1500);
    }
  }, 50);
}

function toggleDbm11Tier(tierName) {
  dbm11TierCollapsed[tierName] = !dbm11TierCollapsed[tierName];
  const sec = document.getElementById(`dbm11-tier-sec-${tierName}`);
  if (sec) {
    if (dbm11TierCollapsed[tierName]) {
      sec.classList.add("collapsed");
    } else {
      sec.classList.remove("collapsed");
    }
  }
}

function toggleAllDbm11Tiers(expand) {
  (currentDbm11Data?.tiers || []).forEach(t => {
    dbm11TierCollapsed[t.tier] = !expand;
  });
  renderDbm11Tiers();
}

function loadMoreUnassignedDbm11() {
  unassignedDbm11Limit += 100;
  renderDbm11Tiers();
}

function renderDbm11Tiers() {
  const container = document.getElementById("dbm11-tiers-container");
  if (!currentDbm11Data || !currentDbm11Data.tiers) return;

  const tiers = currentDbm11Data.tiers;
  const dyn = computeDynamicStats(tiers, currentDbm11Avail, currentDbm11Version, "", false);
  renderDbm11Overview(dyn.summary);
  renderDbm11TierNav(tiers, dyn.tierStats);

  let visibleTiersHtml = [];

  for (const t of tiers) {
    const filteredCharts = sortTierCharts(t.charts.filter(ch => {
      if (!matchChartAvail(ch, currentDbm11Avail)) return false;
      if (currentDbm11Version && String(ch.version) !== String(currentDbm11Version)) return false;
      if (!matchChartSearchText(ch, currentDbm11Search)) return false;
      if (currentDbm11Lamp) {
        const l = currentDbm11Lamp;
        if (l === "green_cleared" && ch.rank < 3) return false;
        if (l === "cleared" && ch.rank < 2) return false;
        if (l === "not_cleared" && ch.rank >= 2) return false;
        if (l === "noplay" && ch.lamp !== "NO_PLAY") return false;
        if (l === "failed" && ch.lamp !== "FAILED") return false;
        if (l === "assist" && ch.lamp !== "A-CLEAR") return false;
        if (l === "easy" && ch.lamp !== "E-CLEAR") return false;
        if (l === "clear" && ch.lamp !== "CLEAR") return false;
        if (l === "hard" && ch.lamp !== "H-CLEAR" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "exh" && ch.lamp !== "EXH" && ch.lamp !== "FC") return false;
        if (l === "fc" && ch.lamp !== "FC") return false;
      }
      return true;
    }), currentDbm11Sort);

    const st = dyn.tierStats[t.tier] || t;

    if (filteredCharts.length === 0) {
      continue;
    }

    const chBadgeClass = t.tier === "未划分" ? "unassigned" : "kaiden";
    const isCollapsed = dbm11TierCollapsed[t.tier] ?? (t.tier === "未划分");
    const collapsedClass = isCollapsed ? " collapsed" : "";

    let displayCharts = filteredCharts;
    let hasMoreUnassigned = false;
    if (t.tier === "未划分" && filteredCharts.length > unassignedDbm11Limit) {
      displayCharts = filteredCharts.slice(0, unassignedDbm11Limit);
      hasMoreUnassigned = true;
    }

    const chartsHtml = displayCharts.map(ch => renderDbmChartCard(ch, t, "dbm11")).join("");

    visibleTiersHtml.push(`
      <div class="dbr-tier-section${collapsedClass}" id="dbm11-tier-sec-${t.tier}">
        <div class="dbr-tier-header" onclick="toggleDbm11Tier('${t.tier}')">
          <div class="tier-badge ${chBadgeClass}">☆11 DBM ${t.tier}</div>
          <div class="tier-meta">
            <span class="tier-chapter-tag">${t.table_name}</span>
            <span class="tier-counts">
              通关: <b>${st.green_cleared}</b> / ${st.total} (${st.green_clear_rate}%)
              ${filteredCharts.length !== st.total ? `<span style="color: var(--accent-gold); font-size: 0.75rem; margin-left: 0.4rem;">(匹配 ${filteredCharts.length})</span>` : ""}
            </span>
          </div>

          <div class="tier-progress-bar">
            <div class="tier-progress-fill" style="width: ${st.green_clear_rate}%; background: linear-gradient(90deg, #ff9100, #ffd700);"></div>
          </div>

          <button type="button" class="tier-bingo-btn dbm" onclick="event.stopPropagation(); openBingoModal('DBM11', '${escapeHtml(t.tier)}')" title="从 ☆11 DBM ${escapeHtml(t.tier)} 随机抽歌创建 Bingo">
            🎲 Bingo
          </button>

          <div class="tier-collapse-arrow">▼</div>
        </div>

        <div class="dbr-charts-grid">
          ${chartsHtml}
          ${hasMoreUnassigned ? `
            <div style="grid-column: 1 / -1; text-align: center; padding: 1rem;">
              <button class="btn-secondary" onclick="loadMoreUnassignedDbm11()">
                ⬇️ 加载更多「未划分」☆11 曲目 (当前已显示 ${displayCharts.length} / ${filteredCharts.length} 首)
              </button>
            </div>
          ` : ""}
        </div>
      </div>
    `);
  }

  if (visibleTiersHtml.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 3rem; color: var(--text-muted); background: var(--bg-card); border-radius: 8px;">
        🔍 没有找到符合当前筛选条件的 ☆11 DBM 曲目。
      </div>
    `;
  } else {
    container.innerHTML = visibleTiersHtml.join("");
  }
}

// ------------------- DBM SHARED HELPERS -------------------

function renderDbmChartCard(ch, tier, prefix) {
  const lampClass = getLampCardClass(ch.lamp);
  const diffChar = ch.difficulty.slice(0, 1);
  const diffBadgeClass = `card-diff-${diffChar}`;

  const verLabel = formatSongVersion(ch.version, ch.version_name);
  let bottomLeftText = `<span>${escapeHtml(verLabel)}</span>`;
  const isStreaming = ch.is_streaming || ch.source === "streaming" || (typeof ch.image_path === "string" && ch.image_path.startsWith("stream:"));
  if (isStreaming && ch.score && ch.score > 0) {
    bottomLeftText = `<span>${escapeHtml(verLabel)} · <b class="card-score-val" title="🎥 直播流识别成绩" style="color: #00e5ff;">🎥 ${ch.score}</b>${ch.dj_level ? ` (${ch.dj_level})` : ""}</span>`;
  } else if (ch.has_image && ch.score && ch.score > 0) {
    const sourceIcon = typeof ch.image_path === "string" && ch.image_path.startsWith("local://") ? "📱" : "📷";
    const sourceTitle = sourceIcon === "📱" ? "设备本地识别成绩" : "照片实录成绩";
    bottomLeftText = `<span>${escapeHtml(verLabel)} · <b class="card-score-val" title="${sourceTitle}">${sourceIcon} ${ch.score}</b>${ch.dj_level ? ` (${ch.dj_level})` : ""}</span>`;
  } else if ((ch.is_manual || (ch.lamp && ch.lamp !== "NO_PLAY")) && !ch.score) {
    bottomLeftText = `<span>${escapeHtml(verLabel)} · <span class="card-manual-tag" title="⚡ 手动点灯 (未拍照存分)">⚡点灯</span></span>`;
  }

  const safeTitle = escapeHtml(ch.song_title);
  const safeBase = escapeHtml(ch.base_title || ch.song_title);
  const safeSub = escapeHtml(ch.subtitle || "");

  let tagBadgeHtml = "";
  if (ch.availability === "INF") {
    tagBadgeHtml = `<span class="card-tag-inf" title="INFINITAS 收录曲 (现行街机未收录)">INF</span>`;
  } else if (ch.availability === "DEL") {
    tagBadgeHtml = `<span class="card-tag-del" title="街机 / INF 均未收录 (CS独占或版权削除)">DEL</span>`;
  }

  let titleHtml = `<div class="card-title-text" title="${safeTitle}">${safeTitle}</div>`;
  if (ch.subtitle) {
    titleHtml = `
      <div class="card-title-text" title="${safeTitle}">
        <span class="card-title-main">${safeBase}</span>
        <span class="card-title-sub">${safeSub}</span>
      </div>
    `;
  }

  return `
    <div class="dbr-chart-card ${lampClass}" id="${prefix}-card-${ch.song_key}-${ch.difficulty}" onclick="openDbmModalByKey('${ch.song_key}', '${ch.difficulty}', ${ch.level})">
      <div class="card-top-row">
        <div class="card-badges-left">
          <span class="card-diff-badge ${diffBadgeClass}">${diffChar}</span>
          <span class="card-lvl-badge">☆${ch.level}</span>
          ${tagBadgeHtml}
        </div>
        <span class="card-lamp-badge ${getLampPillClass(ch.lamp)}">${formatLampShort(ch.lamp)}</span>
      </div>

      ${titleHtml}

      <div class="card-bottom-row">
        ${bottomLeftText}
        <div class="card-bottom-right">
          ${ch.dbr_tier ? `<span class="card-sub-tier-label" title="DBR 难易度表档位">${escapeHtml(ch.dbr_tier)}</span>` : ""}
          <span class="card-main-tier-label">${tier.tier}</span>
        </div>
      </div>
    </div>
  `;
}

function openDbmModalByKey(songKey, difficulty, level) {
  const data = (level === 11) ? currentDbm11Data : ((level === 10) ? currentDbm10Data : currentDbm9Data);
  if (!data || !data.tiers) return;
  for (const t of data.tiers) {
    for (const ch of t.charts) {
      if (ch.song_key === songKey && ch.difficulty === difficulty) {
        openDbmModal(ch, t);
        return;
      }
    }
  }
}

function openDbmModal(chart, tier) {
  pendingModalRecognition = null;
  selectedModalChart = { ...chart, tier: tier.tier, chapter: tier.table_name, context: "DBM" };

  const verStr = formatSongVersion(chart.version, chart.version_name);
  const dbrSuffix = chart.dbr_tier ? ` (DBR: ${chart.dbr_tier})` : "";
  document.getElementById("modal-tier-badge").innerText = `DBM (右M) · ${tier.table_name} · ${tier.tier}${dbrSuffix}`;
  document.getElementById("modal-song-title").innerText = chart.song_title;
  document.getElementById("modal-song-meta").innerText = `${verStr} · ${chart.raw_title} · ID: #${chart.id}`;
  document.getElementById("modal-diff-level").innerText = `${chart.difficulty} ☆${chart.level}`;
  document.getElementById("modal-notes-count").innerText = `${chart.notes * 2} notes`;

  const statusEl = document.getElementById("modal-scan-status");
  if (statusEl) {
    statusEl.style.display = "none";
    statusEl.innerHTML = "";
  }

  updateModalScoreDisplay(chart);
  updateModalToggleButtons("DBM");
  applyModalAuthVisibility();
  document.getElementById("dbr-modal").style.display = "flex";

  loadChartVotesAndRender("modal-tier-vote-container", chart.song_key, chart.difficulty, "DBM");
  loadChartLeaderboard(chart.song_key, chart.difficulty, "DBM");
}

// ==============================================================
// TIER VOTING & COMMENTS SYSTEM CLIENT LOGIC
// ==============================================================

let chartVotesCache = {};

async function loadChartVotesAndRender(containerId, songKey, difficulty, tableType, autoExpandProposal = false) {
  const container = document.getElementById(containerId);
  if (!container) return;

  container.style.display = "block";
  container.innerHTML = `
    <div style="text-align: center; color: var(--text-muted); font-size: 0.85rem; padding: 0.8rem;">
      <span class="spinner" style="display: inline-block; width: 14px; height: 14px; vertical-align: middle; margin-right: 6px;"></span>
      正在加载...
    </div>
  `;

  try {
    const uid = getCurrentUserId();
    const res = await fetch(`/api/chart-votes?song_key=${encodeURIComponent(songKey)}&difficulty=${encodeURIComponent(difficulty)}&table_type=${encodeURIComponent(tableType)}&user_id=${uid}`);
    const data = await res.json();
    chartVotesCache[containerId] = data;
    renderChartVotesSection(containerId, data, autoExpandProposal);
  } catch (err) {
    console.error("Failed to load chart votes:", err);
    container.innerHTML = `
      <div style="color: var(--text-muted); font-size: 0.8rem; text-align: center; padding: 0.6rem;">
        暂无法加载数据
      </div>
    `;
  }
}

function renderChartVotesSection(containerId, data, forceExpand = false) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const isUnassigned = data.is_unassigned;
  const currentTier = data.current_tier;
  const allowedTiers = data.allowed_tiers || [];
  const votes = data.votes || [];
  const myVote = data.my_vote;
  const tableType = data.table_type;
  const isDbr = tableType === "DBR";
  const isCnChecked = myVote ? Boolean(myVote.is_cn) : Boolean(data.is_cn_isolated);

  // CN Checkbox for DBR
  let cnCheckboxHtml = "";
  if (isDbr) {
    cnCheckboxHtml = `
      <label class="tier-vote-cn-check" title="勾选标记该谱面是否含 Charge Note (CN/HCN) 要素">
        <input type="checkbox" id="${containerId}-cn-checkbox" ${isCnChecked ? "checked" : ""}>
        <span>CN</span>
      </label>
    `;
  }

  // Header Row: title on left, subtle "提案" button on right (if assigned)
  let headerRightHtml = "";
  if (!isUnassigned) {
    headerRightHtml = `
      <button class="tier-propose-btn ${myVote ? 'active' : ''}" id="${containerId}-propose-btn" onclick="toggleProposalPanel('${containerId}')" title="难度提案 (限当前档位 ±2 阶)">
        <span>提案 (+2/-2)</span>
      </button>
    `;
  }

  // Voting / Proposal Panel
  const panelVisible = isUnassigned || forceExpand || Boolean(myVote);
  const panelClass = isUnassigned ? "tier-vote-panel unassigned-panel" : "tier-vote-panel";

  let panelPrompt = "";
  if (isUnassigned) {
    panelPrompt = `
      <div style="font-size: 0.85rem; font-weight: 700; color: #ffb300; margin-bottom: 0.3rem;">
        🎯 未划分谱面 · 体感定级
      </div>
    `;
  } else {
    panelPrompt = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.3rem;">
        <span style="font-size: 0.82rem; font-weight: 700; color: var(--accent-cyan);">
          💡 难度提案 (原评: <b>${escapeHtml(currentTier)}</b>)
        </span>
        <span style="font-size: 0.72rem; color: var(--text-muted);">
          限 ±2 阶
        </span>
      </div>
    `;
  }

  // Pills list
  const selectedTierVal = myVote ? myVote.voted_tier : (isUnassigned ? (allowedTiers[0]?.tier || "") : currentTier);
  let pillsHtml = allowedTiers.map(t => {
    let offsetClass = "offset-0";
    if (t.offset === 2) offsetClass = "offset-p2";
    else if (t.offset === 1) offsetClass = "offset-p1";
    else if (t.offset === -1) offsetClass = "offset-m1";
    else if (t.offset === -2) offsetClass = "offset-m2";

    const isSel = (t.tier === selectedTierVal) ? "selected" : "";
    return `
      <button type="button" class="tier-vote-pill ${offsetClass} ${isSel}" data-tier="${escapeHtml(t.tier)}" onclick="selectVoteTierPill('${containerId}', '${escapeHtml(t.tier)}')">
        ${escapeHtml(t.label || t.tier)}
      </button>
    `;
  }).join("");

  const voteCommentVal = myVote ? (myVote.comment || "") : "";
  const submitBtnText = myVote ? "保存修改" : "提交";

  const panelHtml = `
    <div id="${containerId}-panel" class="${panelClass}" style="${panelVisible ? '' : 'display: none;'}">
      ${panelPrompt}
      <div class="tier-vote-pills-row" id="${containerId}-pills-row">
        ${pillsHtml}
      </div>
      <input type="hidden" id="${containerId}-selected-tier" value="${escapeHtml(selectedTierVal)}">
      <div class="tier-vote-input-row">
        ${cnCheckboxHtml}
        <input type="text" id="${containerId}-comment-input" class="tier-vote-comment-input" placeholder="Comment (optional)" value="${escapeHtml(voteCommentVal)}" maxlength="120">
        <button type="button" class="btn-vote-submit" onclick="submitChartVoteAction('${containerId}', '${escapeHtml(data.song_key)}', '${escapeHtml(data.difficulty)}', '${escapeHtml(tableType)}')">
          ${submitBtnText}
        </button>
      </div>
    </div>
  `;

  // History Banner from past tier change logs
  let historyBannerHtml = "";
  if (data.history && data.history.length > 0) {
    const latestH = data.history[0];
    const commentsCount = latestH.comments ? latestH.comments.length : 0;
    const isCnIsolated = latestH.is_cn;
    const cnBadge = isCnIsolated ? `<span class="card-tag-cn" style="font-size: 0.62rem; margin-left: 0.2rem;">CN</span>` : "";
    historyBannerHtml = `
      <div class="changelog-song-history-banner">
        <span>📜 历史定级: <b>${escapeHtml(latestH.old_tier)}</b> ➔ <b>${escapeHtml(latestH.new_tier)}</b>${cnBadge} <span style="color: var(--text-muted); font-size: 0.72rem;">(${escapeHtml(latestH.changed_at)})</span></span>
        <a href="javascript:void(0)" onclick="openSongChangeLogModal('${escapeHtml(data.song_key)}', '${escapeHtml(data.difficulty)}', '${escapeHtml(data.table_type)}')">查看变更讨论 (${commentsCount})</a>
      </div>
    `;
  }

  // Comments / Votes List
  let commentsListHtml = "";
  if (votes.length === 0) {
    commentsListHtml = `
      <div class="comment-empty-tip">
        💬 当前评级暂无新留言 / 提案
      </div>
    `;
  } else {
    commentsListHtml = `
      <div class="comment-list">
        ${votes.map(v => {
          let badgeClass = "comment-tier-badge";
          let offsetTag = "";
          if (v.tier_offset > 0) {
            badgeClass += " offset-high";
            offsetTag = ` (+${v.tier_offset})`;
          } else if (v.tier_offset < 0) {
            badgeClass += " offset-low";
            offsetTag = ` (${v.tier_offset})`;
          }

          const isMe = v.user_id === getCurrentUserId();
          const meTag = isMe ? `<span style="font-size: 0.68rem; color: var(--accent-cyan); margin-left: 0.3rem;">(我)</span>` : "";
          const cnTag = v.is_cn ? `<span class="card-tag-cn" style="font-size: 0.65rem; margin-left: 0.25rem;" title="标记为 CN 谱面">CN</span>` : "";
          const commentTextHtml = v.comment ? `<div class="comment-text">${escapeHtml(v.comment)}</div>` : "";

          return `
            <div class="comment-item">
              <div class="comment-item-top">
                <div class="comment-author-badge">
                  <span>👤 ${escapeHtml(v.dj_name)}</span>
                  ${meTag}
                  <span class="${badgeClass}">${escapeHtml(v.voted_tier)}${offsetTag}</span>
                  ${cnTag}
                </div>
                <div class="comment-time">${escapeHtml(v.created_at || "")}</div>
              </div>
              ${commentTextHtml}
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  const cnVotesCount = votes.filter(v => v.is_cn).length;
  let cnHeaderBadge = "";
  if (isDbr && cnVotesCount > 0) {
    cnHeaderBadge = `<span class="card-tag-cn" style="font-size: 0.65rem; margin-left: 0.35rem;" title="已有 ${cnVotesCount} 人标记为 CN">CN ${cnVotesCount}</span>`;
  }

  container.innerHTML = `
    ${historyBannerHtml}
    <div class="tier-vote-header-row">
      <div class="tier-vote-title">
        <span>💬 难度体感</span>
        <span style="font-size: 0.75rem; color: var(--text-muted); font-weight: normal;">(${votes.length})</span>
        ${cnHeaderBadge}
      </div>
      ${headerRightHtml}
    </div>
    ${panelHtml}
    <div class="comment-section-box">
      ${commentsListHtml}
    </div>
  `;
}

function toggleProposalPanel(containerId) {
  const panel = document.getElementById(`${containerId}-panel`);
  const btn = document.getElementById(`${containerId}-propose-btn`);
  if (!panel) return;
  if (panel.style.display === "none") {
    panel.style.display = "block";
    if (btn) btn.classList.add("active");
  } else {
    panel.style.display = "none";
    if (btn) btn.classList.remove("active");
  }
}

function selectVoteTierPill(containerId, tier) {
  const input = document.getElementById(`${containerId}-selected-tier`);
  if (input) input.value = tier;
  const row = document.getElementById(`${containerId}-pills-row`);
  if (!row) return;
  row.querySelectorAll(".tier-vote-pill").forEach(p => {
    if (p.getAttribute("data-tier") === tier) {
      p.classList.add("selected");
    } else {
      p.classList.remove("selected");
    }
  });
}

async function submitChartVoteAction(containerId, songKey, difficulty, tableType) {
  const tierInput = document.getElementById(`${containerId}-selected-tier`);
  const commentInput = document.getElementById(`${containerId}-comment-input`);
  const cnCheckbox = document.getElementById(`${containerId}-cn-checkbox`);
  const votedTier = tierInput ? tierInput.value.trim() : "";
  const comment = commentInput ? commentInput.value.trim() : "";
  const isCn = cnCheckbox ? cnCheckbox.checked : false;

  if (!votedTier) {
    alert("请选择您认为的体感难度档位！");
    return;
  }

  try {
    const res = await fetch("/api/chart-votes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        song_key: songKey,
        difficulty: difficulty,
        table_type: tableType,
        voted_tier: votedTier,
        is_cn: isCn,
        comment: comment,
        user_id: getCurrentUserId()
      })
    });
    const result = await res.json();
    if (result.success) {
      await loadChartVotesAndRender(containerId, songKey, difficulty, tableType, false);
    } else {
      alert("提交失败: " + (result.detail || "未知错误"));
    }
  } catch (err) {
    console.error("Submit vote error:", err);
    alert("网络错误，提交投票失败");
  }
}

// ==============================================================
// TIER CHANGE LOG MODAL & CLIENT LOGIC
// ==============================================================

let currentChangeLogTableType = 'DBR';
let currentChangeLogLevel = null;
let allChangeLogsCache = [];

async function openChangeLogModal(tableType = 'DBR', level = null, filterSongTitle = '') {
  currentChangeLogTableType = tableType;
  currentChangeLogLevel = level;
  const modal = document.getElementById('changelog-modal');
  if (!modal) return;

  modal.style.display = 'flex';
  const badge = document.getElementById('changelog-table-badge');
  if (badge) {
    if (tableType === 'DBR') {
      badge.textContent = 'BATTLE DBR 难易度表';
      badge.className = 'changelog-badge-tag';
    } else {
      const lvlStr = level ? `☆${level} ` : '';
      badge.textContent = `BATTLE ${lvlStr}DBM 难易度表`;
      badge.className = 'changelog-badge-tag dbm';
    }
  }

  const searchInput = document.getElementById('changelog-search-input');
  if (searchInput) {
    searchInput.value = filterSongTitle || '';
  }
  const clearBtn = document.getElementById('changelog-clear-search');
  if (clearBtn) {
    clearBtn.style.display = filterSongTitle ? 'inline-block' : 'none';
  }

  await loadAndRenderChangeLog(tableType, level, filterSongTitle);
}

function closeChangeLogModal(e) {
  if (e && e.target && e.target.id !== 'changelog-modal' && !e.target.classList.contains('modal-close-btn')) {
    return;
  }
  const modal = document.getElementById('changelog-modal');
  if (modal) modal.style.display = 'none';
}

async function loadAndRenderChangeLog(tableType, level, searchFilter = '') {
  const container = document.getElementById('changelog-list-container');
  const metaSummary = document.getElementById('changelog-meta-summary');
  if (!container) return;

  container.innerHTML = `
    <div style="text-align: center; padding: 2.5rem; color: var(--text-muted);">
      <span class="spinner" style="display: inline-block; width: 16px; height: 16px; vertical-align: middle; margin-right: 6px;"></span>
      正在加载定级变更记录...
    </div>
  `;

  try {
    let url = `/api/tier-change-logs?table_type=${encodeURIComponent(tableType)}`;
    if (level) url += `&level=${encodeURIComponent(level)}`;
    const res = await fetch(url);
    const data = await res.json();
    allChangeLogsCache = data.logs || [];
    if (metaSummary) {
      metaSummary.textContent = `共计 ${allChangeLogsCache.length} 条定级变更记录`;
    }
    renderFilteredChangeLogs(searchFilter);
  } catch (err) {
    console.error("Failed to load change logs:", err);
    container.innerHTML = `
      <div style="text-align: center; padding: 2rem; color: #ff5555;">
        加载定级变更记录失败，请稍后重试
      </div>
    `;
  }
}

function renderFilteredChangeLogs(searchFilter = '') {
  const container = document.getElementById('changelog-list-container');
  if (!container) return;

  const term = (searchFilter || '').trim().toLowerCase();
  let items = allChangeLogsCache;
  if (term) {
    items = items.filter(it =>
      (it.song_title && it.song_title.toLowerCase().includes(term)) ||
      (it.old_tier && it.old_tier.toLowerCase().includes(term)) ||
      (it.new_tier && it.new_tier.toLowerCase().includes(term)) ||
      (it.difficulty && it.difficulty.toLowerCase().includes(term))
    );
  }

  if (items.length === 0) {
    container.innerHTML = `
      <div style="text-align: center; padding: 2.5rem; color: var(--text-muted); font-size: 0.9rem;">
        🔍 没有找到匹配的定级变更记录
      </div>
    `;
    return;
  }

  container.innerHTML = items.map(it => {
    const isDbm = it.table_type === 'DBM';
    const diffClass = (it.difficulty || 'another').toLowerCase();
    const comments = it.comments || [];
    const commentsCount = comments.length;
    const cnTag = it.is_cn ? `<span class="card-tag-cn" style="font-size: 0.65rem;" title="包含 Charge Note 要素">CN</span>` : "";

    let commentsContentHtml = "";
    if (commentsCount === 0) {
      commentsContentHtml = `
        <div class="changelog-comment-empty">
          💬 此更动未附带外部投票留言
        </div>
      `;
    } else {
      commentsContentHtml = comments.map(c => {
        const cText = (c.comment || '').trim();
        const cCnTag = c.is_cn ? `<span class="card-tag-cn" style="font-size: 0.62rem;">CN</span>` : "";
        const quoteHtml = cText ? `<div class="changelog-comment-quote">“${escapeHtml(cText)}”</div>` : `<div class="changelog-comment-empty">（无附加留言，直接提议定级）</div>`;
        return `
          <div class="changelog-comment-entry">
            <div class="changelog-comment-entry-top">
              <div class="changelog-comment-author">
                <span>👤 ${escapeHtml(c.dj_name || '玩家')}</span>
                <span class="comment-tier-badge">${escapeHtml(c.voted_tier || it.new_tier)}</span>
                ${cCnTag}
              </div>
              <div style="font-size: 0.72rem; color: var(--text-muted);">${escapeHtml(c.created_at || '')}</div>
            </div>
            ${quoteHtml}
          </div>
        `;
      }).join("");
    }

    return `
      <div class="changelog-card" id="changelog-card-${it.id}">
        <div class="changelog-card-header" onclick="toggleChangeLogItem(${it.id})">
          <div class="changelog-song-info">
            <span class="changelog-song-title">${escapeHtml(it.song_title)}</span>
            <span class="changelog-diff-badge ${diffClass}">${escapeHtml(it.difficulty)}</span>
            <div class="changelog-transition-wrap">
              <span class="changelog-tier-pill old">${escapeHtml(it.old_tier)}</span>
              <span style="color: var(--accent-cyan); font-size: 0.85rem;">➔</span>
              <span class="changelog-tier-pill new ${isDbm ? 'dbm' : ''}">${escapeHtml(it.new_tier)}</span>
              ${cnTag}
            </div>
          </div>
          <div class="changelog-meta-right">
            <span>📅 ${escapeHtml(it.changed_at)}</span>
            <button class="changelog-comment-count-btn" type="button" title="点击展开/收起更动讨论">
              <span>💬 ${commentsCount} 条评语</span>
              <span class="changelog-chevron">▼</span>
            </button>
          </div>
        </div>
        <div class="changelog-comments-box" id="changelog-comments-${it.id}" style="display: none;">
          ${commentsContentHtml}
        </div>
      </div>
    `;
  }).join("");
}

function toggleChangeLogItem(id) {
  const card = document.getElementById(`changelog-card-${id}`);
  const box = document.getElementById(`changelog-comments-${id}`);
  if (!card || !box) return;

  if (box.style.display === 'none') {
    box.style.display = 'flex';
    card.classList.add('expanded');
  } else {
    box.style.display = 'none';
    card.classList.remove('expanded');
  }
}

function toggleAllChangeLogItems(expand) {
  const cards = document.querySelectorAll('.changelog-card');
  cards.forEach(card => {
    const box = card.querySelector('.changelog-comments-box');
    if (box) {
      box.style.display = expand ? 'flex' : 'none';
      if (expand) card.classList.add('expanded');
      else card.classList.remove('expanded');
    }
  });
}

function onFilterChangeLog() {
  const input = document.getElementById('changelog-search-input');
  const clearBtn = document.getElementById('changelog-clear-search');
  const term = input ? input.value : '';
  if (clearBtn) {
    clearBtn.style.display = term ? 'inline-block' : 'none';
  }
  renderFilteredChangeLogs(term);
}

function clearChangeLogSearch() {
  const input = document.getElementById('changelog-search-input');
  const clearBtn = document.getElementById('changelog-clear-search');
  if (input) input.value = '';
  if (clearBtn) clearBtn.style.display = 'none';
  renderFilteredChangeLogs('');
}

function openSongChangeLogModal(songKey, difficulty, tableType) {
  const tType = tableType || 'DBR';
  const titleEl = document.getElementById('modal-song-title');
  const songTitle = titleEl ? titleEl.textContent : '';
  openChangeLogModal(tType, null, songTitle);
}


// =========================================================================
// VOD / Livestream Scanner Frontend Logic
// =========================================================================
let currentVodScanTaskId = null;
let vodScanPollTimer = null;
let currentVodResults = [];

function initVodScanner() {
  const btnStart = document.getElementById("btn-start-vod-scan");
  if (!btnStart) return;

  btnStart.addEventListener("click", async () => {
    const url = (document.getElementById("vod-input-url").value || "").trim();
    const startTime = (document.getElementById("vod-input-start").value || "").trim();
    const endTime = (document.getElementById("vod-input-end").value || "").trim();
    const autoSave = document.getElementById("vod-auto-save").checked;

    if (!url || !startTime || !endTime) {
      alert("请完整填写视频链接、开始时间戳和结束时间戳！");
      return;
    }

    btnStart.disabled = true;
    btnStart.innerHTML = `<span class="spinner" style="width:16px;height:16px;display:inline-block;vertical-align:middle;margin-right:6px;"></span> 扫描中...`;

    const progressCard = document.getElementById("vod-progress-card");
    const progressMsg = document.getElementById("vod-progress-msg");
    const progressPercent = document.getElementById("vod-progress-percent");
    const progressBar = document.getElementById("vod-progress-bar");
    const listContainer = document.getElementById("vod-results-list");

    progressCard.style.display = "block";
    progressMsg.innerText = "正在向服务端发起录播解析任务...";
    progressPercent.innerText = "0%";
    progressBar.style.width = "0%";
    listContainer.innerHTML = "";

    try {
      const userId = getCurrentUserId() || "MAIN";
      const res = await fetch("/api/video/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url,
          start_time: startTime,
          end_time: endTime,
          user_id: userId,
          auto_save: autoSave
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.detail || "启动任务失败");
      }
      currentVodScanTaskId = data.task_id;
      pollVodScanStatus();
    } catch (e) {
      alert("启动录播扫描失败: " + e.message);
      btnStart.disabled = false;
      btnStart.innerHTML = `<span>🚀</span> 开始解析录播结算画面`;
      progressCard.style.display = "none";
    }
  });

  const btnSaveAll = document.getElementById("btn-save-all-vod");
  if (btnSaveAll) {
    btnSaveAll.addEventListener("click", async () => {
      if (!currentVodResults.length) return;
      btnSaveAll.disabled = true;
      btnSaveAll.innerText = "正在批量保存...";
      try {
        const userId = getCurrentUserId() || "MAIN";
        const res = await fetch("/api/video/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ results: currentVodResults, user_id: userId })
        });
        const data = await res.json();
        alert(`🎉 成功保存 ${data.saved_count} 首成绩至数据库！`);
        btnSaveAll.innerText = "✅ 全部成绩已存库";
        loadScores();
      } catch (e) {
        alert("保存失败: " + e.message);
        btnSaveAll.disabled = false;
        btnSaveAll.innerText = "💾 全部保存至成绩库";
      }
    });
  }
}

function pollVodScanStatus() {
  if (vodScanPollTimer) clearTimeout(vodScanPollTimer);
  if (!currentVodScanTaskId) return;

  vodScanPollTimer = setTimeout(async () => {
    try {
      const res = await fetch(`/api/video/status/${currentVodScanTaskId}`);
      if (!res.ok) throw new Error("获取状态失败");
      const task = await res.json();

      const progressMsg = document.getElementById("vod-progress-msg");
      const progressPercent = document.getElementById("vod-progress-percent");
      const progressBar = document.getElementById("vod-progress-bar");
      const btnStart = document.getElementById("btn-start-vod-scan");

      if (progressMsg) progressMsg.innerText = task.message || "正在处理...";
      const pct = task.percent || 0;
      if (progressPercent) progressPercent.innerText = `${pct}%`;
      if (progressBar) progressBar.style.width = `${pct}%`;

      if (task.status === "completed") {
        currentVodResults = task.results || [];
        renderVodResults(currentVodResults, task.saved_count);
        btnStart.disabled = false;
        btnStart.innerHTML = `<span>🚀</span> 开始解析录播结算画面`;
        if (task.saved_count > 0) {
          loadScores();
        }
      } else if (task.status === "error") {
        alert("录播扫描发生错误: " + (task.message || "未知错误"));
        btnStart.disabled = false;
        btnStart.innerHTML = `<span>🚀</span> 开始解析录播结算画面`;
      } else {
        pollVodScanStatus();
      }
    } catch (e) {
      console.warn("Poll vod scan status error:", e);
      pollVodScanStatus();
    }
  }, 1000);
}

function renderVodResults(results, savedCount) {
  const container = document.getElementById("vod-results-list");
  const titleEl = document.getElementById("vod-results-title");
  const saveAllBtn = document.getElementById("btn-save-all-vod");

  if (!container) return;
  titleEl.innerText = `已识别结算成绩 (${results.length} 首)` + (savedCount ? ` · 已自动存库 ${savedCount} 首` : "");
  if (saveAllBtn) {
    saveAllBtn.style.display = results.length > 0 && !savedCount ? "inline-block" : "none";
  }

  if (results.length === 0) {
    container.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-secondary); padding: 2rem;">在指定时间范围内未检测到结算画面</div>`;
    return;
  }

  container.innerHTML = results.map((r, idx) => {
    const lampClass = getLampBadgeClass(r.true_lamp);
    return `
      <div class="card" style="border-left: 4px solid var(--accent-gold); padding: 1rem; position: relative;">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 0.5rem;">
          <div style="font-weight: 800; font-size: 1.05rem; color: #fff; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            ${idx + 1}. 《${escapeHtml(r.title)}》
          </div>
          <span class="badge-lamp ${lampClass}">${escapeHtml(r.true_lamp || "CLEAR")}</span>
        </div>
        <div style="font-size: 0.8rem; color: var(--accent-cyan); font-weight: 700; margin-bottom: 0.5rem;">
          ⏱️ 录播时间戳: ${r.timestamp_str}
        </div>
        <div style="display: flex; gap: 0.4rem; flex-wrap: wrap; margin-bottom: 0.7rem;">
          <span class="badge" style="background: ${r.battle_type === 'DBM' ? '#ffd700' : '#00e5ff'}; color: #000; font-weight: 800; font-size: 0.72rem;">
            ${escapeHtml(r.battle_type)} (${escapeHtml(r.mirror_desc || r.mirror_type || "")})
          </span>
          <span class="badge" style="background: ${r.has_ascr ? '#bb86fc' : '#00e676'}; color: #000; font-weight: 800; font-size: 0.72rem;">
            ${r.has_ascr ? "A-SCR (免盘)" : "手打盘"}
          </span>
          <span class="badge" style="background: rgba(255,255,255,0.1); color: #fff; font-size: 0.72rem;">
            ${escapeHtml(r.style || "DP")} ${escapeHtml(r.difficulty || "")} ★${r.level || ""}
          </span>
        </div>
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.4rem; background: rgba(0,0,0,0.3); border-radius: 6px; padding: 0.5rem; text-align: center; margin-bottom: 0.6rem;">
          <div>
            <div style="font-size: 0.68rem; color: var(--text-secondary);">EX SCORE</div>
            <div style="font-size: 1.1rem; font-weight: 800; color: var(--accent-cyan);">${r.ex_score ?? "-"}</div>
          </div>
          <div>
            <div style="font-size: 0.68rem; color: var(--text-secondary);">DJ LEVEL</div>
            <div style="font-size: 1.1rem; font-weight: 800; color: #ffd700;">${r.dj_level ?? "-"}</div>
          </div>
          <div>
            <div style="font-size: 0.68rem; color: var(--text-secondary);">达成率</div>
            <div style="font-size: 0.95rem; font-weight: 800; color: #fff;">${r.score_rate ? r.score_rate + "%" : "-"}</div>
          </div>
        </div>
        <div style="font-size: 0.75rem; color: var(--text-secondary); line-height: 1.4;">
          判定: PG:${r.pgreat ?? "-"} GR:${r.great ?? "-"} GD:${r.good ?? "-"} BD:${r.bad ?? "-"} PR:${r.poor ?? "-"}
        </div>
        ${r.lamp_reason ? `<div style="font-size: 0.72rem; color: #aaa; margin-top: 0.3rem;">依据: ${escapeHtml(r.lamp_reason)}</div>` : ""}
      </div>
    `;
  }).join("");
}

// Ensure initVodScanner is called on load
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initVodScanner);
} else {
  initVodScanner();
}

// ==============================================================
// BINGO GENERATOR MODAL & EAGATE JAVASCRIPT EXPORTER
// ==============================================================

let currentBingoTableType = "DBR"; // "DBR", "DBM9", "DBM10"
let currentBingoTierName = "ЯЯ1";
let currentBingoSize = 25; // 9, 16, 25
let currentBingoPickedCharts = [];
let currentBingoBackupCharts = [];

function getBingoTableData(tableType) {
  if (tableType === "DBM9") return currentDbm9Data;
  if (tableType === "DBM10") return currentDbm10Data;
  if (tableType === "DBM11") return currentDbm11Data;
  return currentDbrData;
}

function getBingoTableLabel(tableType, tierName) {
  if (tableType === "DBM9") return `☆9 DBM · ${tierName}`;
  if (tableType === "DBM10") return `☆10 DBM · ${tierName}`;
  if (tableType === "DBM11") return `☆11 DBM · ${tierName}`;
  return `DBR 难度表 · ${tierName}`;
}

function matchBingoChartLamp(ch, lampFilter) {
  if (!lampFilter) return true; // 不限
  const lamp = ch.lamp || "NO_PLAY";
  const rank = ch.rank ?? 0;
  if (lampFilter === "NO_PLAY") return lamp === "NO_PLAY";
  if (lampFilter === "NOT_GREEN") return rank < 3; // NO_PLAY, FAILED, A-CLEAR
  if (lampFilter === "NOT_CLEARED") return rank < 2; // NO_PLAY, FAILED
  return lamp === lampFilter;
}

function openBingoModal(tableType, tierName) {
  currentBingoTableType = tableType || "DBR";
  currentBingoTierName = tierName || "ЯЯ1";

  const modal = document.getElementById("bingo-modal");
  if (!modal) return;

  const badgeEl = document.getElementById("bingo-modal-tier-badge");
  if (badgeEl) {
    badgeEl.textContent = getBingoTableLabel(currentBingoTableType, currentBingoTierName);
  }

  // Reset filters to requested defaults: 等级 = 不限 (""), ClearType = 未游玩 ("NO_PLAY")
  const levelSel = document.getElementById("bingo-filter-level");
  if (levelSel) levelSel.value = "";
  const lampSel = document.getElementById("bingo-filter-lamp");
  if (lampSel) lampSel.value = "NO_PLAY";

  // Keep current size pill UI synced (default 25)
  selectBingoSize(currentBingoSize, false);
  updateBingoCandidateCount();

  modal.style.display = "flex";

  // Immediately generate initial random Bingo selection & JavaScript
  generateBingoCardAndScript();
}

function closeBingoModal(e) {
  if (e && e.target && e.target.id !== "bingo-modal" && !e.target.classList.contains("modal-close-btn")) {
    return;
  }
  const modal = document.getElementById("bingo-modal");
  if (modal) modal.style.display = "none";
}

function selectBingoSize(size, shouldRegenerate = true) {
  currentBingoSize = Number(size) || 25;
  const pills = document.querySelectorAll("#bingo-size-pills .bingo-size-pill");
  pills.forEach(p => {
    if (Number(p.getAttribute("data-size")) === currentBingoSize) {
      p.classList.add("active");
    } else {
      p.classList.remove("active");
    }
  });
  updateBingoCandidateCount();
  if (shouldRegenerate) {
    generateBingoCardAndScript();
  }
}

function onBingoFilterChange() {
  updateBingoCandidateCount();
}

function onBingoTargetClearTypeChange() {
  if (currentBingoPickedCharts.length > 0) {
    const clearTypeVal = document.getElementById("bingo-target-cleartype")?.value || "4";
    const metaLabel = getBingoTableLabel(currentBingoTableType, currentBingoTierName);
    const jsCode = buildEagateBingoScript(currentBingoPickedCharts, currentBingoSize, clearTypeVal, metaLabel, currentBingoBackupCharts);
    currentBingoRawJs = jsCode;
    const jsOutput = document.getElementById("bingo-js-output");
    if (jsOutput) jsOutput.value = jsCode;
  }
}

function getFilteredTierCandidates(tableData, tierObj, levelFilter, lampFilter) {
  if (!tierObj || !tierObj.charts) return [];
  return tierObj.charts.filter(ch => {
    // Must be playable on current arcade (eagate bingo card_set_music only lists AC playable charts)
    if (!matchChartAvail(ch, "AC_PLAYABLE")) return false;
    if (levelFilter && Number(ch.level) !== Number(levelFilter)) return false;
    if (!matchBingoChartLamp(ch, lampFilter)) return false;
    return true;
  });
}

function updateBingoCandidateCount() {
  const tableData = getBingoTableData(currentBingoTableType);
  const tiers = tableData?.tiers || [];
  const tierObj = tiers.find(t => t.tier === currentBingoTierName);
  const levelFilter = document.getElementById("bingo-filter-level")?.value || "";
  const lampFilter = document.getElementById("bingo-filter-lamp")?.value ?? "NO_PLAY";

  const exactMatches = getFilteredTierCandidates(tableData, tierObj, levelFilter, lampFilter);
  const badge = document.getElementById("bingo-pool-count-badge");
  if (badge) {
    badge.textContent = `当前档位符合条件: ${exactMatches.length} 首`;
    if (exactMatches.length >= currentBingoSize) {
      badge.style.color = "var(--lamp-easy)";
      badge.style.borderColor = "rgba(0, 230, 118, 0.45)";
      badge.style.background = "rgba(0, 230, 118, 0.12)";
    } else {
      badge.style.color = "#ffb300";
      badge.style.borderColor = "rgba(255, 179, 0, 0.45)";
      badge.style.background = "rgba(255, 179, 0, 0.12)";
    }
  }
}

function shuffleArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function generateBingoCardAndScript() {
  const tableData = getBingoTableData(currentBingoTableType);
  const tiers = tableData?.tiers || [];
  const tierIdx = tiers.findIndex(t => t.tier === currentBingoTierName);
  const tierObj = tierIdx >= 0 ? tiers[tierIdx] : null;

  const levelFilter = document.getElementById("bingo-filter-level")?.value || "";
  const lampFilter = document.getElementById("bingo-filter-lamp")?.value ?? "NO_PLAY";
  const autoSupplement = document.getElementById("bingo-auto-supplement")?.checked ?? true;
  const clearTypeVal = document.getElementById("bingo-target-cleartype")?.value || "4";

  updateBingoCandidateCount();

  const picked = [];
  const backups = [];
  const MAX_BACKUPS = 15;
  const usedSongKeys = new Set();

  function addCandidatesFromList(candidates, sourceTierLabel) {
    const shuffled = shuffleArray(candidates);
    for (const ch of shuffled) {
      if (picked.length >= currentBingoSize && backups.length >= MAX_BACKUPS) break;
      const uniqueKey = (ch.song_key || ch.song_title || "").toLowerCase();
      if (usedSongKeys.has(uniqueKey)) continue;
      usedSongKeys.add(uniqueKey);
      const item = {
        ...ch,
        _bingo_tier: sourceTierLabel || currentBingoTierName
      };
      if (picked.length < currentBingoSize) {
        picked.push(item);
      } else if (backups.length < MAX_BACKUPS) {
        backups.push(item);
      }
    }
  }

  // 1. Primary pool: exact tier + exact level + exact lamp filter
  if (tierObj) {
    const primaryPool = getFilteredTierCandidates(tableData, tierObj, levelFilter, lampFilter);
    addCandidatesFromList(primaryPool, tierObj.tier);
  }

  // 2. If not enough and autoSupplement is enabled:
  // STRICTLY preserve lampFilter (e.g. if user chose NO_PLAY, NEVER pull already-played FAILED/CLEAR charts like BLACK JACKAL!)
  // Also if user is in "未划分", NEVER pull already-classified tiers!
  if (picked.length < currentBingoSize && autoSupplement && tierObj) {
    // 2a. If NOT in "未划分", expand outward ±1, ±2... to adjacent classified tiers with SAME levelFilter & SAME lampFilter
    if (tierObj.tier !== "未划分") {
      for (let offset = 1; offset < tiers.length && picked.length < currentBingoSize; offset++) {
        const neighbors = [];
        if (tierIdx + offset < tiers.length && tiers[tierIdx + offset].tier !== "未划分") {
          neighbors.push(tiers[tierIdx + offset]);
        }
        if (tierIdx - offset >= 0 && tiers[tierIdx - offset].tier !== "未划分") {
          neighbors.push(tiers[tierIdx - offset]);
        }
        for (const nb of neighbors) {
          const nbPool = getFilteredTierCandidates(tableData, nb, levelFilter, lampFilter);
          addCandidatesFromList(nbPool, nb.tier);
        }
      }
    }

    // 2b. If levelFilter was set and still not enough, relax ONLY levelFilter (still strictly keep lampFilter!)
    if (picked.length < currentBingoSize && levelFilter) {
      const sameTierRelaxLevel = getFilteredTierCandidates(tableData, tierObj, "", lampFilter);
      addCandidatesFromList(sameTierRelaxLevel, tierObj.tier);
    }
  }

  currentBingoPickedCharts = picked;
  currentBingoBackupCharts = backups;
  renderBingoPreviewGrid(picked, currentBingoSize);

  const metaLabel = getBingoTableLabel(currentBingoTableType, currentBingoTierName);
  const jsCode = buildEagateBingoScript(picked, currentBingoSize, clearTypeVal, metaLabel, backups);
  currentBingoRawJs = jsCode;
  const jsOutput = document.getElementById("bingo-js-output");
  if (jsOutput) {
    jsOutput.value = jsCode;
  }

  const copyBtn = document.getElementById("btn-copy-bingo-js");
  if (copyBtn) {
    copyBtn.textContent = "💻 复制电脑版 JS";
  }
  const safariBtn = document.getElementById("btn-copy-bingo-safari");
  if (safariBtn) {
    safariBtn.textContent = "📱 复制 Safari 书签版";
  }
}

function renderBingoPreviewGrid(charts, targetSize) {
  const grid = document.getElementById("bingo-preview-grid");
  const titleEl = document.getElementById("bingo-preview-title");
  if (!grid) return;

  grid.className = `bingo-preview-grid size-${targetSize}`;
  if (titleEl) {
    titleEl.textContent = `📋 已随机抽取歌单预览 (${charts.length} / ${targetSize} 首 · 全 SP 谱面)`;
  }

  if (!charts || charts.length === 0) {
    grid.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 1.8rem; color: var(--text-muted);">
        ⚠️ 当前筛选条件下没有匹配的曲目，请放宽「范围（等级 / ClearType）」或勾选「不足时自动补齐曲目数」。
      </div>
    `;
    return;
  }

  grid.innerHTML = charts.map((ch, idx) => {
    const diffChar = (ch.difficulty || "ANOTHER").slice(0, 1);
    const diffBadgeClass = `card-diff-${diffChar}`;
    const lampClass = getLampPillClass(ch.lamp);
    const lampShort = formatLampShort(ch.lamp);
    const tierTag = ch._bingo_tier || currentBingoTierName;

    return `
      <div class="bingo-preview-cell">
        <div class="bingo-cell-top">
          <span class="bingo-cell-num">#${idx + 1}</span>
          <div style="display: flex; align-items: center; gap: 3px;">
            <span class="card-diff-badge ${diffBadgeClass}" style="font-size: 0.62rem; padding: 0.05rem 0.28rem;">SP ${diffChar}</span>
            <span class="card-lvl-badge" style="font-size: 0.66rem;">☆${ch.level}</span>
          </div>
        </div>
        <div class="bingo-cell-title" title="${escapeHtml(ch.song_title)}">${escapeHtml(ch.song_title)}</div>
        <div class="bingo-cell-bottom">
          <span class="card-lamp-badge ${lampClass}" style="font-size: 0.58rem; padding: 0.05rem 0.28rem;">${lampShort}</span>
          <span style="font-weight: 700; color: var(--accent-cyan);">${escapeHtml(tierTag)}</span>
        </div>
      </div>
    `;
  }).join("");
}

function buildEagateBingoScript(pickedCharts, targetSize, clearTypeVal, metaLabel, backupCharts = []) {
  if (!pickedCharts || pickedCharts.length === 0) {
    return "// 当前未选出任何歌曲，请先调整筛选范围并点击「随机生成 Bingo 与脚本」";
  }

  const mapSong = ch => ({
    title: ch.eagate_title || ch.song_title || ch.base_title || ch.raw_title || "",
    base: ch.base_title || ch.song_title || "",
    raw: ch.song_title || ch.raw_title || "",
    level: Number(ch.level) || 10,
    diff: (ch.difficulty || "ANOTHER").toUpperCase(),
    version: (ch.eagate_version !== null && ch.eagate_version !== undefined) ? (Number(ch.eagate_version) + 1) : (Number(ch.version) || 34),
    verName: ch.version_name || "",
    tier: ch._bingo_tier || currentBingoTierName
  });
  const songPayload = pickedCharts.map(mapSong);
  const backupPayload = (backupCharts || []).map(mapSong);

  const clearTypeNames = {
    "2": "ASSIST CLEAR",
    "3": "EASY CLEAR",
    "4": "CLEAR",
    "5": "HARD CLEAR",
    "6": "EX HARD CLEAR",
    "7": "FULLCOMBO CLEAR"
  };
  const clearTypeLabel = clearTypeNames[String(clearTypeVal)] || "CLEAR";

  return `(async function() {
  /* =========================================================================
   * IIDX E-AMUSEMENT BINGO 一键自动生成脚本
   * 来源档位: ${metaLabel} | 规格: ${targetSize}首 | 目标灯: ${clearTypeLabel}
   * 用法: 在 https://p.eagate.573.jp/game/2dx/34/rival/bingo/card_create.html
   *       打开浏览器控制台 (F12 -> Console) 粘贴本代码并回车即可自动创建完成！
   * ========================================================================= */
  const TARGET_SIZE = ${Number(targetSize)};
  const CLEAR_TYPE = "${String(clearTypeVal)}";
  const BINGO_SONGS = ${JSON.stringify(songPayload)};
  const BACKUP_SONGS = ${JSON.stringify(backupPayload)};

  if (!location.hostname.includes("573.jp")) {
    alert("请在 KONAMI 官网 Bingo 页面 (p.eagate.573.jp) 的控制台中粘贴运行本脚本！");
    return;
  }

  const oldHud = document.getElementById("iidx-bingo-auto-hud");
  if (oldHud) oldHud.remove();

  const hud = document.createElement("div");
  hud.id = "iidx-bingo-auto-hud";
  hud.style.cssText = "position:fixed;top:12px;right:12px;left:auto;width:min(370px,calc(100vw - 24px));max-width:calc(100vw - 24px);box-sizing:border-box;background:#111622;color:#e2e8f0;border:2px solid #00e5ff;border-radius:10px;padding:12px;z-index:999999;font-family:-apple-system,sans-serif;font-size:12px;box-shadow:0 10px 30px rgba(0,0,0,0.85);";
  hud.innerHTML = \`
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:bold;color:#00e5ff;font-size:14px;">
      <span>🎲 Bingo 自动填入中 (${escapeHtml(metaLabel)})</span>
      <span id="bingo-hud-pct">0 / \${BINGO_SONGS.length}</span>
    </div>
    <div style="height:8px;background:#1e293b;border-radius:4px;overflow:hidden;margin-bottom:8px;">
      <div id="bingo-hud-bar" style="width:0%;height:100%;background:linear-gradient(90deg,#00e5ff,#00e676);transition:width 0.2s;"></div>
    </div>
    <div id="bingo-hud-log" style="height:145px;overflow-y:auto;background:#070a10;padding:6px;border-radius:6px;font-family:monospace;font-size:11px;line-height:1.45;color:#94a3b8;"></div>
  \`;
  document.body.appendChild(hud);

  function log(msg, color = "#94a3b8") {
    const box = document.getElementById("bingo-hud-log");
    if (!box) return;
    const d = document.createElement("div");
    d.style.color = color;
    d.textContent = msg;
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
    console.log("[IIDX-Bingo]", msg);
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const basePath = location.pathname.includes("/rival/bingo/")
    ? location.pathname.substring(0, location.pathname.indexOf("/rival/bingo/") + "/rival/bingo/".length)
    : "/game/2dx/34/rival/bingo/";
  const cardCreateUrl = basePath + "card_create.html";
  const cardSetMusicUrl = basePath + "card_set_music.html";
  const cardSetClearTypeUrl = basePath + "card_set_cleartype.html";

  function norm(s) {
    return String(s || "")
      .normalize("NFKD")
      .replace(/[\\u0300-\\u036f]/g, "")
      .replace(/[øØöÖ0]/g, "o")
      .replace(/[иИ]/g, "n")
      .replace(/[æÆ]/g, "ae")
      .replace(/[œŒ]/g, "oe")
      .replace(/ß/g, "ss")
      .toLowerCase()
      .replace(/[\\u3000\\s]+/g, "")
      .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[^a-z0-9\\u3040-\\u9fff\\u30a0-\\u30ff]/g, "");
  }

  function normBasic(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[\\u3000\\s]+/g, " ")
      .trim();
  }

  function extractTrailLevel(s) {
    const m = String(s || "").trim().match(/\\s+(\\d{1,2})\\s*$/);
    return m ? Number(m[1]) : 0;
  }

  function stripChartTokens(s) {
    return String(s || "")
      .replace(/\\b(SP|DP|SINGLE|DOUBLE)\\s*(BEGINNER|NORMAL|HYPER|ANOTHER|LEGGENDARIA)\\b/gi, " ")
      .replace(/\\b(BEGINNER|NORMAL|HYPER|ANOTHER|LEGGENDARIA)\\b/gi, " ")
      .replace(/\\b(SP|DP)\\b/gi, " ")
      .replace(/☆\\s*\\d+/g, " ")
      .replace(/選択|決定|クリアタイプ/g, " ")
      .replace(/\\s+\\d{1,2}\\s*$/, " ")
      .replace(/\\s+/g, " ")
      .trim();
  }

  function fixBase64Token(val) {
    return String(val || "").trim().replace(/ /g, "+");
  }

  function getSlotLinks(doc, size) {
    const all = Array.from(doc.querySelectorAll('a[href*="card_set_music"]'));
    if (all.length === size) return all;
    const byMass = all.filter(a => (a.getAttribute("href") || "").includes("useMassNum=" + size));
    if (byMass.length === size) return byMass;
    for (const c of doc.querySelectorAll("#bingo-edit, .bingo-table, table, ul, .bingo_card, .card_box, div")) {
      const sub = Array.from(c.querySelectorAll('a[href*="card_set_music"]'));
      if (sub.length === size) return sub;
    }
    return all;
  }

  // IMPORTANT: Only extract the slot's search setInfo from search forms or card_set_music links!
  // NEVER extract setInfo from <a href*="card_set_cleartype"> because those are song-bound setInfo tokens (e.g. Abyss SP BEGINNER)!
  function extractSlotSetInfo(doc, rawHtml) {
    if (doc) {
      for (const f of doc.querySelectorAll("form")) {
        const act = f.getAttribute("action") || "";
        if (!act.includes("card_set_cleartype")) {
          const inp = f.querySelector('input[name="setInfo"]');
          if (inp && inp.value) return fixBase64Token(inp.value);
        }
      }
      const inp = doc.querySelector('input[name="setInfo"]');
      if (inp && inp.value) return fixBase64Token(inp.value);

      const musicLink = doc.querySelector('a[href*="card_set_music"][href*="setInfo="]');
      if (musicLink) {
        const u = new URL(musicLink.getAttribute("href"), location.origin + basePath);
        const s = u.searchParams.get("setInfo");
        if (s) return fixBase64Token(s);
      }
    }
    if (rawHtml) {
      const m1 = rawHtml.match(/name=["']setInfo["'][^>]*value=["']([^"']+)["']/i) ||
                 rawHtml.match(/value=["']([^"']+)["'][^>]*name=["']setInfo["']/i);
      if (m1 && m1[1]) return fixBase64Token(m1[1]);
      const m2 = rawHtml.match(/card_set_music\\.html\\?[^"']*?setInfo=([A-Za-z0-9+%/_=-]+)/i);
      if (m2 && m2[1]) {
        try { return fixBase64Token(decodeURIComponent(m2[1])); } catch (e) { return fixBase64Token(m2[1]); }
      }
    }
    return "";
  }

  function getNoteDetailVal(diff) {
    const d = String(diff || "ANOTHER").toUpperCase();
    if (d === "BEGINNER") return "0";
    if (d === "NORMAL") return "1";
    if (d === "HYPER") return "2";
    if (d === "ANOTHER") return "3";
    if (d === "LEGGENDARIA") return "4";
    return "3";
  }

  function getTitleAlphaIdx(title) {
    const s = String(title || "").trim().replace(/^[¡!¿?'"“”‘’([【（「『]+/, "").trim();
    if (!s) return 7;
    const ch = s[0].toUpperCase();
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 68) return 0;
    if (code >= 69 && code <= 72) return 1;
    if (code >= 73 && code <= 76) return 2;
    if (code >= 77 && code <= 80) return 3;
    if (code >= 81 && code <= 84) return 4;
    if (code >= 85 && code <= 90) return 5;
    if (code >= 48 && code <= 57) return 6;
    return 7;
  }

  function resolveVersionParam(entryDoc, song) {
    const vNum = Number(song.version);
    // In IIDX 34: version 34 (ZINRAI) -> 33, version 33 (Sparkle Shower) -> 32, ..., version 2 (2nd style) -> 1, version 1 -> 0
    const fallbackVal = (vNum >= 1 && vNum <= 34) ? String(vNum - 1) : "33";
    if (!entryDoc) return fallbackVal;
    const sel = entryDoc.querySelector('select[name="version"]');
    if (!sel) return fallbackVal;
    const opts = Array.from(sel.options);
    const vName = (song.verName || "").toLowerCase().trim();
    if (vName && vName !== "cs") {
      const byName = opts.find(o => o.textContent.toLowerCase().includes(vName));
      if (byName) return byName.value;
    }
    if (vNum >= 1) {
      const byNum = opts.find(o => new RegExp("(^|\\\\D)" + vNum + "(st|nd|rd|th|\\\\s|$)", "i").test(o.textContent));
      if (byNum) return byNum.value;
    }
    return fallbackVal;
  }

  function findBestCandidate(doc, song, usedSetInfos, allowFallback = false) {
    const links = Array.from(doc.querySelectorAll('a[href*="card_set_cleartype"]'));
    const forms = Array.from(doc.querySelectorAll('form[action*="card_set_cleartype"]'));
    const parsedList = [];

    links.forEach((a, idx) => {
      const href = a.getAttribute("href") || "";
      const u = new URL(href, location.origin + basePath);
      const setInfo = fixBase64Token(u.searchParams.get("setInfo") || "");
      const param = fixBase64Token(u.searchParams.get("param") || "");
      const row = a.closest("tr, li, dd, .music_box, .list_item") || a.parentElement;
      const rawText = (row ? row.innerText : a.innerText).replace(/\\s+/g, " ").trim();
      const linkText = a.innerText.replace(/\\s+/g, " ").trim();
      const rowLevel = extractTrailLevel(rawText);
      const candTitle = stripChartTokens(rawText) || stripChartTokens(linkText);

      let ancestorCtx = "";
      let cur = a;
      for (let d = 0; d < 5 && cur; d++) {
        ancestorCtx += " " + (cur.id || "") + " " + (cur.className || "");
        cur = cur.parentElement;
      }
      const imgs = row ? Array.from(row.querySelectorAll("img")).map(im => (im.alt || "") + " " + (im.src || "")).join(" ") : "";
      const ctx = (rawText + " " + linkText + " " + ancestorCtx + " " + imgs).toUpperCase();

      parsedList.push({ a, href: u.toString(), setInfo, param, rawText, linkText, rowLevel, candTitle, ctx, idx });
    });

    forms.forEach((f, fIdx) => {
      const setInfo = fixBase64Token(f.querySelector('input[name="setInfo"]')?.value || "");
      const param = fixBase64Token(f.querySelector('input[name="param"]')?.value || "");
      if (!setInfo) return;
      const row = f.closest("tr, li, dd, .music_box, .list_item") || f.parentElement;
      const rawText = (row ? row.innerText : f.innerText).replace(/\\s+/g, " ").trim();
      const linkText = f.innerText.replace(/\\s+/g, " ").trim();
      const rowLevel = extractTrailLevel(rawText);
      const candTitle = stripChartTokens(rawText) || stripChartTokens(linkText);
      const ctx = (rawText + " " + linkText + " " + (row?.className || "")).toUpperCase();
      parsedList.push({ a: f, href: cardSetClearTypeUrl, setInfo, param, rawText, linkText, rowLevel, candTitle, ctx, idx: 10000 + fIdx });
    });

    if (!parsedList.length) return null;

    const targetsBasic = [song.title, song.base, song.raw].filter(Boolean).map(normBasic);
    const targetsNorm = [song.title, song.base, song.raw].filter(Boolean).map(norm).filter(Boolean);
    const targetDiff = (song.diff || "HYPER").toUpperCase();
    const targetLevel = Number(song.level) || 10;

    let best = null;
    let bestScore = -99999;

    for (const item of parsedList) {
      const cBasic = normBasic(item.candTitle);
      const cNorm = norm(item.candTitle);
      const lBasic = normBasic(stripChartTokens(item.linkText));
      const lNorm = norm(stripChartTokens(item.linkText));

      let titleScore = 0;
      if (targetsBasic.some(t => t && (cBasic === t || lBasic === t))) {
        titleScore = 1000;
      } else if (targetsNorm.some(t => t && (cNorm === t || lNorm === t))) {
        titleScore = 950;
      } else if (targetsBasic.some(t => t.length >= 3 && cBasic.length >= 3 && (cBasic.startsWith(t + " ") || cBasic.startsWith(t + "(")))) {
        titleScore = 780;
      } else if (targetsNorm.some(t => t.length >= 5 && cNorm.length >= 5 && (Math.min(t.length, cNorm.length) / Math.max(t.length, cNorm.length) >= 0.7) && (cNorm.includes(t) || t.includes(cNorm)))) {
        titleScore = 450;
      }

      if (titleScore === 0) continue;

      let styleScore = 0;
      const hasDp = /\\bDP\\b|DOUBLE|STYLE_DP|TYPE_DP/.test(item.ctx) && !/\\bSP\\b/.test(item.linkText.toUpperCase());
      const hasSp = /\\bSP\\b|SINGLE|STYLE_SP|TYPE_SP/.test(item.ctx);
      if (hasDp) styleScore -= 800;
      if (hasSp) styleScore += 200;

      // Match level if extracted from row trailing number
      if (item.rowLevel > 0) {
        if (item.rowLevel === targetLevel) styleScore += 250;
        else styleScore -= 300;
      }

      if (item.ctx.includes(targetDiff)) {
        styleScore += 180;
      } else if (
        (targetDiff !== "HYPER" && item.ctx.includes("HYPER")) ||
        (targetDiff !== "ANOTHER" && item.ctx.includes("ANOTHER")) ||
        (targetDiff !== "NORMAL" && item.ctx.includes("NORMAL")) ||
        (targetDiff !== "LEGGENDARIA" && item.ctx.includes("LEGGENDARIA"))
      ) {
        styleScore -= 150;
      }

      const totalScore = titleScore + styleScore - item.idx * 0.001;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        best = { ...item, matchedExact: true };
      }
    }

    if (best) return best;
    if (!allowFallback) return null;

    // Fallback: ONLY pick an unused SP chart that matches the target level (never pick SP BEGINNER Lv1-3 A-list songs!)
    const spSameLevelPool = parsedList.filter(item => {
      if (usedSetInfos.has(item.setInfo.slice(-22))) return false;
      const hasDp = /\\bDP\\b|DOUBLE|STYLE_DP|TYPE_DP/.test(item.ctx) && !/\\bSP\\b/.test(item.linkText.toUpperCase());
      if (hasDp) return false;
      if (item.rowLevel > 0 && item.rowLevel !== targetLevel) return false;
      return true;
    });
    if (spSameLevelPool.length > 0) {
      const fallback = spSameLevelPool[Math.floor(Math.random() * spSameLevelPool.length)];
      return { ...fallback, matchedExact: false };
    }
    return null;
  }

  try {
    let currentDoc = document;
    let slotLinks = getSlotLinks(currentDoc, TARGET_SIZE);

    // Step 0: If on initial card_create.html size selection form, POST useMassNum & bingoTag to initialize the grid!
    if (slotLinks.length !== TARGET_SIZE) {
      log("正在通过 POST 初始化 " + TARGET_SIZE + " 格 Bingo 创卡宫格...", "#38bdf8");
      const initBody = new URLSearchParams({
        useMassNum: String(TARGET_SIZE),
        bingoTag: "0"
      });
      const initRes = await fetch(cardCreateUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: initBody.toString(),
        redirect: "follow"
      });
      if (!initRes.ok) throw new Error("初始化 Bingo 宫格失败: HTTP " + initRes.status);
      currentDoc = new DOMParser().parseFromString(await initRes.text(), "text/html");
      slotLinks = getSlotLinks(currentDoc, TARGET_SIZE);
    }

    if (slotLinks.length === 0) {
      throw new Error("未在页面检测到 Bingo 格子链接，请确认已登录并位于 card_create.html 页面！");
    }

    const usedSongSuffixes = new Set();
    let backupCursor = 0;
    let latestParam = fixBase64Token(new URL(location.href).searchParams.get("param") || currentDoc.querySelector('input[name="param"]')?.value || "");

    async function searchExactSongOnSlot(targetSong, slotIdx, slotSetInfoInit, paramVal) {
      const difficultIdx = Math.max(0, Math.min(11, (Number(targetSong.level) || 10) - 1));
      const resolvedVer = resolveVersionParam(null, targetSong);
      const guessedAlpha = getTitleAlphaIdx(targetSong.title);
      const noteDetailVal = getNoteDetailVal(targetSong.diff);
      let slotSetInfo = slotSetInfoInit;

      // Priority 1: search_version (each version + note_detail usually has only 10-30 songs -> NO pagination truncation!)
      // Priority 2: search_alphabet (guessed bucket, plus OTHERS=7 if needed)
      // Priority 3: search_difficult (level filter)
      const plans = [
        { btnName: "search_version", searchMode: "1", difficult: String(difficultIdx), version: resolvedVer, alphabet: String(guessedAlpha) },
        { btnName: "search_alphabet", searchMode: "0", difficult: String(difficultIdx), version: resolvedVer, alphabet: String(guessedAlpha) },
        { btnName: "search_difficult", searchMode: "2", difficult: String(difficultIdx), version: resolvedVer, alphabet: String(guessedAlpha) }
      ];
      if (guessedAlpha !== 7) {
        plans.push({ btnName: "search_alphabet", searchMode: "0", difficult: String(difficultIdx), version: resolvedVer, alphabet: "7" });
      }

      const triedUrls = new Set();
      let lastDoc = null;

      for (const plan of plans) {
        const qForm = new URLSearchParams();
        qForm.set("style", "0");
        qForm.set("note_detail", noteDetailVal);
        qForm.set("alphabet", plan.alphabet);
        qForm.set("version", plan.version);
        qForm.set("difficult", plan.difficult);
        qForm.set(plan.btnName, "楽曲表示");
        qForm.set("index", String(slotIdx));
        qForm.set("useMassNum", String(TARGET_SIZE));
        qForm.set("bingoTag", "0");
        qForm.set("param", paramVal);
        qForm.set("decide", "1");
        if (slotSetInfo) qForm.set("setInfo", slotSetInfo);

        const url = cardSetMusicUrl + "?" + qForm.toString();
        if (triedUrls.has(url)) continue;
        triedUrls.add(url);

        const listRes = await fetch(url, { method: "GET", credentials: "same-origin", redirect: "follow" });
        if (!listRes.ok) continue;
        const listHtml = await listRes.text();
        const listDoc = new DOMParser().parseFromString(listHtml, "text/html");
        lastDoc = listDoc;

        if (!slotSetInfo) {
          const found = extractSlotSetInfo(listDoc, listHtml);
          if (found) slotSetInfo = found;
        }

        // STRICT exact match ONLY (allowFallback = false) — never grab A/D/BLACK JACKAL from official list!
        const cand = findBestCandidate(listDoc, targetSong, usedSongSuffixes, false);
        if (cand && cand.matchedExact && !usedSongSuffixes.has(cand.setInfo.slice(-22))) {
          return { chosen: cand, lastDoc };
        }
      }
      return { chosen: null, lastDoc };
    }

    for (let i = 0; i < BINGO_SONGS.length; i++) {
      let song = BINGO_SONGS[i];
      slotLinks = getSlotLinks(currentDoc, TARGET_SIZE);

      const targetSlotA = slotLinks.find(a => {
        try {
          const u = new URL(a.getAttribute("href"), location.origin + basePath);
          return u.searchParams.get("index") === String(i);
        } catch (e) {
          return false;
        }
      }) || (slotLinks.length >= BINGO_SONGS.length ? slotLinks[i] : slotLinks[0]);

      if (!targetSlotA) throw new Error("第 " + (i + 1) + " 格未找到对应的「設定する」链接！");

      const slotEntryUrlObj = new URL(targetSlotA.getAttribute("href"), location.origin + basePath);
      const slotSetInfo = fixBase64Token(slotEntryUrlObj.searchParams.get("setInfo") || "");
      const currentParam = fixBase64Token(slotEntryUrlObj.searchParams.get("param") || currentDoc.querySelector('input[name="param"]')?.value || latestParam);

      log("[" + (i + 1) + "/" + BINGO_SONGS.length + "] 搜寻: " + song.title + " (SP " + song.diff + " ☆" + song.level + ")");

      let { chosen, lastDoc } = await searchExactSongOnSlot(song, i, slotSetInfo, currentParam);
      let usedBackup = false;

      // If primary song isn't found on official site (e.g. deleted/special chart), swap with next song from user's SAME-TIER BACKUP_SONGS!
      while (!chosen && backupCursor < BACKUP_SONGS.length) {
        const nextBackup = BACKUP_SONGS[backupCursor++];
        log("  ↪ 官网未搜到《" + song.title + "》，改用同档备用曲: " + nextBackup.title, "#fbbf24");
        song = nextBackup;
        usedBackup = true;
        const retry = await searchExactSongOnSlot(song, i, slotSetInfo, currentParam);
        chosen = retry.chosen;
        lastDoc = retry.lastDoc || lastDoc;
      }

      if (!chosen) {
        throw new Error("第 " + (i + 1) + " 格未能找到《" + song.title + "》及同档备用曲目，已停止（拒绝填入无关曲目）！");
      }

      usedSongSuffixes.add(chosen.setInfo.slice(-22));
      log("  ✅ 填入: " + song.title + " [SP " + song.diff + "]" + (usedBackup ? " (同档备用)" : ""), "#4ade80");

      const pctEl = document.getElementById("bingo-hud-pct");
      const barEl = document.getElementById("bingo-hud-bar");
      if (pctEl) pctEl.textContent = (i + 1) + " / " + BINGO_SONGS.length;
      if (barEl) barEl.style.width = Math.round(((i + 1) / BINGO_SONGS.length) * 100) + "%";

      const postParam = chosen.param || currentParam;

      // Step 3: On the final song, submit via a real DOM form so the browser lands natively on the completed card_create page!
      if (i === BINGO_SONGS.length - 1) {
        log("🎉 全部 " + BINGO_SONGS.length + " 首歌准备完毕，正在提交最后一格并跳转完成页...", "#00e5ff");
        await sleep(300);
        const finalForm = document.createElement("form");
        finalForm.method = "POST";
        finalForm.action = cardSetClearTypeUrl;
        finalForm.target = "_self";
        const fields = {
          clear_type: CLEAR_TYPE,
          param: postParam,
          setInfo: chosen.setInfo,
          decide: "1"
        };
        for (const [k, v] of Object.entries(fields)) {
          const inp = document.createElement("input");
          inp.type = "hidden";
          inp.name = k;
          inp.value = v;
          finalForm.appendChild(inp);
        }
        document.body.appendChild(finalForm);
        finalForm.submit();
        return;
      }

      // For intermediate songs (1 .. N-1), submit ClearType POST via background fetch
      const formBody = new URLSearchParams({
        clear_type: CLEAR_TYPE,
        param: postParam,
        setInfo: chosen.setInfo,
        decide: "1"
      });

      const postRes = await fetch(cardSetClearTypeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: formBody.toString(),
        redirect: "follow"
      });
      if (!postRes.ok) throw new Error("提交第 " + (i + 1) + " 格 ClearType 失败: HTTP " + postRes.status);

      const postHtml = await postRes.text();
      currentDoc = new DOMParser().parseFromString(postHtml, "text/html");

      const updatedHiddenParam = currentDoc.querySelector('input[name="param"]')?.value;
      if (updatedHiddenParam) latestParam = fixBase64Token(updatedHiddenParam);

      if (getSlotLinks(currentDoc, TARGET_SIZE).length === 0) {
        const backA = currentDoc.querySelector('a[href*="card_create"]');
        if (backA) {
          const nextUrl = new URL(backA.getAttribute("href"), location.origin + basePath).toString();
          const nextRes = await fetch(nextUrl);
          currentDoc = new DOMParser().parseFromString(await nextRes.text(), "text/html");
        }
      }

      await sleep(160);
    }
  } catch (err) {
    log("❌ 错误: " + err.message, "#ff5252");
    console.error(err);
  } finally {
    if (typeof completion === "function") {
      try { completion(); } catch (e) {}
    }
  }
})();`;
}

function buildCompactSafariBookmarklet(pickedCharts, targetSize, clearTypeVal, backupCharts = []) {
  if (!pickedCharts || pickedCharts.length === 0) return "";
  // Compact tuple per song: [title, level, noteDetailIdx, verIdx, base?, raw?]
  const diffMap = { BEGINNER: 0, NORMAL: 1, HYPER: 2, ANOTHER: 3, LEGGENDARIA: 4 };
  const toTuple = ch => {
    const t = ch.eagate_title || ch.song_title || ch.base_title || ch.raw_title || "";
    const b = ch.base_title || "";
    const r = ch.song_title || ch.raw_title || "";
    const l = Number(ch.level) || 10;
    const d = diffMap[(ch.difficulty || "ANOTHER").toUpperCase()] ?? 3;
    const v = (ch.eagate_version !== null && ch.eagate_version !== undefined)
      ? Math.max(0, Math.min(33, Number(ch.eagate_version)))
      : Math.max(0, Math.min(33, (Number(ch.version) || 34) - 1));
    const arr = [t, l, d, v];
    if ((b && b !== t) || (r && r !== t)) {
      arr.push(b !== t ? b : "");
      if (r && r !== t && r !== b) arr.push(r);
    }
    return arr;
  };
  const songs = pickedCharts.map(toTuple);
  const backups = (backupCharts || []).slice(0, 12).map(toTuple);

  const toAsciiJson = obj => JSON.stringify(obj).replace(/[\u0080-\uffff]/g, ch =>
    "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")
  );
  const asciiSongsJson = toAsciiJson(songs);
  const asciiBackupsJson = toAsciiJson(backups);

  // Pure-ASCII compact bookmarklet: search_version FIRST (no pagination), STRICT exact match ONLY, swap from same-tier BK on miss!
  const src =
`(async()=>{` +
`if(!location.hostname.includes("573.jp")){alert("Open e-amusement card_create.html first");return}` +
`const N=${Number(targetSize)},CT="${String(clearTypeVal)}",S=${asciiSongsJson},BK=${asciiBackupsJson},` +
`B=location.pathname.includes("/rival/bingo/")?location.pathname.slice(0,location.pathname.indexOf("/rival/bingo/")+13):"/game/2dx/34/rival/bingo/",` +
`U1=B+"card_create.html",U2=B+"card_set_music.html",U3=B+"card_set_cleartype.html",` +
`P=new DOMParser(),fx=v=>String(v||"").trim().replace(/ /g,"+"),` +
`nb=s=>String(s||"").toLowerCase().replace(/[\\uff01-\\uff5e]/g,c=>String.fromCharCode(c.charCodeAt(0)-65248)).replace(/[\\u3000\\s]+/g," ").trim(),` +
`nm=s=>nb(s).normalize("NFKD").replace(/[\\u0300-\\u036f]/g,"").replace(/[\\u00f8\\u00d80]/g,"o").replace(/[\\u0438\\u0418]/g,"n").replace(/[\\u00e6\\u00c6]/g,"ae").replace(/[\\u0153\\u0152]/g,"oe").replace(/[^a-z0-9\\u3040-\\u9fff\\u30a0-\\u30ff]/g,""),` +
`st=s=>String(s||"").replace(/\\b(SP|DP|SINGLE|DOUBLE|BEGINNER|NORMAL|HYPER|ANOTHER|LEGGENDARIA)\\b/gi," ").replace(/\\u2606\\s*\\d+|\\u9078\\u629e|\\u6c7a\\u5b9a/gi," ").replace(/\\s+\\d{1,2}\\s*$/,"").replace(/\\s+/g," ").trim(),` +
`al=t=>{const c=(t||"").trim().replace(/^[\\u00a1!\\u00bf?'"([\\u3010\\uff08\\u300c\\u300e]+/,"").toUpperCase().charCodeAt(0);return c>=65&&c<=68?0:c>=69&&c<=72?1:c>=73&&c<=76?2:c>=77&&c<=80?3:c>=81&&c<=84?4:c>=85&&c<=90?5:c>=48&&c<=57?6:7},` +
`gl=d=>{const a=[...d.querySelectorAll('a[href*="card_set_music"]')];return a.length===N?a:a.filter(x=>(x.getAttribute("href")||"").includes("useMassNum="+N))};` +
`let h=document.getElementById("iidx-bg-hud");if(h)h.remove();` +
`h=document.createElement("div");h.id="iidx-bg-hud";h.style.cssText="position:fixed;top:10px;right:10px;z-index:999999;background:#111622;color:#0ff;border:2px solid #0ff;border-radius:8px;padding:8px 12px;font:bold 13px sans-serif;max-width:90vw";` +
`h.textContent="Bingo 0/"+N;document.body.appendChild(h);` +
`try{let doc=document,ls=gl(doc);` +
`if(ls.length!==N){const r=await fetch(U1,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({useMassNum:N,bingoTag:0})});doc=P.parseFromString(await r.text(),"text/html");ls=gl(doc)}` +
`if(!ls.length)throw Error("No Bingo slots found on card_create.html");` +
`const used=new Set();let bki=0,sw=0,lp=fx(new URL(location.href).searchParams.get("param")||doc.querySelector('input[name="param"]')?.value||"");` +
`const findOne=async(sg,idx,cp)=>{` +
`const[title,lv,nd,ver,base,raw]=sg,ai=al(title),tb=[title,base,raw].filter(Boolean).map(nb),tn=[title,base,raw].filter(Boolean).map(nm).filter(Boolean);` +
`const plans=[["search_version",lv-1,ver,ai],["search_alphabet",lv-1,ver,ai],["search_difficult",lv-1,ver,ai]];if(ai!==7)plans.push(["search_alphabet",lv-1,ver,7]);` +
`for(const[bn,df,vv,aa]of plans){` +
`const q=new URLSearchParams({style:0,note_detail:nd,alphabet:aa,version:vv,difficult:Math.max(0,Math.min(11,df)),[bn]:"\\u697d\\u66f2\\u8868\\u793a",index:idx,useMassNum:N,bingoTag:0,param:cp,decide:1});` +
`const r=await fetch(U2+"?"+q,{credentials:"same-origin"});if(!r.ok)continue;` +
`const d=P.parseFromString(await r.text(),"text/html"),as=[...d.querySelectorAll('a[href*="card_set_cleartype"]')];` +
`let best=null,bs=0;` +
`for(const a of as){` +
`const u=new URL(a.getAttribute("href"),location.origin+B),si=fx(u.searchParams.get("setInfo")),pm=fx(u.searchParams.get("param"));` +
`if(used.has(si.slice(-22)))continue;` +
`const row=a.closest("tr,li,dd")||a.parentElement,tx=(row?row.innerText:a.innerText).replace(/\\s+/g," ").trim(),` +
`ct=st(tx),lt=st(a.innerText),cb=nb(ct),lb=nb(lt),cn=nm(ct),ln=nm(lt);` +
`let sc=0;` +
`if(tb.some(t=>t&&(cb===t||lb===t)))sc=1000;` +
`else if(tn.some(t=>t&&(cn===t||ln===t)))sc=950;` +
`else if(tb.some(t=>t.length>=3&&cb.length>=3&&(cb.startsWith(t+" ")||cb.startsWith(t+"("))))sc=750;` +
`else if(tn.some(t=>t.length>=5&&cn.length>=5&&(Math.min(t.length,cn.length)/Math.max(t.length,cn.length)>=0.7)&&(cn.includes(t)||t.includes(cn))))sc=450;` +
`if(sc>bs){bs=sc;best={si,pm};if(sc>=950)return best}` +
`}if(best)return best}return null};` +
`for(let i=0;i<S.length;i++){` +
`let sg=S[i];h.textContent="Bingo "+(i+1)+"/"+S.length+(sw?" (bk:"+sw+")":"")+" "+sg[0];ls=gl(doc);` +
`const sa=ls.find(a=>new URL(a.getAttribute("href"),location.origin+B).searchParams.get("index")===String(i))||ls[i]||ls[0];` +
`if(!sa)throw Error("Slot "+(i+1)+" link missing");` +
`const su=new URL(sa.getAttribute("href"),location.origin+B),cp=fx(su.searchParams.get("param")||doc.querySelector('input[name="param"]')?.value||lp);` +
`let pick=await findOne(sg,i,cp);` +
`while(!pick&&bki<BK.length){sg=BK[bki++];sw++;h.textContent="Bingo "+(i+1)+"/"+S.length+" (bk:"+sw+") "+sg[0];pick=await findOne(sg,i,cp)}` +
`if(!pick)throw Error("Not found: "+sg[0]);used.add(pick.si.slice(-22));` +
`const pp=pick.pm||cp;` +
`if(i===S.length-1){h.textContent="Done! Submitting...";const f=document.createElement("form");f.method="POST";f.action=U3;f.target="_self";` +
`for(const[k,v]of Object.entries({clear_type:CT,param:pp,setInfo:pick.si,decide:1})){const inp=document.createElement("input");inp.type="hidden";inp.name=k;inp.value=v;f.appendChild(inp)}` +
`document.body.appendChild(f);f.submit();return}` +
`const pr=await fetch(U3,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({clear_type:CT,param:pp,setInfo:pick.si,decide:1})});` +
`doc=P.parseFromString(await pr.text(),"text/html");lp=fx(doc.querySelector('input[name="param"]')?.value||lp);` +
`if(!gl(doc).length){const ba=doc.querySelector('a[href*="card_create"]');if(ba){const nr=await fetch(new URL(ba.getAttribute("href"),location.origin+B));doc=P.parseFromString(await nr.text(),"text/html")}}` +
`await new Promise(r=>setTimeout(r,120))}` +
`}catch(e){h.style.color="#f55";h.textContent="Err:"+e.message;alert(e.message)}` +
`finally{if(typeof completion==="function")try{completion()}catch(e){}}` +
`})();`;

  return "javascript:" + src;
}

function buildSafariBookmarkletFromJs(rawJs) {
  if (currentBingoPickedCharts && currentBingoPickedCharts.length > 0) {
    const clearTypeVal = document.getElementById("bingo-target-cleartype")?.value || "4";
    return buildCompactSafariBookmarklet(currentBingoPickedCharts, currentBingoSize, clearTypeVal, currentBingoBackupCharts);
  }
  if (!rawJs || rawJs.startsWith("//")) return "";
  const lines = rawJs.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//")) return "";
    return trimmed;
  }).filter(Boolean);
  let singleLine = lines.join(" ").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s{2,}/g, " ").trim();
  return "javascript:" + singleLine;
}

function execCommandCopyFromTextarea(textarea, text) {
  if (!textarea) return false;
  textarea.value = text;
  textarea.removeAttribute("readonly");
  textarea.readOnly = false;
  textarea.focus();
  textarea.select();
  try {
    textarea.setSelectionRange(0, text.length);
  } catch (e) {}
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (e) {
    ok = false;
  }
  return ok;
}

function copyTextToClipboardSafe(text, textarea, onSuccess, onFail) {
  // IMPORTANT for iOS Safari:
  // Call navigator.clipboard.writeText SYNCHRONOUSLY inside the click handler (before any await)
  // and if not in secure context (e.g. LAN HTTP), call execCommand SYNCHRONOUSLY on the visible textarea!
  if (navigator.clipboard && window.isSecureContext && typeof navigator.clipboard.writeText === "function") {
    if (textarea) textarea.value = text;
    navigator.clipboard.writeText(text).then(() => {
      if (onSuccess) onSuccess();
    }).catch(() => {
      // Fallback: select the visible textarea so user can tap iOS native Copy immediately
      const ok = execCommandCopyFromTextarea(textarea, text);
      if (ok && onSuccess) onSuccess();
      else if (onFail) onFail();
    });
    return;
  }

  // Non-HTTPS (LAN IP) synchronous copy from visible editable textarea
  const ok = execCommandCopyFromTextarea(textarea, text);
  if (ok) {
    if (onSuccess) onSuccess();
  } else {
    if (onFail) onFail();
  }
}

let currentBingoRawJs = "";

function copyBingoJavascript() {
  const textarea = document.getElementById("bingo-js-output");
  const btn = document.getElementById("btn-copy-bingo-js");
  const rawJs = currentBingoRawJs || (textarea ? textarea.value : "");
  if (!rawJs || rawJs.startsWith("//")) {
    alert("请先点击「🎲 随机生成 Bingo 与脚本」！");
    return;
  }

  copyTextToClipboardSafe(
    rawJs,
    textarea,
    () => {
      if (btn) {
        btn.textContent = "✅ 已复制电脑版！";
        btn.style.background = "linear-gradient(135deg, #00e676, #00b0ff)";
        setTimeout(() => {
          btn.textContent = "💻 复制电脑版 JS";
          btn.style.background = "";
        }, 2200);
      }
    },
    () => {
      alert("已将代码填入下方文本框并全选，请直接点弹出菜单里的「拷贝」！");
    }
  );
}

function copyBingoSafariBookmarklet() {
  const textarea = document.getElementById("bingo-js-output");
  const btn = document.getElementById("btn-copy-bingo-safari");
  const rawJs = currentBingoRawJs || (textarea ? textarea.value : "");
  if (!rawJs || rawJs.startsWith("//")) {
    alert("请先点击「🎲 随机生成 Bingo 与脚本」！");
    return;
  }

  const bookmarklet = buildSafariBookmarkletFromJs(rawJs);
  if (!bookmarklet) {
    alert("请先点击「🎲 随机生成 Bingo 与脚本」！");
    return;
  }

  copyTextToClipboardSafe(
    bookmarklet,
    textarea,
    () => {
      if (btn) {
        btn.textContent = "✅ 已复制 Safari 书签版！";
        btn.style.background = "linear-gradient(135deg, #00e676, #00b0ff)";
        setTimeout(() => {
          btn.textContent = "📱 复制 Safari 书签版";
          btn.style.background = "linear-gradient(135deg, #f59e0b, #ec4899)";
        }, 2400);
      }
    },
    () => {
      alert("已将 Safari 书签代码填入下方文本框并全选，请直接点弹出菜单里的「拷贝」！");
    }
  );
}

