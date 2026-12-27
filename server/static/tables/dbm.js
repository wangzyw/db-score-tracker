// One controller per DBM tab. No state is shared across levels.
function createDbmTable(level, {
  getCurrentUserId, ensureVersionSelectPopulated, renderLampStackedBar,
  computeDynamicStats, sortTierCharts, matchChartAvail, matchChartSearchText, matchChartLamp,
  renderDbmChartCard, escapeHtml, openBingoModal
}) {
  const prefix = `dbm${level}`;
  const type = `DBM${level}`;
  const tabId = `tab-${prefix}`;
  const pane = document.getElementById(tabId);
  const element = suffix => document.getElementById(`${prefix}-${suffix}`);
  const badge = level === 9 ? "adv" : "kaiden";
  const collapsed = Object.create(null);
  collapsed["未划分"] = true;
  let data = null;
  let generation = 0;
  let lamp = "";
  let search = "";
  let avail = "AC_PLAYABLE";
  let version = "";
  let sort = "level_title";
  let limit = 80;

  function invalidate() {
    generation++;
    data = null;
  }

  async function load() {
    ensureVersionSelectPopulated(`${prefix}-version-select`);
    const container = element("tiers-container");
    if (!data) {
      container.innerHTML = `
        <div style="text-align: center; padding: 3rem; color: var(--text-secondary);">
          <div class="spinner"></div>
          <div style="margin-top: 1rem;">正在加载 ☆${level} DBM 难易度表数据...</div>
        </div>
      `;
    }

    const request = ++generation;
    const uid = getCurrentUserId();
    try {
      const res = await fetch("/api/dbm-table?table_name=" + encodeURIComponent(`☆${level} DBM 难易度表`) + "&user_id=" + uid);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = await res.json();
      if (request !== generation || uid !== getCurrentUserId()) return;
      data = result;
      render();
    } catch (err) {
      if (request !== generation || uid !== getCurrentUserId()) return;
      console.error(`Failed to load ${type} table:`, err);
      container.innerHTML = `
        <div style="text-align: center; padding: 2rem; color: #ff5252;">
          加载 ☆${level} DBM 难易度表失败，请检查网络或后端状态。
        </div>
      `;
    }
  }

  function renderOverview(summary) {
    if (!summary) return;
    element("stat-total").innerText = summary.total_charts.toLocaleString();

    renderLampStackedBar(`${prefix}-lamp-bar`, summary.lamp_breakdown || {});
  }

  function renderNav(tiers, tierStats = {}) {
    const navContainer = element("tier-nav");
    if (!navContainer || !tiers) return;

    navContainer.innerHTML = tiers.map(t => {
      const chClass = t.tier === "未划分" ? "unassigned" : badge;
      const st = tierStats[t.tier] || t;
      const isAllClear = st.total > 0 && st.green_cleared === st.total;
      const extraClass = isAllClear ? " all-cleared" : "";

      return `
        <button class="tier-nav-pill ${chClass}${extraClass}" data-action="jump" data-tier="${escapeHtml(t.tier)}" title="☆${level} DBM ${escapeHtml(t.tier)}: 已绿灯通关 ${st.green_cleared}/${st.total}">
          <span>${escapeHtml(t.tier)}</span>
          <span style="font-size: 0.7rem; opacity: 0.85;">${st.green_cleared}/${st.total}</span>
        </button>
      `;
    }).join("");
  }

  function filter() {
    lamp = element("lamp-select").value;
    avail = element("avail-select")?.value || "AC_PLAYABLE";
    version = element("version-select")?.value || "";
    sort = element("sort-select")?.value || "level_title";
    render();
  }

  function searchInput() {
    const input = element("search-input");
    search = input.value.trim().toLowerCase();
    element("clear-search").style.display = search ? "block" : "none";
    render();
  }

  function clearSearch() {
    element("search-input").value = "";
    search = "";
    element("clear-search").style.display = "none";
    render();
  }

  function jumpToTier(tierName) {
    collapsed[tierName] = false;
    render();

    setTimeout(() => {
      const el = document.getElementById(`${prefix}-tier-sec-${tierName}`);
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

  function toggleTier(tierName) {
    collapsed[tierName] = !collapsed[tierName];
    const sec = document.getElementById(`${prefix}-tier-sec-${tierName}`);
    if (sec) {
      if (collapsed[tierName]) {
        sec.classList.add("collapsed");
      } else {
        sec.classList.remove("collapsed");
      }
    }
  }

  function toggleAll(expand) {
    (data?.tiers || []).forEach(t => {
      collapsed[t.tier] = !expand;
    });
    render();
  }

  function loadMore() {
    limit += 100;
    render();
  }

  function render() {
    const container = element("tiers-container");
    if (!data || !data.tiers) return;

    const tiers = data.tiers;
    const dyn = computeDynamicStats(tiers, avail, version, "", false);
    renderOverview(dyn.summary);
    renderNav(tiers, dyn.tierStats);

    let visibleTiersHtml = [];

    for (const t of tiers) {
      const filteredCharts = sortTierCharts(t.charts.filter(ch => {
        if (!matchChartAvail(ch, avail)) return false;
        if (version && String(ch.version) !== String(version)) return false;
        if (!matchChartSearchText(ch, search)) return false;
        return matchChartLamp(ch, lamp);
      }), sort);

      const st = dyn.tierStats[t.tier] || t;

      if (filteredCharts.length === 0) {
        continue;
      }

      const chBadgeClass = t.tier === "未划分" ? "unassigned" : badge;
      const isCollapsed = collapsed[t.tier] ?? (t.tier === "未划分");
      const collapsedClass = isCollapsed ? " collapsed" : "";

      let displayCharts = filteredCharts;
      let hasMoreUnassigned = false;
      if (t.tier === "未划分" && filteredCharts.length > limit) {
        displayCharts = filteredCharts.slice(0, limit);
        hasMoreUnassigned = true;
      }

      const chartsHtml = displayCharts.map(ch => renderDbmChartCard(ch, t, prefix)).join("");

      visibleTiersHtml.push(`
        <div class="dbr-tier-section${collapsedClass}" id="${prefix}-tier-sec-${escapeHtml(t.tier)}">
          <div class="dbr-tier-header" data-action="toggle" data-tier="${escapeHtml(t.tier)}">
            <div class="tier-badge ${chBadgeClass}">☆${level} DBM ${escapeHtml(t.tier)}</div>
            <div class="tier-meta">
              <span class="tier-chapter-tag">${escapeHtml(t.table_name)}</span>
              <span class="tier-counts">
                通关: <b>${st.green_cleared}</b> / ${st.total} (${st.green_clear_rate}%)
                ${filteredCharts.length !== st.total ? `<span style="color: var(--accent-gold); font-size: 0.75rem; margin-left: 0.4rem;">(匹配 ${filteredCharts.length})</span>` : ""}
              </span>
            </div>

            <div class="tier-progress-bar">
              <div class="tier-progress-fill" style="width: ${st.green_clear_rate}%; background: linear-gradient(90deg, #ff9100, #ffd700);"></div>
            </div>

            <button type="button" class="tier-bingo-btn dbm" data-action="bingo" data-tier="${escapeHtml(t.tier)}" title="从 ☆${level} DBM ${escapeHtml(t.tier)} 随机抽歌创建 Bingo">
              🎲 Bingo
            </button>

            <div class="tier-collapse-arrow">▼</div>
          </div>

          <div class="dbr-charts-grid">
            ${chartsHtml}
            ${hasMoreUnassigned ? `
              <div style="grid-column: 1 / -1; text-align: center; padding: 1rem;">
                <button class="btn-secondary" data-action="more">
                  ⬇️ 加载更多「未划分」☆${level} 曲目 (当前已显示 ${displayCharts.length} / ${filteredCharts.length} 首)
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
          🔍 没有找到符合当前筛选条件的 ☆${level} DBM 曲目。
        </div>
      `;
    } else {
      container.innerHTML = visibleTiersHtml.join("");
    }
  }

  const actions = {
    load, clear: clearSearch, expand: () => toggleAll(true), collapse: () => toggleAll(false),
    jump: jumpToTier, toggle: toggleTier, more: loadMore, bingo: tier => openBingoModal(type, tier)
  };
  pane.addEventListener("click", event => {
    const button = event.target.closest("[data-action], button[data-dbm]");
    if (!button) return;
    const { action, dbm, tier } = button.dataset;
    actions[action || dbm]?.(tier);
  });
  pane.querySelector('[data-dbm="search"]').addEventListener("input", searchInput);
  pane.querySelectorAll('[data-dbm="filter"]').forEach(select => select.addEventListener("change", filter));

  return { level, type, tabId, load, invalidate, get data() { return data; } };
}
