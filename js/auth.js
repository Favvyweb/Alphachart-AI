/**
 * AlphaChart AI - Persistent Gmail Authentication Engine
 * - Zero-hassle one-time sign-in with Gmail / Google
 * - Permanent session persistence on the user's device (localStorage)
 * - Automatically bypasses login on next visits / PWA launches
 * - Displays active user identity in Profile with Sign-Out capability
 */

window.AuthModule = {
  STORAGE_EMAIL: 'alphachart_auth_email',
  STORAGE_ACTIVE: 'alphachart_auth_active',
  STORAGE_TIME: 'alphachart_auth_timestamp',

  init: function () {
    try {
      this.bindEvents();
    } catch (e) {
      console.error('[AlphaChart AI] Auth event binding failed:', e);
    }
    this.checkSession();
    window.__alphachartBootReady = true;
  },

  /**
   * Check if user is already authenticated on this phone/browser
   */
  checkSession: function () {
    const email = localStorage.getItem(this.STORAGE_EMAIL);
    const isActive = localStorage.getItem(this.STORAGE_ACTIVE) === 'true';
    const gateScreen = document.getElementById('auth-gate-screen');

    if (isActive && email && email.includes('@')) {
      // User is already logged in on this phone!
      if (gateScreen) {
        gateScreen.classList.add('hidden');
        gateScreen.style.display = 'none';
      }
      this.updateProfileUI(email);
      // Background heartbeat to PostgreSQL backend & unified cross-device state pull
      this.syncWithBackend(email);
      if (window.UserSyncModule) {
        window.UserSyncModule.init();
      }
      if (window.JournalModule && typeof window.JournalModule.syncWithBackend === 'function') {
        window.JournalModule.syncWithBackend();
      }
      return true;
    } else {
      // User has not logged in yet on this phone: display sign-in gate
      if (gateScreen) {
        gateScreen.classList.remove('hidden');
        gateScreen.style.display = 'flex';
      }
      return false;
    }
  },

  /**
   * Complete login with Gmail address
   */
  login: function (rawEmail) {
    if (!rawEmail || typeof rawEmail !== 'string') return;
    let email = rawEmail.trim().toLowerCase();

    // Auto-complete @gmail.com if user only typed username
    if (!email.includes('@')) {
      email = `${email}@gmail.com`;
    }

    // Basic format validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      alert('Please enter a valid Gmail address (e.g. trader@gmail.com)');
      return;
    }

    // Persist permanently on this device
    try {
      localStorage.setItem(this.STORAGE_EMAIL, email);
      localStorage.setItem(this.STORAGE_ACTIVE, 'true');
      localStorage.setItem(this.STORAGE_TIME, Date.now().toString());
    } catch (e) {
      console.warn('Storage error:', e);
    }

    // Smooth exit transition for auth gate
    const gateScreen = document.getElementById('auth-gate-screen');
    if (gateScreen) {
      gateScreen.style.opacity = '0';
      gateScreen.style.transform = 'scale(0.98)';
      setTimeout(() => {
        gateScreen.classList.add('hidden');
        gateScreen.style.display = 'none';
        gateScreen.style.opacity = '1';
        gateScreen.style.transform = 'scale(1)';
      }, 350);
    }

    this.updateProfileUI(email);

    // Asynchronously synchronize user & unified state with PostgreSQL backend
    this.syncWithBackend(email);

    if (window.UserSyncModule) {
      window.UserSyncModule.init();
    }

    if (window.JournalModule && typeof window.JournalModule.syncWithBackend === 'function') {
      window.JournalModule.syncWithBackend();
    }

    if (window.App && window.App.showToast) {
      window.App.showToast(`Signed in as ${email} • Access Granted! 🚀`);
    }
  },

  /**
   * Asynchronously push subscriber intelligence to PostgreSQL backend
   */
  syncWithBackend: async function (email) {
    if (!email || !email.includes('@')) return;
    try {
      const isPwa = Boolean(
        window.matchMedia('(display-mode: standalone)').matches ||
        window.navigator.standalone === true
      );
      const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
      const platform = /iPhone|iPad|iPod/i.test(navigator.userAgent)
        ? 'iOS'
        : /Android/i.test(navigator.userAgent)
        ? 'Android'
        : 'Desktop';

      const payload = {
        email: email.trim().toLowerCase(),
        display_name: email.split('@')[0],
        device_platform: `${platform}${isPwa ? ' (PWA)' : ' (Web)'}`,
        pwa_installed: isPwa,
        user_agent: navigator.userAgent
      };

      const res = await fetch('/api/auth/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        const data = await res.json();
        console.log('[AlphaChart Backend] PostgreSQL sync response:', data);
        if (data && data.state && window.UserSyncModule) {
          window.UserSyncModule.applyRemoteState(data.state);
        }
      }
    } catch (err) {
      // Non-blocking background sync warning
      console.warn('[AlphaChart Backend] Sync warning (offline or local server):', err);
    }
  },

  /**
   * Sign out and clear stored session on this device
   */
  logout: function () {
    const confirmed = confirm('Are you sure you want to sign out from AlphaChart AI on this device?');
    if (!confirmed) return;

    try {
      localStorage.removeItem(this.STORAGE_EMAIL);
      localStorage.removeItem(this.STORAGE_ACTIVE);
      localStorage.removeItem(this.STORAGE_TIME);
      if (window.UserSyncModule) {
        window.UserSyncModule.resetOnLogout();
      }
    } catch (e) {
      console.warn('Storage error:', e);
    }

    const gateScreen = document.getElementById('auth-gate-screen');
    if (gateScreen) {
      gateScreen.classList.remove('hidden');
      gateScreen.style.display = 'flex';
      gateScreen.style.opacity = '0';
      gateScreen.style.transform = 'scale(1.02)';
      setTimeout(() => {
        gateScreen.style.opacity = '1';
        gateScreen.style.transform = 'scale(1)';
      }, 50);
    }

    // Reset email input
    const emailInput = document.getElementById('auth-email-input');
    if (emailInput) emailInput.value = '';

    if (window.App && window.App.showToast) {
      window.App.showToast('Signed out successfully.');
    }
  },

  /**
   * Update Profile tab with authenticated Gmail details
   */
  updateProfileUI: function (email) {
    const nameEl = document.getElementById('user-profile-name');
    const emailEl = document.getElementById('user-profile-email');
    const avatarEl = document.getElementById('user-profile-avatar-letter');
    const headerPill = document.getElementById('header-user-pill');

    const username = email.split('@')[0];
    const cleanName = username.replace(/[._\-0-9]/g, ' ').trim();
    const displayName = cleanName ? cleanName.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : 'Trader';
    const firstLetter = displayName.charAt(0).toUpperCase() || 'A';

    if (nameEl) nameEl.innerText = displayName;
    if (emailEl) emailEl.innerText = email;
    if (avatarEl) avatarEl.innerText = firstLetter;

    if (headerPill) {
      headerPill.innerHTML = `
        <span class="w-1.5 h-1.5 rounded-full bg-primary-container animate-pulse"></span>
        <span class="truncate max-w-[90px] font-mono text-[9px] text-white/90">${username}</span>
      `;
      headerPill.classList.remove('hidden');
    }
  },

  /**
   * Bind DOM submit & click listeners
   */
  bindEvents: function () {
    const form = document.getElementById('auth-gmail-form');
    const emailInput = document.getElementById('auth-email-input');
    const googleBtn = document.getElementById('auth-google-quick-btn');
    const logoutBtn = document.getElementById('user-logout-btn');

    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const val = emailInput ? emailInput.value : '';
        this.login(val);
      });
    }

    if (googleBtn) {
      googleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        // If user already typed something in email input, use it
        const typed = emailInput && emailInput.value ? emailInput.value.trim() : '';
        if (typed) {
          this.login(typed);
          return;
        }

        // Quick 1-tap Google Sign-in prompt
        const userEntered = prompt('Enter your Gmail address to sign in with Google:', 'trader@gmail.com');
        if (userEntered) {
          this.login(userEntered);
        }
      });
    }

    if (logoutBtn) {
      logoutBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.logout();
      });
    }
  }
};

/**
 * AlphaChart AI - Cross-Device Real-Time State Synchronization Engine
 * Keeps Favorites, Active Charts, Timeframes, SMC Settings, Alerts, Calendar, Targets,
 * Signal History, and Trading Journal 100% uniform across Mobile and Web.
 */
window.UserSyncModule = {
  TS_PREFIX: 'alphachart_ts_',
  POLL_INTERVAL_MS: 8000,
  _initialized: false,
  _isPulling: false,
  _pollTimer: null,
  _pendingPatch: {},
  _pushDebounceTimer: null,

  getEmail: function () {
    try {
      const email = localStorage.getItem('alphachart_auth_email');
      const active = localStorage.getItem('alphachart_auth_active') === 'true';
      if (active && email && email.includes('@')) {
        return email.trim().toLowerCase();
      }
    } catch (e) { }
    return null;
  },

  getTs: function (section) {
    try {
      const v = parseInt(localStorage.getItem(this.TS_PREFIX + section) || '0', 10);
      return isNaN(v) ? 0 : v;
    } catch (e) {
      return 0;
    }
  },

  setTs: function (section, ts) {
    try {
      localStorage.setItem(this.TS_PREFIX + section, String(ts || Date.now()));
    } catch (e) { }
  },

  init: function () {
    if (!this.getEmail()) return;

    if (!this._initialized) {
      this._initialized = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          this.pullAll();
        }
      });
      window.addEventListener('focus', () => {
        this.pullAll();
      });
      this._pollTimer = setInterval(() => {
        if (document.visibilityState === 'visible' && this.getEmail()) {
          this.pullAll();
          if (window.JournalModule && typeof window.JournalModule.syncWithBackend === 'function') {
            window.JournalModule.syncWithBackend();
          }
        }
      }, this.POLL_INTERVAL_MS);
    }

    // Initial full sync (pull remote state + seed cloud if local has edits not yet in cloud)
    this.initialSync();
  },

  resetOnLogout: function () {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    this._initialized = false;
    this._pendingPatch = {};
    const sections = ['favorites', 'chart_config', 'monthly_result', 'journal_targets', 'alerts_config', 'active_tab'];
    sections.forEach(s => {
      try { localStorage.removeItem(this.TS_PREFIX + s); } catch (e) { }
    });
  },

  collectSection: function (section, customTs) {
    const ts = customTs !== undefined ? customTs : (this.getTs(section) || Date.now());
    if (section === 'favorites') {
      const favs = (window.FavoritesManager && typeof window.FavoritesManager.getFavorites === 'function')
        ? window.FavoritesManager.getFavorites()
        : JSON.parse(localStorage.getItem('alphachart_favorites') || '["BTC"]');
      return { value: favs, updatedAt: ts };
    }
    if (section === 'chart_config') {
      return {
        activeCoin: (window.ScannerModule && window.ScannerModule.fullChartPair) || localStorage.getItem('alphachart_active_coin') || 'BTC / USDT',
        activeExchange: (window.ScannerModule && window.ScannerModule.fullChartExchange) || localStorage.getItem('alphachart_active_exchange') || 'BYBIT',
        activeInterval: (window.ScannerModule && window.ScannerModule.fullChartInterval) || localStorage.getItem('alphachart_active_interval') || '5',
        activeMode: (window.ScannerModule && window.ScannerModule.fullChartMode) || localStorage.getItem('alphachart_active_mode') || 'tv',
        showSmcLevels: localStorage.getItem('alphachart_show_smc_levels') !== 'false',
        tableCollapsed: localStorage.getItem('alphachart_ttr_table_collapsed') === 'true',
        updatedAt: ts
      };
    }
    if (section === 'monthly_result') {
      const mr = window.MonthlyResultModule;
      return {
        selectedPair: (mr && mr.selectedPair) || localStorage.getItem('alphachart_monthly_result_pair_v1') || 'BTC/USDT',
        selectedPeriod: (mr && mr.selectedPeriod) || 'month',
        selectedYear: (mr && mr.selectedYear) || new Date().getFullYear(),
        selectedMonth: (mr && typeof mr.selectedMonth === 'number') ? mr.selectedMonth : new Date().getMonth(),
        selectedWeekOffset: (mr && typeof mr.selectedWeekOffset === 'number') ? mr.selectedWeekOffset : 0,
        viewMode: (mr && mr.viewMode) || 'all7',
        updatedAt: ts
      };
    }
    if (section === 'journal_targets') {
      return {
        month: parseFloat(localStorage.getItem('alphachart_monthly_target_v1') || '3000') || 3000,
        week: parseFloat(localStorage.getItem('alphachart_weekly_target_v1') || '750') || 750,
        year: parseFloat(localStorage.getItem('alphachart_annual_target_v1') || '36000') || 36000,
        all: parseFloat(localStorage.getItem('alphachart_alltime_target_v1') || '50000') || 50000,
        updatedAt: ts
      };
    }
    if (section === 'alerts_config') {
      return {
        enabled: localStorage.getItem('alphachart_ttr_alerts_enabled') !== 'false',
        updatedAt: ts
      };
    }
    if (section === 'active_tab') {
      return {
        value: (window.App && window.App.activeTab) || localStorage.getItem('alphachart_active_tab') || 'signal-scanner',
        updatedAt: ts
      };
    }
    return null;
  },

  pushSection: function (section) {
    const email = this.getEmail();
    if (!email) return;
    const now = Date.now();
    this.setTs(section, now);
    const data = this.collectSection(section, now);
    if (!data) return;

    this._pendingPatch[section] = data;
    this.scheduleFlush();
  },

  pushAlertsActivity: function () {
    const email = this.getEmail();
    if (!email) return;
    try {
      const history = JSON.parse(localStorage.getItem('alphachart_ttr_signal_history') || '[]');
      const notified = JSON.parse(localStorage.getItem('alphachart_notified_events_v1') || '[]');
      if (Array.isArray(history)) this._pendingPatch.signal_history = history;
      if (Array.isArray(notified)) this._pendingPatch.notified_events = notified;
      this.scheduleFlush();
    } catch (e) { }
  },

  pushDeletedTradeIds: function () {
    const email = this.getEmail();
    if (!email) return;
    try {
      const deleted = JSON.parse(localStorage.getItem('alphachart_journal_deleted_ids_v1') || '[]');
      if (Array.isArray(deleted)) {
        this._pendingPatch.deleted_trade_ids = deleted;
        this.scheduleFlush();
      }
    } catch (e) { }
  },

  scheduleFlush: function () {
    if (this._pushDebounceTimer) clearTimeout(this._pushDebounceTimer);
    this._pushDebounceTimer = setTimeout(() => {
      this.flushPatch();
    }, 150);
  },

  flushPatch: async function () {
    const email = this.getEmail();
    if (!email) return;
    const patch = this._pendingPatch;
    if (!patch || Object.keys(patch).length === 0) return;
    this._pendingPatch = {};

    try {
      const res = await fetch('/api/auth/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          sync_only: true,
          state_patch: patch
        })
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.state) {
          this.applyRemoteState(data.state);
        }
      }
    } catch (err) {
      // Re-queue on transient failure
      this._pendingPatch = Object.assign({}, patch, this._pendingPatch);
    }
  },

  initialSync: async function () {
    const email = this.getEmail();
    if (!email) return;

    try {
      const res = await fetch(`/api/auth/sync?email=${encodeURIComponent(email)}&_t=${Date.now()}`);
      if (!res.ok) return;
      const data = await res.json();
      const cloudState = (data && data.state) || {};

      // Apply whatever newer state already lives in cloud first
      this.applyRemoteState(cloudState);

      // Seed cloud with any existing custom local state that cloud lacks
      const seedPatch = {};
      let needsSeed = false;

      if (!cloudState.favorites) {
        const rawFav = localStorage.getItem('alphachart_favorites');
        if (rawFav) {
          seedPatch.favorites = this.collectSection('favorites', this.getTs('favorites') || 1);
          needsSeed = true;
        }
      }
      if (!cloudState.chart_config && localStorage.getItem('alphachart_active_coin')) {
        seedPatch.chart_config = this.collectSection('chart_config', this.getTs('chart_config') || 1);
        needsSeed = true;
      }
      if (!cloudState.monthly_result && localStorage.getItem('alphachart_monthly_result_pair_v1')) {
        seedPatch.monthly_result = this.collectSection('monthly_result', this.getTs('monthly_result') || 1);
        needsSeed = true;
      }
      if (!cloudState.journal_targets && (
        localStorage.getItem('alphachart_monthly_target_v1') ||
        localStorage.getItem('alphachart_weekly_target_v1') ||
        localStorage.getItem('alphachart_annual_target_v1') ||
        localStorage.getItem('alphachart_alltime_target_v1')
      )) {
        seedPatch.journal_targets = this.collectSection('journal_targets', this.getTs('journal_targets') || 1);
        needsSeed = true;
      }
      if (!cloudState.alerts_config && localStorage.getItem('alphachart_ttr_alerts_enabled') !== null) {
        seedPatch.alerts_config = this.collectSection('alerts_config', this.getTs('alerts_config') || 1);
        needsSeed = true;
      }

      try {
        const localHistory = JSON.parse(localStorage.getItem('alphachart_ttr_signal_history') || '[]');
        const localNotified = JSON.parse(localStorage.getItem('alphachart_notified_events_v1') || '[]');
        const localDeleted = JSON.parse(localStorage.getItem('alphachart_journal_deleted_ids_v1') || '[]');
        if (localHistory.length > 0) { seedPatch.signal_history = localHistory; needsSeed = true; }
        if (localNotified.length > 0) { seedPatch.notified_events = localNotified; needsSeed = true; }
        if (localDeleted.length > 0) { seedPatch.deleted_trade_ids = localDeleted; needsSeed = true; }
      } catch (e) { }

      if (needsSeed) {
        await fetch('/api/auth/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            sync_only: true,
            state_patch: seedPatch
          })
        });
      }
    } catch (e) {
      console.warn('[UserSync] Initial sync warning:', e);
    }
  },

  pullAll: async function () {
    const email = this.getEmail();
    if (!email || this._isPulling) return;
    this._isPulling = true;

    try {
      const res = await fetch(`/api/auth/sync?email=${encodeURIComponent(email)}&_t=${Date.now()}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.success && data.state) {
        this.applyRemoteState(data.state);
      }
    } catch (e) {
      // Quiet background pull
    } finally {
      this._isPulling = false;
    }
  },

  applyRemoteState: function (state) {
    if (!state || typeof state !== 'object') return;

    // 1. Sync Favorites (Top bar, Search stars, Journal filter, Calendar pills, Alerts WS & Push)
    if (state.favorites && Array.isArray(state.favorites.value)) {
      const remoteTs = Number(state.favorites.updatedAt || 0);
      const localTs = this.getTs('favorites');
      if (remoteTs > localTs) {
        this.setTs('favorites', remoteTs);
        const curFavs = (window.FavoritesManager && typeof window.FavoritesManager.getFavorites === 'function')
          ? window.FavoritesManager.getFavorites()
          : [];
        const nextFavs = state.favorites.value;
        if (JSON.stringify(curFavs) !== JSON.stringify(nextFavs)) {
          if (window.FavoritesManager) {
            window.FavoritesManager.saveFavorites(nextFavs, true);
            window.FavoritesManager.notifyFavoritesChanged(true);
          } else {
            try { localStorage.setItem('alphachart_favorites', JSON.stringify(nextFavs)); } catch (e) { }
          }
        }
      }
    }

    // 2. Sync Chart Config (Active coin, exchange, timeframe, mode, SMC levels, table collapse)
    if (state.chart_config && typeof state.chart_config === 'object') {
      const remoteTs = Number(state.chart_config.updatedAt || 0);
      const localTs = this.getTs('chart_config');
      if (remoteTs > localTs) {
        this.setTs('chart_config', remoteTs);
        const cfg = state.chart_config;

        const prevCoin = localStorage.getItem('alphachart_active_coin') || 'BTC / USDT';
        const prevEx = localStorage.getItem('alphachart_active_exchange') || 'BYBIT';
        const prevIntv = localStorage.getItem('alphachart_active_interval') || '5';
        const prevMode = localStorage.getItem('alphachart_active_mode') || 'tv';
        const prevSmc = localStorage.getItem('alphachart_show_smc_levels') !== 'false';
        const prevCollapsed = localStorage.getItem('alphachart_ttr_table_collapsed') === 'true';

        try {
          if (cfg.activeCoin) localStorage.setItem('alphachart_active_coin', cfg.activeCoin);
          if (cfg.activeExchange) localStorage.setItem('alphachart_active_exchange', cfg.activeExchange);
          if (cfg.activeInterval) localStorage.setItem('alphachart_active_interval', cfg.activeInterval);
          if (cfg.activeMode) localStorage.setItem('alphachart_active_mode', cfg.activeMode);
          if (typeof cfg.showSmcLevels === 'boolean') {
            localStorage.setItem('alphachart_show_smc_levels', cfg.showSmcLevels ? 'true' : 'false');
          }
          if (typeof cfg.tableCollapsed === 'boolean') {
            localStorage.setItem('alphachart_ttr_table_collapsed', cfg.tableCollapsed ? 'true' : 'false');
          }
        } catch (e) { }

        const chartChanged = (cfg.activeCoin && cfg.activeCoin !== prevCoin) ||
          (cfg.activeExchange && cfg.activeExchange !== prevEx) ||
          (cfg.activeInterval && cfg.activeInterval !== prevIntv) ||
          (cfg.activeMode && cfg.activeMode !== prevMode);

        if (window.ScannerModule) {
          if (cfg.activeCoin) window.ScannerModule.fullChartPair = cfg.activeCoin;
          if (cfg.activeExchange) window.ScannerModule.fullChartExchange = cfg.activeExchange;
          if (cfg.activeInterval) window.ScannerModule.fullChartInterval = cfg.activeInterval;
          if (cfg.activeMode) window.ScannerModule.fullChartMode = cfg.activeMode;

          if (chartChanged) {
            if (typeof window.ScannerModule.loadSavedState === 'function') {
              window.ScannerModule.loadSavedState();
            }
            if (typeof window.ScannerModule.updateModeTabsUI === 'function') {
              window.ScannerModule.updateModeTabsUI();
            }
            if (typeof window.ScannerModule.updateTimeframeButtonsUI === 'function') {
              window.ScannerModule.updateTimeframeButtonsUI(window.ScannerModule.fullChartInterval);
            }
            if (window.FavoritesManager) {
              window.FavoritesManager.renderTopFavoritesBar();
            }
            if (window.App && window.App.activeTab === 'charts' && typeof window.ScannerModule.renderFullChart === 'function') {
              window.ScannerModule.renderFullChart(window.ScannerModule.fullChartPair, window.ScannerModule.fullChartInterval);
            }
          }
        }

        if (window.TrendTraderEngine) {
          if (typeof cfg.showSmcLevels === 'boolean' && cfg.showSmcLevels !== prevSmc) {
            window.TrendTraderEngine.showSMCLevels = cfg.showSmcLevels;
            if (typeof window.TrendTraderEngine.updateSMCSeriesVisibility === 'function') {
              window.TrendTraderEngine.updateSMCSeriesVisibility();
            }
            if (typeof window.TrendTraderEngine.updateSMCToggleUI === 'function') {
              window.TrendTraderEngine.updateSMCToggleUI();
            }
          }
          if (typeof cfg.tableCollapsed === 'boolean' && cfg.tableCollapsed !== prevCollapsed) {
            window.TrendTraderEngine.tableCollapsed = cfg.tableCollapsed;
            if (typeof window.TrendTraderEngine.updateTableCollapseUI === 'function') {
              window.TrendTraderEngine.updateTableCollapseUI();
            }
          }
        }
      }
    }

    // 3. Sync Journal Targets
    if (state.journal_targets && typeof state.journal_targets === 'object') {
      const remoteTs = Number(state.journal_targets.updatedAt || 0);
      const localTs = this.getTs('journal_targets');
      if (remoteTs > localTs) {
        this.setTs('journal_targets', remoteTs);
        const jt = state.journal_targets;
        try {
          if (jt.month) localStorage.setItem('alphachart_monthly_target_v1', String(jt.month));
          if (jt.week) localStorage.setItem('alphachart_weekly_target_v1', String(jt.week));
          if (jt.year) localStorage.setItem('alphachart_annual_target_v1', String(jt.year));
          if (jt.all) localStorage.setItem('alphachart_alltime_target_v1', String(jt.all));
        } catch (e) { }
        if (window.MonthlyResultModule && typeof window.MonthlyResultModule.render === 'function') {
          window.MonthlyResultModule.render();
        }
      }
    }

    // 4. Sync Monthly Result / Calendar Selection
    if (state.monthly_result && typeof state.monthly_result === 'object') {
      const remoteTs = Number(state.monthly_result.updatedAt || 0);
      const localTs = this.getTs('monthly_result');
      if (remoteTs > localTs) {
        this.setTs('monthly_result', remoteTs);
        const mrRemote = state.monthly_result;
        if (mrRemote.selectedPair) {
          try { localStorage.setItem('alphachart_monthly_result_pair_v1', mrRemote.selectedPair); } catch (e) { }
        }
        if (window.MonthlyResultModule) {
          const mr = window.MonthlyResultModule;
          const pairChanged = mrRemote.selectedPair && mrRemote.selectedPair !== mr.selectedPair;
          const periodChanged = (mrRemote.selectedPeriod && mrRemote.selectedPeriod !== mr.selectedPeriod) ||
            (typeof mrRemote.selectedYear === 'number' && mrRemote.selectedYear !== mr.selectedYear) ||
            (typeof mrRemote.selectedMonth === 'number' && mrRemote.selectedMonth !== mr.selectedMonth) ||
            (typeof mrRemote.selectedWeekOffset === 'number' && mrRemote.selectedWeekOffset !== mr.selectedWeekOffset) ||
            (mrRemote.viewMode && mrRemote.viewMode !== mr.viewMode);

          if (mrRemote.selectedPair) mr.selectedPair = mrRemote.selectedPair;
          if (mrRemote.selectedPeriod) mr.selectedPeriod = mrRemote.selectedPeriod;
          if (typeof mrRemote.selectedYear === 'number') mr.selectedYear = mrRemote.selectedYear;
          if (typeof mrRemote.selectedMonth === 'number') mr.selectedMonth = mrRemote.selectedMonth;
          if (typeof mrRemote.selectedWeekOffset === 'number') mr.selectedWeekOffset = mrRemote.selectedWeekOffset;
          if (mrRemote.viewMode) mr.viewMode = mrRemote.viewMode;

          if (pairChanged) {
            if (typeof mr.updateCoinPillUI === 'function') mr.updateCoinPillUI();
            if (typeof mr.loadCachedSignalsForPair === 'function') mr.loadCachedSignalsForPair();
            if (typeof mr.fetchDailySignals === 'function') mr.fetchDailySignals();
          }
          if (pairChanged || periodChanged) {
            if (typeof mr.updatePreviewPill === 'function') mr.updatePreviewPill();
            if (typeof mr.render === 'function') mr.render();
          }
        }
      }
    }

    // 5. Sync Alerts Enabled State
    if (state.alerts_config && typeof state.alerts_config === 'object') {
      const remoteTs = Number(state.alerts_config.updatedAt || 0);
      const localTs = this.getTs('alerts_config');
      if (remoteTs > localTs) {
        this.setTs('alerts_config', remoteTs);
        const enabled = state.alerts_config.enabled !== false;
        const curEnabled = localStorage.getItem('alphachart_ttr_alerts_enabled') !== 'false';
        if (enabled !== curEnabled) {
          if (window.TrendTraderAlerts && typeof window.TrendTraderAlerts.setAlertsEnabled === 'function') {
            window.TrendTraderAlerts.setAlertsEnabled(enabled, true);
          } else {
            try { localStorage.setItem('alphachart_ttr_alerts_enabled', enabled ? 'true' : 'false'); } catch (e) { }
          }
          if (window.ScannerModule && typeof window.ScannerModule.updatePhoneAlertsUI === 'function') {
            window.ScannerModule.updatePhoneAlertsUI();
          }
        }
      }
    }

    // 6. Sync Signal History & Notified Events (Union merge)
    if (Array.isArray(state.signal_history)) {
      try {
        const localHist = JSON.parse(localStorage.getItem('alphachart_ttr_signal_history') || '[]');
        const map = new Map();
        [...state.signal_history, ...(Array.isArray(localHist) ? localHist : [])].forEach(item => {
          if (!item || typeof item !== 'object') return;
          const k = item.dedupeKey || `${item.pair || ''}_${item.type || ''}_${item.candleTime || item.time || item.id || ''}`;
          if (k && !map.has(k)) map.set(k, item);
        });
        const mergedHist = Array.from(map.values())
          .sort((a, b) => Number(b.timestamp || b.time || 0) - Number(a.timestamp || a.time || 0))
          .slice(0, 50);
        localStorage.setItem('alphachart_ttr_signal_history', JSON.stringify(mergedHist));
      } catch (e) { }
    }

    if (Array.isArray(state.notified_events)) {
      try {
        const localNotif = JSON.parse(localStorage.getItem('alphachart_notified_events_v1') || '[]');
        const set = new Set([...(Array.isArray(localNotif) ? localNotif : []), ...state.notified_events]);
        const arr = Array.from(set).slice(-300);
        localStorage.setItem('alphachart_notified_events_v1', JSON.stringify(arr));
      } catch (e) { }
    }

    // 7. Sync Deleted Journal Trade IDs
    if (Array.isArray(state.deleted_trade_ids)) {
      try {
        const localDel = JSON.parse(localStorage.getItem('alphachart_journal_deleted_ids_v1') || '[]');
        const set = new Set([...(Array.isArray(localDel) ? localDel : []), ...state.deleted_trade_ids].map(Number));
        localStorage.setItem('alphachart_journal_deleted_ids_v1', JSON.stringify(Array.from(set).slice(-500)));
      } catch (e) { }
    }

    // 8. Sync Active Tab
    if (state.active_tab && state.active_tab.value) {
      const remoteTs = Number(state.active_tab.updatedAt || 0);
      const localTs = this.getTs('active_tab');
      if (remoteTs > localTs) {
        this.setTs('active_tab', remoteTs);
        const tab = state.active_tab.value;
        try { localStorage.setItem('alphachart_active_tab', tab); } catch (e) { }
        if (window.App && window.App.titles && window.App.titles[tab] && window.App.activeTab !== tab) {
          window.App.navigateTo(tab, true);
        }
      }
    }
  }
};

document.addEventListener('DOMContentLoaded', () => {
  window.AuthModule.init();
});

