(function () {
  // ===========================================================================
  // Backend address, in priority order:
  //   1. window.MARMATA_API_BASE_URL  — set in assets/app-config.js (gitignored).
  //      This is how a released build points at https://matamemorial.com.
  //   2. MOBILE_API_BASE_URL          — LAN fallback for on-Wi-Fi development.
  //   3. localhost                    — desktop dev, backend on this machine.
  //
  // A released build ships app-config.js, so both desktop and Android reach the
  // office server over the internet via Cloudflare Tunnel — no LAN IP, no need
  // to be on the same Wi-Fi, and TLS end to end.
  // ===========================================================================
  const MOBILE_API_BASE_URL = 'http://192.168.0.101:8000'; // dev-only LAN fallback (from ipconfig)

  const IS_NATIVE = !!(window.Capacitor
    && (typeof window.Capacitor.isNativePlatform === 'function'
      ? window.Capacitor.isNativePlatform()
      : window.Capacitor.platform && window.Capacitor.platform !== 'web'));

  const API_BASE_URL = (
    window.MARMATA_API_BASE_URL
    || (IS_NATIVE && MOBILE_API_BASE_URL)
    || 'http://127.0.0.1:8000'
  ).replace(/\/$/, '');

  // Shipped with released builds via app-config.js; empty during local dev.
  const APP_KEY = window.MARMATA_APP_KEY || '';

  function qs(selector, scope = document) {
    return scope.querySelector(selector);
  }

  function qsa(selector, scope = document) {
    return Array.from(scope.querySelectorAll(selector));
  }

  function getMemberId() {
    return new URL(window.location.href).searchParams.get('memberId');
  }

  // ---------------------------------------------------------------------------
  // Global loader — a top progress bar plus a "Loading…" chip that appear while
  // any request is in flight. Driven by a reference count so overlapping fetches
  // (and any transaction) keep it visible until the last one finishes. Every
  // page benefits automatically because all data access goes through fetchJson.
  // ---------------------------------------------------------------------------
  let loadingCount = 0;
  let loaderSlowTimer = null;

  function ensureLoaderEls() {
    const host = document.body || document.documentElement;
    if (!host || document.querySelector('.app-loader-bar')) {
      return;
    }
    const bar = document.createElement('div');
    bar.className = 'app-loader-bar';
    bar.innerHTML = '<div class="app-loader-bar-fill"></div>';

    const chip = document.createElement('div');
    chip.className = 'app-loader-chip';
    chip.setAttribute('role', 'status');
    chip.setAttribute('aria-live', 'polite');
    chip.innerHTML = '<span class="app-loader-spinner" aria-hidden="true"></span><span>Loading…</span>';

    host.appendChild(bar);
    host.appendChild(chip);
  }

  function beginLoading() {
    ensureLoaderEls();
    loadingCount += 1;
    document.documentElement.classList.add('is-loading');
    // Only reveal the spinner chip if the work runs long enough to notice,
    // so quick requests don't cause a flicker.
    if (!loaderSlowTimer) {
      loaderSlowTimer = window.setTimeout(() => {
        if (loadingCount > 0) {
          document.documentElement.classList.add('is-loading-slow');
        }
      }, 220);
    }
  }

  function endLoading() {
    loadingCount = Math.max(0, loadingCount - 1);
    if (loadingCount === 0) {
      document.documentElement.classList.remove('is-loading', 'is-loading-slow');
      if (loaderSlowTimer) {
        window.clearTimeout(loaderSlowTimer);
        loaderSlowTimer = null;
      }
    }
  }

  async function fetchJson(path, init = {}) {
    const headers = Object.assign({ Accept: 'application/json' }, init.headers || {});

    if (init.body && !headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }

    // Identifies this request as coming from the MARMATA app. The public
    // deployment (MARMATA_APP_ONLY=1) refuses /api traffic without it.
    if (APP_KEY && !headers['X-Marmata-App-Key']) {
      headers['X-Marmata-App-Key'] = APP_KEY;
    }

    // Attach the current bearer token so gated (write) endpoints authorize.
    if (!headers.Authorization && !headers.authorization) {
      const token = getSessionToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }

    beginLoading();
    try {
      let response;
      try {
        response = await fetch(`${API_BASE_URL}${path}`, Object.assign({}, init, { headers }));
      } catch (netError) {
        // fetch() only rejects when the request never reached a server
        // (wrong host, backend down, blocked by the network). Tag it so the UI
        // can say "can't reach the server" instead of "wrong password".
        const err = new Error(`Cannot reach the server at ${API_BASE_URL}`);
        err.isNetworkError = true;
        err.baseUrl = API_BASE_URL;
        throw err;
      }

      if (!response.ok) {
        // Surface what the server actually said. Throwing only the status code
        // meant every failed save read "Request failed: 400" and the user had
        // no idea which field to fix.
        let detail = '';
        try {
          const body = await response.json();
          if (typeof body === 'string') {
            detail = body;
          } else if (typeof body?.detail === 'string') {
            detail = body.detail;
          } else if (Array.isArray(body?.detail)) {
            // FastAPI validation errors: [{ loc: [...], msg: '...' }, ...]
            detail = body.detail
              .map((item) => {
                const field = Array.isArray(item?.loc) ? item.loc[item.loc.length - 1] : '';
                return field ? `${field}: ${item.msg}` : item?.msg;
              })
              .filter(Boolean)
              .join('; ');
          }
        } catch (parseError) {
          // Body was empty or not JSON — fall back to the status code below.
        }

        // The status stays inside the message on purpose: pages branch on
        // `error.message.includes('403')` in ~40 places. Leading with the
        // detail makes the text useful without breaking any of them.
        const err = new Error(
          detail ? `${detail} (HTTP ${response.status})` : `Request failed: ${response.status}`
        );
        err.status = response.status;
        err.detail = detail;
        throw err;
      }

      return await response.json();
    } finally {
      endLoading();
    }
  }

  function formatMoney(value) {
    const number = Number(value || 0);

    if (Number.isNaN(number)) {
      return '0.00';
    }

    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(number);
  }

  function formatDate(value) {
    if (!value) {
      return 'N/A';
    }

    const valueText = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(valueText)) {
      return valueText;
    }

    const date = new Date(valueText);
    if (Number.isNaN(date.getTime())) {
      return valueText;
    }

    return date.toISOString().slice(0, 10);
  }

  function joinName(parts) {
    return parts
      .filter((part) => part && String(part).trim())
      .map((part) => String(part).trim())
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function initialsFromName(name) {
    return String(name || '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() || '')
      .join('') || 'MM';
  }

  function setText(selector, value, scope = document) {
    const element = qs(selector, scope);
    if (element) {
      element.textContent = value;
    }
  }

  function setHTML(selector, value, scope = document) {
    const element = qs(selector, scope);
    if (element) {
      element.innerHTML = value;
    }
  }

  function setPanelState(panelKey, state, message) {
    const element = qs(`[data-panel-state="${panelKey}"]`);
    if (!element) {
      return;
    }

    element.dataset.state = state;
    element.textContent = message;

    // Reset any pending auto-hide and make the pill visible again.
    if (element._fadeTimer) { clearTimeout(element._fadeTimer); element._fadeTimer = null; }
    if (element._hideTimer) { clearTimeout(element._hideTimer); element._hideTimer = null; }
    element.hidden = false;
    element.classList.remove('is-autohide');

    // A "ready" pill is a transient confirmation: flash it so the user sees the
    // data loaded, then fade it out so the header stays clean.
    if (state === 'ready') {
      element._fadeTimer = setTimeout(() => {
        element.classList.add('is-autohide');
        element._hideTimer = setTimeout(() => { element.hidden = true; }, 320);
      }, 2500);
    }
  }

  function setSummaryValue(key, value) {
    const element = qs(`[data-summary-value="${key}"]`);
    if (element) {
      element.textContent = value;
    }
  }

  function setFieldValue(fieldKey, value) {
    const element = qs(`[data-field="${fieldKey}"]`);
    if (element) {
      element.textContent = value === undefined || value === null || value === '' ? 'N/A' : value;
    }
  }

  function setFieldValues(container, values) {
    const fieldNodes = qsa('[data-field]', container);
    fieldNodes.forEach((node, index) => {
      const value = values[index];
      node.textContent = value === undefined || value === null || value === '' ? 'N/A' : value;
    });
  }

  function highlightActiveView() {
    const view = document.body.dataset.view;
    qsa('[data-view-link]').forEach((link) => {
      if (link.dataset.viewLink === view) {
        link.classList.add('active');
      } else {
        link.classList.remove('active');
      }
    });
  }

  function wireMenuToggle() {
    const toggle = qs('[data-menu-toggle]');
    const shell = qs('.app-shell');

    if (!toggle || !shell) {
      return;
    }

    const COLLAPSE_KEY = 'marmata.sidebarCollapsed';
    const mobileMq = window.matchMedia('(max-width: 900px)');

    // Restore the desktop collapsed preference so it persists across pages.
    try {
      if (localStorage.getItem(COLLAPSE_KEY) === '1') {
        shell.classList.add('sidebar-collapsed');
      }
    } catch (error) {
      /* localStorage unavailable — non-fatal */
    }

    const closeSidebar = () => shell.classList.remove('sidebar-open');

    // On phones the button opens/closes the slide-in drawer; on desktop it
    // collapses the sidebar to an icon rail (and the choice is remembered).
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      if (mobileMq.matches) {
        shell.classList.toggle('sidebar-open');
        return;
      }
      const collapsed = shell.classList.toggle('sidebar-collapsed');
      try {
        localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0');
      } catch (error) {
        /* ignore */
      }
    });

    // Close the mobile drawer when tapping the dimmed backdrop (outside it).
    shell.addEventListener('click', (event) => {
      if (!shell.classList.contains('sidebar-open')) {
        return;
      }
      const sidebar = qs('.sidebar', shell);
      if (sidebar && !sidebar.contains(event.target) && !event.target.closest('[data-menu-toggle]')) {
        closeSidebar();
      }
    });

    // Close the drawer after choosing a destination, and on Escape.
    qsa('.sidebar a').forEach((link) => link.addEventListener('click', closeSidebar));
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeSidebar();
      }
    });
  }

  // Smooth cross-page transitions: the destination page fades in via CSS on
  // load; here we fade the current page out just before navigating so links
  // feel like a gentle crossfade instead of a hard cut. Purely an enhancement —
  // navigation always proceeds even if anything unexpected happens.
  function wirePageTransitions() {
    const root = document.documentElement;

    const isPlainClick = (event) =>
      !event.defaultPrevented &&
      event.button === 0 &&
      !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

    document.addEventListener('click', (event) => {
      if (!isPlainClick(event)) {
        return;
      }
      const link = event.target.closest('a[href]');
      if (!link || link.hasAttribute('download')) {
        return;
      }
      if (link.target && link.target !== '_self') {
        return;
      }
      const href = link.getAttribute('href') || '';
      // Only animate same-app page navigations (local *.html links).
      if (!/\.html(\?|#|$)/.test(href) || /^(https?:|mailto:|tel:)/i.test(href)) {
        return;
      }
      event.preventDefault();
      root.classList.add('page-leaving');
      // Navigate after the fade; the timeout always fires so we never get stuck.
      window.setTimeout(() => {
        window.location.href = href;
      }, 170);
    });

    // If the page is restored from the back/forward cache, clear the leaving
    // state so it doesn't stay faded out.
    window.addEventListener('pageshow', () => root.classList.remove('page-leaving'));
  }

  // Anchor a fixed activity/notification panel directly under its bell button so
  // it drops straight down from the icon (right edges aligned) and never overlaps
  // the bell — the same relationship the profile menu has with its avatar. On
  // narrow screens the CSS full-width layout is left in charge.
  function positionActivityPanel(bell, panel) {
    if (window.innerWidth <= 600) {
      panel.style.top = '';
      panel.style.right = '';
      panel.style.left = '';
      return;
    }
    const rect = bell.getBoundingClientRect();
    panel.style.top = `${Math.round(rect.bottom + 8)}px`;
    panel.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
    panel.style.left = 'auto';
  }

  // ---------------------------------------------------------------------------
  // Activity feed — a bell in the top bar with a badge for new system activity
  // and a dropdown panel listing what everyone has been doing. Injected on every
  // internal page so there's nothing to add to each HTML file.
  // ---------------------------------------------------------------------------
  function timeAgo(iso) {
    if (!iso) return '';
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';
    const secs = Math.round((Date.now() - then) / 1000);
    if (secs < 45) return 'just now';
    if (secs < 90) return 'a minute ago';
    const mins = Math.round(secs / 60);
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs} hr${hrs === 1 ? '' : 's'} ago`;
    const days = Math.round(hrs / 24);
    if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
    return new Date(iso).toISOString().slice(0, 10);
  }

  function activityIcon(row) {
    const m = (row.method || '').toUpperCase();
    if (m === 'LOGIN') return { glyph: '🔑', kind: 'login' };
    if (m === 'POST') return { glyph: '＋', kind: 'create' };
    if (m === 'DELETE') return { glyph: '🗑', kind: 'delete' };
    if (m === 'PUT' || m === 'PATCH') return { glyph: '✎', kind: 'update' };
    return { glyph: '•', kind: 'info' };
  }

  // ---------------------------------------------------------------------------
  // Device notifications — a small cross-platform module that raises native OS
  // notifications (the phone/desktop notification panel) for new activity.
  //   • Mobile: Capacitor Local Notifications plugin when present.
  //   • Desktop (Electron) / browser: the Web Notifications API.
  // Degrades silently when neither is available. Exposed as Marmata.deviceNotify.
  // ---------------------------------------------------------------------------
  const deviceNotify = (function () {
    function capPlugin() {
      const cap = window.Capacitor;
      return (cap && cap.Plugins && cap.Plugins.LocalNotifications) || null;
    }
    // Electron desktop: the main process raises the toast so Windows attributes it
    // to MARMATA and keeps it in the notification panel (a file:// renderer using
    // the Web Notification API gets attributed to Electron and dropped).
    function desktopBridge() {
      const d = window.marmataDesktop;
      return (d && typeof d.notify === 'function') ? d : null;
    }
    function webSupported() {
      return typeof window.Notification === 'function';
    }
    function isSupported() {
      return !!desktopBridge() || !!capPlugin() || webSupported();
    }
    async function ensurePermission() {
      if (desktopBridge()) return true;
      const ln = capPlugin();
      if (ln) {
        try {
          const res = await ln.requestPermissions();
          return !!res && res.display === 'granted';
        } catch (error) {
          /* fall through to the web path */
        }
      }
      if (webSupported()) {
        try {
          if (Notification.permission === 'granted') return true;
          if (Notification.permission === 'denied') return false;
          const result = await Notification.requestPermission();
          return result === 'granted';
        } catch (error) {
          return false;
        }
      }
      return false;
    }
    function permissionState() {
      if (desktopBridge()) return 'granted';
      if (capPlugin()) return 'capacitor';
      if (webSupported()) return Notification.permission;
      return 'unsupported';
    }
    async function send(title, body, opts) {
      const options = opts || {};
      const desktop = desktopBridge();
      if (desktop) {
        try {
          if (await desktop.notify(title, body)) return true;
        } catch (error) {
          /* fall through to the web path */
        }
      }
      const ln = capPlugin();
      if (ln) {
        try {
          await ln.schedule({
            notifications: [{
              id: Math.floor(Date.now() % 2147483000) + 1,
              title: title,
              body: body,
              schedule: { at: new Date(Date.now() + 200) },
            }],
          });
          return true;
        } catch (error) {
          /* fall through to the web path */
        }
      }
      if (webSupported() && Notification.permission === 'granted') {
        try {
          const note = new Notification(title, {
            body: body,
            tag: options.tag || 'marmata-activity',
            renotify: true,
          });
          note.onclick = function () {
            try { window.focus(); } catch (error) { /* ignore */ }
            if (typeof options.onClick === 'function') options.onClick();
            note.close();
          };
          return true;
        } catch (error) {
          return false;
        }
      }
      return false;
    }
    return { isSupported, ensurePermission, permissionState, send };
  })();

  const ACTIVITY_SEEN_KEY = 'marmata.activitySeenId';
  const ACTIVITY_NOTIFIED_KEY = 'marmata.activityNotifiedId';

  function wireActivityFeed() {
    const actions = qs('.topbar-actions');
    if (!actions || qs('[data-activity-bell]')) {
      return;
    }
    // Admins and agents get the system-wide activity feed (global oversight).
    // Collectors and regular employees get their own role-dedicated notifications
    // via wireStaffNotifications() instead.
    const role = sessionRole(getSession());
    if (!['admin', 'agent'].includes(role)) {
      return;
    }

    const bell = document.createElement('button');
    bell.type = 'button';
    bell.className = 'icon-btn activity-bell';
    bell.setAttribute('data-activity-bell', '');
    bell.setAttribute('aria-label', 'Notifications');
    bell.innerHTML = '<span class="activity-bell-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/></svg></span><span class="activity-badge" data-activity-badge hidden></span>';
    // Sit the bell right beside the profile control (after the date | divider),
    // so the order reads: date · | · bell · profile avatar.
    const bellAnchor = qs('.profile', actions) || qs('.topbar-sep', actions);
    if (bellAnchor) {
      actions.insertBefore(bell, bellAnchor);
    } else {
      actions.insertBefore(bell, actions.firstChild);
    }

    const panel = document.createElement('div');
    panel.className = 'activity-panel';
    panel.setAttribute('hidden', '');
    panel.innerHTML = `
      <div class="activity-panel-head">
        <strong>Recent activity</strong>
        <a class="activity-panel-all" href="master-data.html?entity=activity-logs">View all</a>
      </div>
      <div class="activity-list" data-activity-list>
        <div class="activity-empty">Loading…</div>
      </div>`;
    document.body.appendChild(panel);

    const badge = bell.querySelector('[data-activity-badge]');
    const list = panel.querySelector('[data-activity-list]');
    let lastSeenId = Number(localStorage.getItem(ACTIVITY_SEEN_KEY) || 0) || 0;
    let latestId = lastSeenId;
    // Device (OS) notification tracking — separate from the in-app "seen" state.
    const currentUserId = Number((getSession() || {}).id) || -1;
    let lastNotifiedId = Number(localStorage.getItem(ACTIVITY_NOTIFIED_KEY) || 0) || 0;
    let notifyPrimed = lastNotifiedId > 0;

    function renderRows(rows) {
      if (!rows || !rows.length) {
        list.innerHTML = '<div class="activity-empty">No activity yet. Actions across the system will show up here.</div>';
        return;
      }
      list.innerHTML = rows.map((row) => {
        const ic = activityIcon(row);
        const isNew = Number(row.nlog_id) > lastSeenId;
        return `
          <div class="activity-item${isNew ? ' is-new' : ''}">
            <span class="activity-ic activity-ic-${ic.kind}" aria-hidden="true">${ic.glyph}</span>
            <div class="activity-body">
              <div class="activity-action">${escapeHtml(row.action || 'Activity')}</div>
              <div class="activity-meta">${escapeHtml(row.actor || 'System')}${row.actor_position ? ` · ${escapeHtml(row.actor_position)}` : ''} · ${escapeHtml(timeAgo(row.created_iso || row.created_at))}</div>
            </div>
          </div>`;
      }).join('');
    }

    function setBadge(count) {
      if (count > 0) {
        badge.textContent = count > 99 ? '99+' : String(count);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }

    async function refreshBadge() {
      try {
        // The bell shows transactions only — sign-ins live in Master Data → Activity Logs.
        const summary = await fetchJson(`/api/activity-log/summary?since_id=${lastSeenId}&category=transaction`);
        latestId = Number(summary.latest_id || latestId) || latestId;
        setBadge(Number(summary.new_count || 0));
      } catch (error) {
        /* silent — the bell just won't update this cycle */
      }
    }

    async function loadList() {
      try {
        const rows = await fetchJson('/api/activity-log?limit=25&category=transaction');
        renderRows(rows);
        if (rows && rows.length) {
          latestId = Math.max(latestId, Number(rows[0].nlog_id) || 0);
        }
      } catch (error) {
        list.innerHTML = '<div class="activity-empty">Could not load activity.</div>';
      }
    }

    function persistNotified() {
      try { localStorage.setItem(ACTIVITY_NOTIFIED_KEY, String(lastNotifiedId)); } catch (e) { /* ignore */ }
    }

    // Set the "already known" watermark to the current newest transaction so we
    // never replay history as notifications — only things that happen after now.
    async function primeDeviceBaseline() {
      try {
        const summary = await fetchJson('/api/activity-log/summary?category=transaction');
        lastNotifiedId = Number(summary.latest_id || 0) || 0;
        persistNotified();
        notifyPrimed = true;
      } catch (error) {
        /* leave unprimed; the next poll will try again */
      }
    }

    // Raise OS notifications for genuinely new transactions (by other users), so
    // they appear in the device's notification panel even when the app is idle.
    async function pushDeviceNotifications() {
      if (!deviceNotify.isSupported()) {
        return;
      }
      if (!notifyPrimed) {
        await primeDeviceBaseline();
        return;
      }
      try {
        const rows = await fetchJson(`/api/activity-log?limit=10&category=transaction&since_id=${lastNotifiedId}`);
        if (!rows || !rows.length) {
          return;
        }
        const maxId = rows.reduce((m, r) => Math.max(m, Number(r.nlog_id) || 0), lastNotifiedId);
        const others = rows.filter((r) => Number(r.user_id) !== currentUserId);
        lastNotifiedId = maxId;
        persistNotified();
        if (!others.length) {
          return;
        }

        const top = others[0];
        const extra = others.length - 1;
        const title = others.length === 1 ? 'Mata Memorial Chapel — New activity' : `Mata Memorial Chapel — ${others.length} new activities`;
        const body = extra > 0
          ? `${top.action} · ${top.actor} +${extra} more`
          : `${top.action} · ${top.actor}`;
        deviceNotify.send(title, body, { onClick: openPanel });
      } catch (error) {
        /* silent — notifications are best-effort */
      }
    }

    function openPanel() {
      panel.removeAttribute('hidden');
      positionActivityPanel(bell, panel);
      requestAnimationFrame(() => panel.classList.add('is-open'));
      loadList();
    }
    function closePanel() {
      panel.classList.remove('is-open');
      window.setTimeout(() => panel.setAttribute('hidden', ''), 180);
      // Everything shown is now "seen".
      lastSeenId = Math.max(lastSeenId, latestId);
      try { localStorage.setItem(ACTIVITY_SEEN_KEY, String(lastSeenId)); } catch (e) { /* ignore */ }
      setBadge(0);
    }

    bell.addEventListener('click', (event) => {
      event.stopPropagation();
      // A click is a user gesture — a good moment to (re)ask for OS permission.
      deviceNotify.ensurePermission().catch(() => {});
      if (panel.hasAttribute('hidden')) {
        openPanel();
      } else {
        closePanel();
      }
    });
    // Capture phase: closes the panel on any outside click — including the profile
    // button, whose own handler calls stopPropagation() and would otherwise block
    // a bubble-phase listener. So clicking the profile closes the bell (and the
    // profile's own capture handler closes the profile when the bell is clicked).
    document.addEventListener('click', (event) => {
      if (!panel.hasAttribute('hidden') && !panel.contains(event.target) && !event.target.closest('[data-activity-bell]')) {
        closePanel();
      }
    }, true);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !panel.hasAttribute('hidden')) closePanel();
    });
    window.addEventListener('resize', () => {
      if (!panel.hasAttribute('hidden')) positionActivityPanel(bell, panel);
    });

    // Ask for OS notification permission up front (Electron grants silently;
    // mobile/web prompts once). Then prime the baseline and start polling.
    deviceNotify.ensurePermission().catch(() => {});
    refreshBadge();
    pushDeviceNotifications();
    // Poll so the badge, panel, and device notifications stay live without a refresh.
    window.setInterval(() => {
      refreshBadge();
      pushDeviceNotifications();
      if (!panel.hasAttribute('hidden')) loadList();
    }, 20000);
  }

  // Role-dedicated notifications for collectors and regular employees. Reuses the
  // same bell/panel styling as the activity feed, but each role sees only the
  // notifications aimed at it (payments/inquiries relevant to their job).
  const STAFF_NOTIF_ICON = { payment: '💰', inquiry: '📦', collection: '🧾', member: '👤' };

  function wireStaffNotifications() {
    const actions = qs('.topbar-actions');
    if (!actions || qs('[data-activity-bell]')) {
      return;
    }
    const role = sessionRole(getSession());
    if (!['collector', 'employee'].includes(role)) {
      return;
    }

    const bell = document.createElement('button');
    bell.type = 'button';
    bell.className = 'icon-btn activity-bell';
    bell.setAttribute('data-activity-bell', '');
    bell.setAttribute('aria-label', 'Notifications');
    bell.innerHTML = '<span class="activity-bell-glyph" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/></svg></span><span class="activity-badge" data-activity-badge hidden></span>';
    // Sit the bell right beside the profile control (after the date | divider),
    // so the order reads: date · | · bell · profile avatar.
    const bellAnchor = qs('.profile', actions) || qs('.topbar-sep', actions);
    if (bellAnchor) {
      actions.insertBefore(bell, bellAnchor);
    } else {
      actions.insertBefore(bell, actions.firstChild);
    }

    const panel = document.createElement('div');
    panel.className = 'activity-panel';
    panel.setAttribute('hidden', '');
    panel.innerHTML = `
      <div class="activity-panel-head">
        <strong>My notifications</strong>
        <a class="activity-panel-all" href="#" data-staff-markall>Mark all read</a>
      </div>
      <div class="activity-list" data-activity-list>
        <div class="activity-empty">Loading…</div>
      </div>`;
    document.body.appendChild(panel);

    const badge = bell.querySelector('[data-activity-badge]');
    const list = panel.querySelector('[data-activity-list]');
    let items = [];
    let lastNotifiedId = Number(localStorage.getItem('marmata.staffNotifiedId') || 0) || 0;
    let notifyPrimed = lastNotifiedId > 0;

    function setBadge(count) {
      if (count > 0) { badge.textContent = count > 99 ? '99+' : String(count); badge.hidden = false; }
      else { badge.hidden = true; }
    }

    function renderRows(rows) {
      if (!rows || !rows.length) {
        list.innerHTML = '<div class="activity-empty">No notifications yet. Updates for your role will show up here.</div>';
        return;
      }
      list.innerHTML = rows.map((row) => {
        const glyph = STAFF_NOTIF_ICON[row.ccategory] || '🔔';
        return `
          <div class="activity-item${row.is_read ? '' : ' is-new'}"${row.clink ? ` data-staff-link="${escapeHtml(row.clink)}"` : ''} style="cursor:${row.clink ? 'pointer' : 'default'};">
            <span class="activity-ic activity-ic-info" aria-hidden="true">${glyph}</span>
            <div class="activity-body">
              <div class="activity-action">${escapeHtml(row.ctitle || 'Notification')}</div>
              <div class="activity-meta">${escapeHtml(row.cmessage || '')}${row.cmessage ? ' · ' : ''}${escapeHtml(timeAgo(row.dcreated))}</div>
            </div>
          </div>`;
      }).join('');
    }

    async function refreshBadge() {
      try {
        const { unread } = await fetchJson('/api/staff/notifications/unread-count');
        setBadge(Number(unread || 0));
      } catch (error) { /* silent */ }
    }

    async function loadList() {
      try {
        const data = await fetchJson('/api/staff/notifications?limit=40');
        items = (data && data.items) || [];
        renderRows(items);
        setBadge(Number((data && data.unread) || 0));
      } catch (error) {
        list.innerHTML = '<div class="activity-empty">Could not load notifications.</div>';
      }
    }

    // Raise OS notifications for genuinely new role notifications.
    async function pushDeviceNotifications() {
      if (!deviceNotify.isSupported()) return;
      try {
        const data = await fetchJson('/api/staff/notifications?limit=10');
        const rows = (data && data.items) || [];
        if (!rows.length) return;
        const maxId = rows.reduce((m, r) => Math.max(m, Number(r.nnotif_id) || 0), lastNotifiedId);
        if (!notifyPrimed) {
          lastNotifiedId = maxId;
          try { localStorage.setItem('marmata.staffNotifiedId', String(lastNotifiedId)); } catch (e) { /* ignore */ }
          notifyPrimed = true;
          return;
        }
        const fresh = rows.filter((r) => Number(r.nnotif_id) > lastNotifiedId);
        lastNotifiedId = maxId;
        try { localStorage.setItem('marmata.staffNotifiedId', String(lastNotifiedId)); } catch (e) { /* ignore */ }
        if (!fresh.length) return;
        const top = fresh[0];
        const title = fresh.length === 1 ? 'Mata Memorial Chapel — Notification' : `Mata Memorial Chapel — ${fresh.length} new notifications`;
        deviceNotify.send(title, `${top.ctitle}${top.cmessage ? ' · ' + top.cmessage : ''}`, { onClick: openPanel });
      } catch (error) { /* silent */ }
    }

    async function markAllRead() {
      try {
        await fetchJson('/api/staff/notifications/mark-read', { method: 'POST', body: JSON.stringify({ all: true }) });
      } catch (error) { /* silent */ }
      setBadge(0);
      await loadList();
    }

    function openPanel() {
      panel.removeAttribute('hidden');
      positionActivityPanel(bell, panel);
      requestAnimationFrame(() => panel.classList.add('is-open'));
      loadList();
    }
    function closePanel() {
      panel.classList.remove('is-open');
      window.setTimeout(() => panel.setAttribute('hidden', ''), 180);
      // Opening then closing counts as seeing them — mark read.
      markAllRead();
    }

    bell.addEventListener('click', (event) => {
      event.stopPropagation();
      deviceNotify.ensurePermission().catch(() => {});
      if (panel.hasAttribute('hidden')) openPanel(); else closePanel();
    });
    panel.addEventListener('click', (event) => {
      if (event.target.closest('[data-staff-markall]')) { event.preventDefault(); markAllRead(); return; }
      const linkItem = event.target.closest('[data-staff-link]');
      if (linkItem) { window.location.href = linkItem.getAttribute('data-staff-link'); }
    });
    // Capture phase: closes the panel on any outside click — including the profile
    // button, whose own handler calls stopPropagation() and would otherwise block
    // a bubble-phase listener. So clicking the profile closes the bell (and the
    // profile's own capture handler closes the profile when the bell is clicked).
    document.addEventListener('click', (event) => {
      if (!panel.hasAttribute('hidden') && !panel.contains(event.target) && !event.target.closest('[data-activity-bell]')) {
        closePanel();
      }
    }, true);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !panel.hasAttribute('hidden')) closePanel();
    });
    window.addEventListener('resize', () => {
      if (!panel.hasAttribute('hidden')) positionActivityPanel(bell, panel);
    });

    deviceNotify.ensurePermission().catch(() => {});
    refreshBadge();
    pushDeviceNotifications();
    window.setInterval(() => {
      refreshBadge();
      pushDeviceNotifications();
      if (!panel.hasAttribute('hidden')) loadList();
    }, 20000);
  }

  const SESSION_KEY = 'marmata.session';
  const INTERNAL_VIEWS = ['dashboard', 'members', 'beneficiaries', 'collections', 'claims', 'packages', 'package-requests', 'assignments', 'employees', 'po', 'master-data', 'pds', 'member-portal'];

  // Page labels shown on the sidebar-toggle button (match the sidebar wording).
  const VIEW_LABELS = {
    dashboard: 'Dashboard',
    members: 'Members',
    beneficiaries: 'Beneficiaries',
    collections: 'Collections',
    claims: 'Claims CRC',
    packages: 'Packages',
    'package-requests': 'Package Requests',
    assignments: 'Plan Assignment',
    employees: 'Employees',
    po: 'Purchase Orders',
    'master-data': 'Master Data',
    pds: 'My Account',
    'member-portal': 'My Portal',
  };

  // Label the sidebar-toggle button with the current page, keeping a hamburger
  // glyph so it still reads as a menu toggle.
  function setMenuButtonLabel(view) {
    const btn = qs('[data-menu-toggle]');
    if (!btn) return;
    const label = VIEW_LABELS[view] || 'Menu';
    // A burger glyph, not the page name: the name made this square icon button
    // as wide as its text, which overflowed the screen edge on phones and
    // pushed the bell and avatar onto a second row. The page name is already
    // shown next to it in the title, so repeating it here bought nothing.
    btn.textContent = '☰';
    btn.classList.add('is-burger');
    btn.setAttribute('aria-label', label + ' — toggle menu');
    btn.setAttribute('title', 'Toggle sidebar');
  }

  // Which views each role may open (page-level access control).
  const ROLE_VIEWS = {
    admin: ['dashboard', 'members', 'beneficiaries', 'collections', 'claims', 'packages', 'package-requests', 'assignments', 'employees', 'po', 'master-data', 'pds', 'member-portal'],
    // 'employee-accounts' is deliberately employee-only: the office opens
    // accounts for new hires there without reaching the full Employees screen.
    employee: ['dashboard', 'members', 'beneficiaries', 'collections', 'claims', 'packages', 'package-requests', 'assignments', 'employees', 'po', 'pds', 'employee-accounts'],
    agent: ['dashboard', 'members', 'collections', 'claims', 'packages', 'pds'],
    // Agents who also collect: same reach as an agent. Without this entry the
    // role fell through to an empty allow-list and bounced off every page.
    agent_collector: ['dashboard', 'members', 'collections', 'claims', 'packages', 'pds'],
    collector: ['dashboard', 'members', 'beneficiaries', 'collections', 'claims', 'packages', 'pds'],
    member: ['member-portal'],
  };
  // Where each role lands / gets sent when it hits a page it may not open.
  const ROLE_HOME = { admin: 'dashboard.html', employee: 'dashboard.html', agent: 'dashboard.html', agent_collector: 'dashboard.html', collector: 'dashboard.html', member: 'member-portal.html' };

  function sessionRole(session) {
    if (!session) return null;
    if (session.role) return session.role;
    // Back-compat for sessions saved before roles existed.
    return session.kind === 'member' ? 'member' : (session.isAdmin ? 'admin' : 'employee');
  }

  // Standardized role titles used across the UI.
  const ROLE_TITLES = { admin: 'Admin', employee: 'Regular Employee', agent: 'Agent', agent_collector: 'Collector', collector: 'Collector', member: 'Member' };
  function roleLabel(role) {
    return ROLE_TITLES[role] || 'User';
  }

  function saveSession(session) {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (error) {
      console.error('Unable to save session', error);
    }
  }

  function getSession() {
    try {
      return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    } catch (error) {
      return null;
    }
  }

  function clearSession() {
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (error) {
      /* ignore */
    }
  }

  function getSessionToken() {
    const session = getSession();
    return session && session.token ? session.token : null;
  }

  // RBAC: does the signed-in employee hold a given legacy permission?
  function can(permission) {
    const session = getSession();
    if (!session || session.kind !== 'employee') {
      return false;
    }
    if (session.isAdmin) {
      return true;
    }
    if (['agent', 'agent_collector', 'collector'].includes(sessionRole(session))) {
      return false;
    }
    return Array.isArray(session.permissions) && session.permissions.includes(permission);
  }

  // Disable buttons the user is not permitted to use, based on
  // data-requires-permission="<Legacy Permission Name>".
  function applyPermissionGuards(scope = document) {
    qsa('[data-requires-permission]', scope).forEach((node) => {
      const permission = node.dataset.requiresPermission;
      if (permission && !can(permission)) {
        node.disabled = true;
        node.classList.add('is-denied');
        if (!node.title) {
          node.title = `Requires the "${permission}" permission`;
        }
      }
    });
    guardDestructiveControls(scope);
  }

  // Roles that may never delete shared records. Mirrors _NO_DELETE_ROLES in the
  // backend, which is what actually enforces this -- hiding a button only keeps
  // the screen honest, it is not the security boundary.
  const NO_DELETE_ROLES = ['agent', 'agent_collector', 'collector', 'member'];

  function canDelete() {
    const session = getSession();
    if (!session) return false;
    if (session.isAdmin) return true;
    return !NO_DELETE_ROLES.includes(sessionRole(session));
  }

  // Every control that destroys a shared record. Rows are re-rendered constantly,
  // so these are matched by attribute rather than guarded at each render site.
  // A member's own PDS rows are deliberately absent: managing your own profile
  // is self-service, and the backend allows it.
  const DESTRUCTIVE_SELECTOR = [
    '[data-destructive]',
    '[data-delete-or]',
    '[data-member-delete]',
    '[data-remove-payment]',
    '[data-pkg-delete]',
    '[data-legal-delete]',
    '[data-po-delete]',
    '[data-item-delete]',
    '[data-user-delete]',
    '#masterDataDeleteButton',
    '#claimDeleteButton',
  ].join(',');
  // Deliberately absent: [data-section-delete] and [data-member-section-delete].
  // Those remove rows from the signed-in person's own Personal Data Sheet, which
  // is self-service -- the backend scopes them to the caller's own record.

  // Not deletions, but still office decisions rather than field ones: marking a
  // plan as Rendered ends the member's contract. Matches the "/status" and
  // "/receive" locks the backend applies to the same roles.
  const OFFICE_ONLY_SELECTOR = ['[data-office-only]', '[data-pkg-render]'].join(',');

  const READ_ONLY_ACTION_SELECTOR = [
    '#addCollectionButton',
    '#claimAddButton',
    '#claimImportButton',
  ].join(',');

  // Editing an existing shared record. Field roles enrol members and record
  // payments; correcting a record afterwards is the office's job, which is what
  // _AGENT_WRITE_ROUTES enforces server-side.
  const EDIT_SELECTOR = [
    '[data-member-edit]',
    '[data-emp-edit]',
    '[data-emp-role]',
    '[data-legal-edit]',
    '[data-po-edit]',
    '[data-editable-record]',
    '#updateCollectionButton',
    '#markReceivedButton',
    '#fullPaymentCertButton',
    '#claimEditButton',
    '#claimsForm input',
    '#claimsForm select',
    '#claimsForm textarea',
    '#claimsForm button[type="submit"]',
  ].join(',');

  // Roles that may not edit shared records. Collectors are payment-only and
  // agents are enrol-and-collect only; both are otherwise read-only.
  const NO_EDIT_ROLES = ['agent', 'agent_collector', 'collector', 'member'];

  function canEditRecords() {
    const session = getSession();
    if (!session) return false;
    if (session.isAdmin) return true;
    return !NO_EDIT_ROLES.includes(sessionRole(session));
  }

  function denyControl(node, message) {
    if (node.dataset.roleGuarded === '1') return;
    node.dataset.roleGuarded = '1';
    node.disabled = true;
    node.classList.add('is-denied');
    node.setAttribute('aria-disabled', 'true');
    node.title = message;
    // Anchors and non-button elements ignore `disabled`, so stop the click too.
    node.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      toast(message, { type: 'error' });
    }, true);
  }

  function guardDestructiveControls(scope = document) {
    const canDeleteNow = canDelete();
    const canEditNow = canEditRecords();
    if (canDeleteNow && canEditNow) return;
    const root = scope || document;
    const collect = (selector) => {
      const nodes = qsa(selector, root);
      if (root.matches?.(selector)) nodes.push(root);
      return nodes;
    };
    if (!canDeleteNow) {
      collect(DESTRUCTIVE_SELECTOR).forEach((node) => denyControl(node, 'Your role cannot delete records'));
      collect(OFFICE_ONLY_SELECTOR).forEach((node) => denyControl(node, 'Only a regular employee or admin can do this'));
    }
    if (!canEditNow) {
      collect(EDIT_SELECTOR).forEach((node) => denyControl(node, 'Your role is view-only; ask a regular employee or administrator to make changes'));
      collect(READ_ONLY_ACTION_SELECTOR).forEach((node) => denyControl(node, 'Your role is view-only; ask a regular employee or administrator to create records'));
    }
  }

  async function logout() {
    const ok = await modal.confirm({
      title: 'Log out?',
      message: 'Are you sure you want to log out of Mata Memorial Chapel?',
      confirmText: 'Log out',
      cancelText: 'Stay signed in',
      danger: true,
    });
    if (!ok) return;
    clearSession();
    window.location.href = 'landing.html';
  }

  // Initials for the avatar, e.g. "Marietto Kingsley Mata" -> "MM".
  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'U';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length > 2 ? 1 : parts.length - 1][0]).toUpperCase();
  }

  const PROFILE_ICONS = {
    caret: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/></svg>',
    logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>',
  };

  // Builds the top-bar profile control: an avatar button that opens a dropdown
  // with the signed-in identity, quick links, and logout. CSP-safe (listeners,
  // no inline handlers). Replaces the old identity pill + separate logout button.
  function buildProfileMenu(session, role) {
    const roleTitle = roleLabel(role);
    const roleLine = session.position && session.position !== roleTitle
      ? `${roleTitle} · ${session.position}`
      : roleTitle;
    const name = session.name || 'Signed in';
    const initials = getInitials(name);
    const accountHref = role === 'member' ? 'member-portal.html#profile' : 'pds.html';
    const homeHref = ROLE_HOME[role] || 'landing.html';

    const wrap = document.createElement('div');
    wrap.className = 'profile';
    wrap.setAttribute('data-profile', '');
    wrap.innerHTML = `
      <button class="profile-btn" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu" data-profile-toggle>
        <span class="profile-avatar">${escapeHtml(initials)}</span>
        <span class="profile-caret">${PROFILE_ICONS.caret}</span>
      </button>
      <div class="profile-menu" role="menu" data-profile-menu hidden>
        <div class="profile-menu-head">
          <span class="profile-avatar lg">${escapeHtml(initials)}</span>
          <div class="profile-menu-id">
            <div class="profile-menu-name">${escapeHtml(name)}</div>
            <div class="profile-menu-role">${escapeHtml(roleLine)}</div>
          </div>
        </div>
        <div class="profile-menu-sep"></div>
        <a class="profile-menu-item" role="menuitem" href="${accountHref}">${PROFILE_ICONS.user}<span>My Account</span></a>
        <a class="profile-menu-item" role="menuitem" href="${homeHref}">${PROFILE_ICONS.home}<span>Home</span></a>
        <div class="profile-menu-sep"></div>
        <button class="profile-menu-item danger" type="button" role="menuitem" data-logout>${PROFILE_ICONS.logout}<span>Logout</span></button>
      </div>`;

    const toggle = qs('[data-profile-toggle]', wrap);
    const menu = qs('[data-profile-menu]', wrap);

    function close() {
      if (menu.hidden) return;
      menu.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('keydown', onKey, true);
    }
    function open() {
      if (!menu.hidden) return;
      menu.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('keydown', onKey, true);
    }
    function onDocClick(event) {
      if (!wrap.contains(event.target)) close();
    }
    function onKey(event) {
      if (event.key === 'Escape') { close(); toggle.focus(); }
    }
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      if (menu.hidden) open(); else close();
    });
    qs('[data-logout]', menu).addEventListener('click', () => { close(); logout(); });

    return wrap;
  }

  // A thin vertical divider used to visually separate the profile control.
  function buildTopbarSep() {
    const sep = document.createElement('span');
    sep.className = 'topbar-sep';
    sep.setAttribute('aria-hidden', 'true');
    return sep;
  }

  // Live day + date (and time) shown in the top bar of every internal page.
  function buildTopbarClock() {
    const el = document.createElement('div');
    el.className = 'topbar-clock';
    el.innerHTML = '<span class="topbar-clock-time"></span><span class="topbar-clock-date"></span>';
    const timeEl = qs('.topbar-clock-time', el);
    const dateEl = qs('.topbar-clock-date', el);
    function tick() {
      const now = new Date();
      timeEl.textContent = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      dateEl.textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    }
    tick();
    setInterval(tick, 15000);
    return el;
  }

  // Guards internal pages and swaps the static login buttons for the signed-in
  // identity + a logout control. Runs automatically for internal views.
  function wireAuthChrome() {
    const view = document.body.dataset.view;
    if (!INTERNAL_VIEWS.includes(view)) {
      return;
    }

    const session = getSession();
    const role = sessionRole(session);

    if (!session || !role) {
      window.location.replace('landing.html');
      return;
    }

    const allowed = ROLE_VIEWS[role] || [];
    if (!allowed.includes(view)) {
      // Signed in, but not permitted here — send to this role's home page.
      window.location.replace(ROLE_HOME[role] || 'landing.html');
      return;
    }

    // Label the menu button with the current page (e.g. "Collections").
    setMenuButtonLabel(view);

    // Hide sidebar links this role cannot open (keeps nav honest per role).
    qsa('[data-view-link]').forEach((link) => {
      if (!allowed.includes(link.dataset.viewLink)) {
        link.style.display = 'none';
      }
    });

    const actions = qs('.topbar-actions');
    if (!actions) {
      return;
    }

    qsa('a', actions).forEach((link) => {
      const href = link.getAttribute('href') || '';
      if (href.includes('login')) {
        link.remove();
      }
    });

    actions.appendChild(buildTopbarClock());
    actions.appendChild(buildTopbarSep());
    actions.appendChild(buildProfileMenu(session, role));

    applyPermissionGuards();
  }

  // ---------------------------------------------------------------------------
  // Reusable modal system (overlay + dialog). CSP-safe: no inline handlers.
  // ---------------------------------------------------------------------------
  let modalRoot = null;
  const openModals = [];

  function ensureModalRoot() {
    if (!modalRoot) {
      modalRoot = document.createElement('div');
      modalRoot.className = 'modal-root';
      document.body.appendChild(modalRoot);
    }
    return modalRoot;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // openModal({ title, bodyHTML, size, actions:[{label, variant, value, autofocus, closeOnClick}], dismissible, onClose })
  // Returns { close(result) }. Buttons resolve the returned promise via close(value).
  function openModal(options) {
    const opts = options || {};
    const root = ensureModalRoot();

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';

    const dialog = document.createElement('div');
    dialog.className = `modal-dialog${opts.size ? ` modal-${opts.size}` : ''}`;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    const header = document.createElement('div');
    header.className = 'modal-header';
    header.innerHTML = `<h3>${escapeHtml(opts.title || '')}</h3>`;

    const closeX = document.createElement('button');
    closeX.type = 'button';
    closeX.className = 'modal-close';
    closeX.setAttribute('aria-label', 'Close');
    closeX.textContent = '×';
    header.appendChild(closeX);

    const body = document.createElement('div');
    body.className = 'modal-body';
    if (opts.bodyHTML !== undefined) {
      body.innerHTML = opts.bodyHTML;
    } else if (opts.bodyNode) {
      body.appendChild(opts.bodyNode);
    }

    const footer = document.createElement('div');
    footer.className = 'modal-footer';

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(footer);
    overlay.appendChild(dialog);
    root.appendChild(overlay);

    let settled = false;
    let resolvePromise;
    const result = new Promise((resolve) => {
      resolvePromise = resolve;
    });

    function close(value) {
      if (settled) {
        return;
      }
      settled = true;
      overlay.classList.remove('is-open');
      const index = openModals.indexOf(entry);
      if (index >= 0) {
        openModals.splice(index, 1);
      }
      document.removeEventListener('keydown', onKeydown);
      setTimeout(() => {
        overlay.remove();
        if (typeof opts.onClose === 'function') {
          opts.onClose(value);
        }
      }, 160);
      resolvePromise(value);
    }

    const entry = { close, dialog, body, result };
    openModals.push(entry);

    function onKeydown(event) {
      if (event.key === 'Escape' && opts.dismissible !== false && openModals[openModals.length - 1] === entry) {
        close(undefined);
      }
    }
    document.addEventListener('keydown', onKeydown);

    closeX.addEventListener('click', () => close(undefined));
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay && opts.dismissible !== false) {
        close(undefined);
      }
    });

    (opts.actions || []).forEach((action) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = action.variant === 'primary'
        ? 'primary-btn'
        : action.variant === 'danger'
          ? 'primary-btn modal-danger'
          : 'ghost-btn';
      button.textContent = action.label;
      button.addEventListener('click', () => {
        if (typeof action.onClick === 'function') {
          const proceed = action.onClick();
          if (proceed === false) {
            return;
          }
        }
        if (action.closeOnClick !== false) {
          close(action.value);
        }
      });
      footer.appendChild(button);
      if (action.autofocus) {
        setTimeout(() => button.focus(), 30);
      }
    });

    requestAnimationFrame(() => overlay.classList.add('is-open'));
    return entry;
  }

  function confirmModal(options) {
    const opts = options || {};
    return openModal({
      title: opts.title || 'Please confirm',
      bodyHTML: `<p class="modal-message">${escapeHtml(opts.message || 'Are you sure?')}</p>`,
      size: 'sm',
      actions: [
        { label: opts.cancelText || 'Cancel', variant: 'ghost', value: false },
        {
          label: opts.confirmText || 'Confirm',
          variant: opts.danger ? 'danger' : 'primary',
          value: true,
          autofocus: true,
        },
      ],
    }).result.then((value) => value === true);
  }

  function alertModal(options) {
    const opts = options || {};
    return openModal({
      title: opts.title || 'Notice',
      bodyHTML: `<p class="modal-message">${escapeHtml(opts.message || '')}</p>`,
      size: 'sm',
      actions: [{ label: opts.okText || 'OK', variant: 'primary', value: true, autofocus: true }],
    }).result.then(() => undefined);
  }

  // detailModal({ title, rows:[[label,value],...], html, actions }) — read-only detail dialog.
  function detailModal(options) {
    const opts = options || {};
    let bodyHTML = opts.html || '';
    if (Array.isArray(opts.rows)) {
      bodyHTML += '<div class="modal-detail">' + opts.rows
        .map((row) => `<div class="modal-detail-row"><span>${escapeHtml(row[0])}</span><strong>${escapeHtml(row[1])}</strong></div>`)
        .join('') + '</div>';
    }
    return openModal({
      title: opts.title || 'Details',
      bodyHTML,
      size: opts.size || 'md',
      actions: opts.actions || [{ label: 'Close', variant: 'ghost', value: true, autofocus: true }],
    });
  }

  // panelModal(node, {title,size,actions}) — show an existing DOM panel inside a
  // modal and put it back where it was when closed. Lets a side panel become a
  // pop-up dialog without rewriting the code that renders into it.
  function panelModal(node, opts) {
    const options = opts || {};
    if (!node) {
      return null;
    }
    const placeholder = document.createComment('panel-modal-slot');
    node.parentNode.insertBefore(placeholder, node);
    const entry = openModal({
      title: options.title || '',
      size: options.size || 'lg',
      bodyNode: node,
      dismissible: options.dismissible !== false,
      actions: options.actions || [{ label: 'Close', variant: 'ghost', value: true, autofocus: true }],
      onClose: () => {
        if (placeholder.parentNode) {
          placeholder.parentNode.insertBefore(node, placeholder);
          placeholder.remove();
        }
        if (typeof options.onClose === 'function') {
          options.onClose();
        }
      },
    });
    return entry;
  }

  // promptModal({ title, message, placeholder, confirmText }) -> the typed text,
  // or null when cancelled. Used where a plain confirm is too easy to click
  // through, e.g. deleting a member that still has payments on file.
  function promptModal(options) {
    const opts = options || {};
    const inputId = `prompt-input-${Date.now()}`;
    const entry = openModal({
      title: opts.title || 'Confirm',
      size: opts.size || 'sm',
      bodyHTML:
        `<p class="modal-message">${escapeHtml(opts.message || '').replace(/\n/g, '<br>')}</p>`
        + `<input class="auth-input" id="${inputId}" type="text" autocomplete="off"`
        + ` placeholder="${escapeHtml(opts.placeholder || '')}" />`,
      actions: [
        { label: opts.cancelText || 'Cancel', variant: 'ghost', value: null },
        {
          label: opts.confirmText || 'Confirm',
          variant: 'danger',
          closeOnClick: false,
          onClick: () => entry.close(document.getElementById(inputId)?.value ?? ''),
        },
      ],
    });
    // Enter submits, so the dialog behaves like the rest of the app's forms.
    setTimeout(() => {
      const input = document.getElementById(inputId);
      if (!input) return;
      input.focus();
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          entry.close(input.value);
        }
      });
    }, 60);
    return entry.result;
  }

  const modal = {
    open: openModal,
    confirm: confirmModal,
    alert: alertModal,
    detail: detailModal,
    panel: panelModal,
    prompt: promptModal,
    escapeHtml,
  };

  // ---------------------------------------------------------------------------
  // Toast — a small transient banner confirming a transaction succeeded/failed.
  //   toast('Payment saved', { type: 'success' })   // 'success' | 'error' | 'info'
  // ---------------------------------------------------------------------------
  function toast(message, options) {
    const opts = options || {};
    const type = opts.type || 'success';
    let host = document.querySelector('.toast-host');
    if (!host) {
      host = document.createElement('div');
      host.className = 'toast-host';
      document.body.appendChild(host);
    }

    const node = document.createElement('div');
    node.className = `toast toast-${type}`;
    node.setAttribute('role', 'status');
    const icon = type === 'success' ? '✓' : type === 'error' ? '✕' : 'i';
    node.innerHTML = `<span class="toast-icon">${icon}</span><span class="toast-msg"></span>`;
    node.querySelector('.toast-msg').textContent = message;
    host.appendChild(node);

    // Animate in on the next frame so the CSS transition runs.
    requestAnimationFrame(() => node.classList.add('toast-show'));

    const duration = opts.duration || (type === 'error' ? 5000 : 3000);
    const remove = () => {
      node.classList.remove('toast-show');
      setTimeout(() => node.remove(), 250);
    };
    const timer = setTimeout(remove, duration);
    node.addEventListener('click', () => { clearTimeout(timer); remove(); });
    return node;
  }

  // ---------------------------------------------------------------------------
  // Searchable record picker — a modal that lists records from the database so
  // the user clicks to select instead of typing an ID. Returns the chosen row
  // (or undefined if cancelled).
  //   picker({ title, placeholder, recent:()=>url, search:(q)=>url, columns:[{header,value}] })
  // ---------------------------------------------------------------------------
  function picker(opts) {
    const columns = opts.columns || [];
    const bodyHTML = `
      <div class="picker">
        <input class="auth-input picker-search" type="search" placeholder="${escapeHtml(opts.placeholder || 'Search...')}" autocomplete="off" />
        <div class="picker-status" data-picker-status>Loading...</div>
        <div class="table-wrap picker-results">
          <table class="table">
            <thead><tr>${columns.map((c) => `<th>${escapeHtml(c.header)}</th>`).join('')}</tr></thead>
            <tbody data-picker-body></tbody>
          </table>
        </div>
      </div>`;

    const entry = openModal({
      title: opts.title || 'Select a record',
      bodyHTML,
      size: 'lg',
      actions: [{ label: 'Cancel', variant: 'ghost', value: undefined }],
    });

    const body = entry.body;
    const input = body.querySelector('.picker-search');
    const tbody = body.querySelector('[data-picker-body]');
    const status = body.querySelector('[data-picker-status]');
    let rows = [];

    async function run(query) {
      status.textContent = 'Searching…';
      try {
        const url = query && opts.search ? opts.search(query) : (opts.recent ? opts.recent() : opts.search(''));
        rows = await fetchJson(url);
        if (!rows.length) {
          tbody.innerHTML = '';
          status.textContent = query ? `No matches for “${query}”.` : 'No records available.';
          return;
        }
        status.textContent = `${rows.length} result${rows.length === 1 ? '' : 's'} — click a row to select`;
        tbody.innerHTML = rows
          .map((r, i) => `<tr class="picker-row" data-pick="${i}">${columns.map((c) => `<td>${escapeHtml(c.value(r))}</td>`).join('')}</tr>`)
          .join('');
      } catch (error) {
        console.error(error);
        status.textContent = 'Search failed — is the backend running?';
      }
    }

    let debounce;
    input.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => run(input.value.trim()), 250);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const first = tbody.querySelector('[data-pick]');
        if (first) {
          entry.close(rows[Number(first.dataset.pick)]);
        }
      }
    });
    tbody.addEventListener('click', (event) => {
      const tr = event.target.closest('[data-pick]');
      if (tr) {
        entry.close(rows[Number(tr.dataset.pick)]);
      }
    });

    setTimeout(() => input.focus(), 60);
    run('');
    return entry.result;
  }

  function pickMember() {
    return picker({
      title: 'Select Member',
      placeholder: 'Search by name, ID, package, or status',
      recent: () => '/api/members/recent?limit=30',
      search: (q) => `/api/members/search?q=${encodeURIComponent(q)}&limit=30`,
      columns: [
        { header: 'ID', value: (r) => r.nmem_id },
        { header: 'Name', value: (r) => r.member_name },
        { header: 'Package', value: (r) => r.package_name },
        { header: 'Status', value: (r) => r.status },
      ],
    });
  }

  function pickEmployee(options) {
    const opts = options || {};
    const limit = opts.limit || 30;
    const extra = [];
    if (opts.position) { extra.push(`position=${encodeURIComponent(opts.position)}`); }
    if (opts.excludePosition) { extra.push(`exclude_position=${encodeURIComponent(opts.excludePosition)}`); }
    const suffix = extra.length ? `&${extra.join('&')}` : '';
    return picker({
      title: opts.title || 'Select Collector / Employee',
      placeholder: opts.placeholder || 'Search by name, username, or position',
      recent: () => `/api/employees/recent?limit=${limit}${suffix}`,
      search: (q) => `/api/employees/recent?q=${encodeURIComponent(q)}&limit=${limit}${suffix}`,
      columns: [
        { header: 'ID', value: (r) => r.id },
        { header: 'Name', value: (r) => r.full_name },
        { header: 'Position', value: (r) => r.position },
        { header: 'Branch', value: (r) => r.branch },
      ],
    });
  }

  // Attach a "Browse" button next to an ID <input> that opens a picker and fills
  // the input (and an optional label element) with the chosen record.
  //   wirePicker({ input, kind|pick, getId, getLabel, labelEl, onSelect })
  function wirePicker(config) {
    const input = typeof config.input === 'string' ? qs(`#${config.input}`) : config.input;
    if (!input || input.dataset.pickerWired) {
      return;
    }
    input.dataset.pickerWired = '1';

    const pick = config.pick || (config.kind === 'employee' ? pickEmployee : pickMember);
    const getId = config.getId || ((r) => r.nmem_id);
    const getLabel = config.getLabel || ((r) => r.member_name || r.full_name || '');

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ghost-btn picker-browse';
    button.textContent = 'Browse…';
    button.addEventListener('click', async () => {
      const row = await pick();
      if (!row) {
        return;
      }
      input.value = getId(row);
      const labelEl = config.labelEl && (typeof config.labelEl === 'string' ? qs(config.labelEl) : config.labelEl);
      if (labelEl) {
        labelEl.textContent = getLabel(row);
      }
      // Let existing change-handlers (e.g. member context lookup) react.
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (typeof config.onSelect === 'function') {
        config.onSelect(row);
      }
    });

    // Group the input + button so they sit together.
    const wrap = document.createElement('div');
    wrap.className = 'picker-input-row';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    wrap.appendChild(button);
  }

  // Export a 2D array (first row = headers) to a downloaded CSV file. No network.
  function exportCsv(filename, rows) {
    const csv = (rows || [])
      .map((row) => row
        .map((cell) => {
          const text = cell == null ? '' : String(cell);
          return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        })
        .join(','))
      .join('\r\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Collect rows from a rendered <table> for export (visible text of each cell).
  function tableToRows(table, opts = {}) {
    if (!table) {
      return [];
    }
    const skipLast = opts.skipLastColumn ? 1 : 0;
    return qsa('tr', table).map((tr) => {
      const cells = qsa('th,td', tr);
      return cells.slice(0, cells.length - skipLast).map((c) => c.textContent.trim());
    });
  }

  // ---- Lightweight, dependency-free SVG charts (CSP-safe: pure markup) ----
  const CHART_COLORS = ['#0f4c81', '#0f766e', '#b45309', '#7c3aed', '#b91c1c', '#0891b2', '#4d7c0f', '#be185d'];

  function barChartSvg(data, opts = {}) {
    const rows = (data || []).filter((d) => Number(d.value) > 0 || opts.keepZero);
    if (!rows.length) {
      return '<p class="chart-empty">No data to chart.</p>';
    }
    const width = opts.width || 640;
    const rowH = opts.rowHeight || 48;
    const labelW = opts.labelWidth || 176;
    const valueW = opts.valueWidth || 54;
    const padY = 10;
    const height = rows.length * rowH + padY * 2;
    const max = Math.max(...rows.map((d) => Number(d.value) || 0), 1);
    const barMax = width - labelW - valueW;
    const barH = opts.barThickness || 20;

    // This is a magnitude ranking, so colour does not encode a category: all bars
    // share one brand hue (light→dark gradient) instead of cycling the palette,
    // which reads as one system rather than a rainbow. Pass opts.multicolor for
    // the rare case where each bar is a distinct entity.
    const multi = !!opts.multicolor;
    const defs = multi
      ? rows.map((d, i) => {
          const c = CHART_COLORS[i % CHART_COLORS.length];
          return `<linearGradient id="mzbar${i}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${c}" stop-opacity="0.72"></stop><stop offset="1" stop-color="${c}"></stop></linearGradient>`;
        }).join('')
      : `<linearGradient id="mzbar" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2f80c9"></stop><stop offset="1" stop-color="#0f4c81"></stop></linearGradient>`;

    const bars = rows.map((d, i) => {
      const value = Number(d.value) || 0;
      const w = Math.max((value / max) * barMax, 4);
      const barY = padY + i * rowH + (rowH - barH) / 2;
      const mid = barY + barH / 2;
      const fill = multi ? `url(#mzbar${i})` : 'url(#mzbar)';
      const raw = String(d.label);
      const label = escapeHtml(raw.length > 26 ? `${raw.slice(0, 25)}…` : raw);
      const valText = escapeHtml(opts.format ? opts.format(value) : value);
      return `<text x="0" y="${mid}" dominant-baseline="middle" class="chart-label">${label}</text>` +
        `<rect x="${labelW}" y="${barY}" width="${barMax}" height="${barH}" rx="${barH / 2}" class="chart-track"></rect>` +
        `<rect x="${labelW}" y="${barY}" width="${w}" height="${barH}" rx="${barH / 2}" fill="${fill}" class="chart-bar-fill" style="animation-delay:${i * 70}ms"></rect>` +
        `<text x="${width}" y="${mid}" dominant-baseline="middle" text-anchor="end" class="chart-value">${valText}</text>`;
    }).join('');

    return `<svg viewBox="0 0 ${width} ${height}" class="chart-svg chart-bars" role="img" preserveAspectRatio="xMinYMin meet"><defs>${defs}</defs>${bars}</svg>`;
  }

  function donutChartSvg(data, opts = {}) {
    const rows = (data || []).filter((d) => Number(d.value) > 0);
    const total = rows.reduce((sum, d) => sum + Number(d.value), 0);
    if (!total) {
      return '<p class="chart-empty">No data to chart.</p>';
    }
    const size = opts.size || 180;
    const r = size / 2 - 6;
    const cx = size / 2;
    const cy = size / 2;
    const stroke = opts.thickness || 26;
    const circumference = 2 * Math.PI * r;
    let offset = 0;
    const segments = rows.map((d, i) => {
      const frac = Number(d.value) / total;
      const dash = frac * circumference;
      const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${CHART_COLORS[i % CHART_COLORS.length]}" stroke-width="${stroke}" stroke-dasharray="${dash} ${circumference - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 ${cx} ${cy})"></circle>`;
      offset += dash;
      return seg;
    }).join('');
    const legend = rows.map((d, i) =>
      `<div class="chart-legend-item"><span class="chart-swatch" style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></span>${escapeHtml(d.label)} <strong>${escapeHtml(d.value)}</strong></div>`
    ).join('');
    return `<div class="chart-donut-wrap">
      <svg viewBox="0 0 ${size} ${size}" class="chart-svg" width="${size}" height="${size}" role="img">
        ${segments}
        <text x="${cx}" y="${cy - 2}" class="chart-donut-total">${escapeHtml(total)}</text>
        <text x="${cx}" y="${cy + 16}" class="chart-donut-caption">${escapeHtml(opts.caption || 'Total')}</text>
      </svg>
      <div class="chart-legend">${legend}</div>
    </div>`;
  }

  const chart = { bar: barChartSvg, donut: donutChartSvg, colors: CHART_COLORS };

  // ---------------------------------------------------------------------------
  // Table pager — a page-size selector (50/100/200) + Prev/Next inserted above
  // a table, for offset-based server pagination.
  //   const pager = createPager('members-grid-body', () => load(), { initialSize: 50 });
  //   ... fetch `?limit=${pager.limit}&offset=${pager.offset}` ... pager.setCount(rows.length)
  // ---------------------------------------------------------------------------
  function createPager(tbodyId, onChange, options) {
    const opts = options || {};
    const tbody = document.getElementById(tbodyId);
    if (!tbody) {
      return { limit: opts.initialSize || 50, offset: 0, reset() {}, setCount() {}, params() { return `limit=${opts.initialSize || 50}&offset=0`; } };
    }
    const wrap = tbody.closest('.table-wrap') || tbody.closest('table');
    const sizes = opts.sizes || [50, 100, 200];
    let size = opts.initialSize || sizes[0];
    let offset = 0;
    let count = 0;

    const bar = document.createElement('div');
    bar.className = 'table-pager';
    bar.innerHTML = `
      <label class="table-pager-size">Show
        <select class="auth-input">${sizes.map((s) => `<option value="${s}">${s}</option>`).join('')}</select>
        per page
      </label>
      <span class="table-pager-label" data-pager-label>—</span>
      <button class="ghost-btn" type="button" data-pager-prev disabled>‹ Prev</button>
      <button class="ghost-btn" type="button" data-pager-next disabled>Next ›</button>`;
    wrap.parentNode.insertBefore(bar, wrap);

    const select = bar.querySelector('select');
    const label = bar.querySelector('[data-pager-label]');
    const prevBtn = bar.querySelector('[data-pager-prev]');
    const nextBtn = bar.querySelector('[data-pager-next]');
    select.value = String(size);

    function update() {
      prevBtn.disabled = offset === 0;
      nextBtn.disabled = count < size; // a short page means there's no next
      label.textContent = count ? `Showing ${offset + 1}–${offset + count}` : 'No records';
    }
    select.addEventListener('change', () => { size = Number(select.value); offset = 0; if (onChange) onChange(); });
    prevBtn.addEventListener('click', () => { offset = Math.max(0, offset - size); if (onChange) onChange(); });
    nextBtn.addEventListener('click', () => { offset += size; if (onChange) onChange(); });
    update();

    return {
      get limit() { return size; },
      get offset() { return offset; },
      params() { return `limit=${size}&offset=${offset}`; },
      reset() { offset = 0; },
      setCount(n) { count = Number(n) || 0; update(); },
      element: bar,
    };
  }

  function rowLink(href, content) {
    return `<a class="table-row-link" href="${href}">${content}</a>`;
  }

  function renderEmptyRow(columns, message) {
    return `<tr><td colspan="${columns}">${message}</td></tr>`;
  }

  // Shared print-preview window used by every "Print" button across the app.
  // It opens a clean, formatted preview in a new window with a Print / Close
  // toolbar and does NOT auto-print — the user reviews the output first, then
  // clicks Print. Pass either `sourceEl` (an element or selector whose display
  // content is cloned, with interactive controls stripped) or a ready `html`
  // string. `styles` appends extra CSS; set `brandHeader:false` for content that
  // already includes its own letterhead (e.g. certificates, the SOA sheet).
  function openPrintPreview(options) {
    const opts = options || {};
    const title = opts.title || 'Print Preview';
    const subtitle = opts.subtitle || '';
    const brandHeader = opts.brandHeader !== false;

    let contentHtml = opts.html;
    if (contentHtml == null && opts.sourceEl) {
      const src = typeof opts.sourceEl === 'string' ? qs(opts.sourceEl) : opts.sourceEl;
      if (!src) {
        toast('There is nothing to print yet — load a record first.', { type: 'error' });
        return null;
      }
      const clone = src.cloneNode(true);
      // Drop interactive/edit chrome (edit forms, buttons, inputs, pickers) so the
      // preview shows only the printable display content.
      clone.querySelectorAll('form, button, input, select, textarea, .auth-actions, .picker-input-row, .picker-browse, [data-panel-state], [hidden]')
        .forEach((node) => node.remove());
      contentHtml = clone.innerHTML;
    }
    if (contentHtml == null) {
      contentHtml = '';
    }

    const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const stamp = (() => {
      try { return new Date().toLocaleString(); } catch (_) { return ''; }
    })();

    const head = brandHeader
      ? `<div class="pp-head">
           <div class="pp-brand">MATA MEMORIAL CHAPEL</div>
           <h1>${esc(title)}</h1>
           ${subtitle ? `<p>${esc(subtitle)}</p>` : ''}
           <p class="pp-stamp">Generated ${esc(stamp)}</p>
         </div>`
      : '';

    const doc = `<!doctype html><html><head><meta charset="utf-8" /><title>${esc(title)}</title>
      <style>
        @page { margin: 16mm; }
        * { box-sizing: border-box; }
        body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; margin: 0; background: #f1f5f9; }
        .pp-toolbar { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; justify-content: space-between;
          gap: 1rem; background: #0f4c81; color: #fff; padding: 10px 16px; }
        .pp-toolbar strong { font-size: 14px; flex: 1 1 auto; min-width: 0; line-height: 1.35; }
        .pp-toolbar .pp-actions { display: inline-flex; align-items: center; gap: .5rem; flex: 0 0 auto; }
        .pp-toolbar button { font: inherit; display: inline-flex; align-items: center; gap: .4rem;
          border: 0; border-radius: 8px; padding: 8px 18px; cursor: pointer; white-space: nowrap; line-height: 1;
          transition: filter .15s ease, background .15s ease; }
        .pp-toolbar button:hover { filter: brightness(1.06); }
        .pp-print { background: #22c55e; color: #06281a; font-weight: 700; }
        .pp-close { background: rgba(255,255,255,.18); color: #fff; }
        .pp-doc { background: #fff; max-width: 1000px; margin: 20px auto; padding: 32px 36px; box-shadow: 0 8px 30px rgba(2,6,23,.12); }
        .pp-head { border-bottom: 3px double #0f4c81; padding-bottom: 10px; margin-bottom: 18px; }
        .pp-brand { color: #0f4c81; font-weight: 800; letter-spacing: 1px; font-size: 14px; }
        .pp-head h1 { margin: 2px 0 0; font-size: 20px; color: #0f172a; }
        .pp-head p { margin: 2px 0 0; color: #475569; font-size: 12.5px; }
        .pp-stamp { color: #94a3b8 !important; }
        table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin: 8px 0; }
        th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
        th { background: #e2e8f0; }
        .table-wrap { overflow: visible !important; }
        .field-list { margin: 6px 0; }
        .field-row { display: flex; justify-content: space-between; gap: 18px; padding: 5px 0; border-bottom: 1px solid #eef2f7; font-size: 13px; }
        .field-row span { color: #475569; }
        .detail-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
        .avatar { display: none; }
        h1, h2, h3 { color: #0f172a; }
        .panel-header h3 { font-size: 15px; margin: 12px 0 2px; }
        .panel-header p { color: #64748b; font-size: 12px; margin: 0 0 6px; }
        .assign-status-tag { display: inline-block; padding: 2px 10px; border-radius: 999px; border: 1px solid #cbd5e1; font-size: 12px; }
        ${opts.styles || ''}
        @media print {
          body { background: #fff; }
          .pp-toolbar { display: none !important; }
          .pp-doc { box-shadow: none; margin: 0; max-width: none; padding: 0; }
        }
      </style></head>
      <body>
        <div class="pp-toolbar">
          <strong>Print Preview — ${esc(title)}</strong>
          <span class="pp-actions">
            <button class="pp-print" type="button">🖨 Print</button>
            <button class="pp-close" type="button">Close</button>
          </span>
        </div>
        <div class="pp-doc">
          ${head}
          ${contentHtml}
        </div>
      </body></html>`;

    // On Android the app runs inside a WebView, where a script may not close a
    // window it did not itself create — window.close() is simply ignored, so the
    // preview's Close button did nothing and left the user stranded with no way
    // back to the page. Render the preview as an in-page overlay there instead:
    // its Close button is ours, so closing always works. Desktop keeps the real
    // popup window, which prints properly.
    if (!IS_NATIVE) {
      const win = window.open('', '_blank');
      if (win) {
        win.document.open();
        win.document.write(doc);
        win.document.close();
        // Attach the toolbar handlers from here (the trusted 'self' script) rather
        // than inline onclick attributes, which a strict script-src CSP would block.
        try {
          const printBtn = win.document.querySelector('.pp-print');
          const closeBtn = win.document.querySelector('.pp-close');
          if (printBtn) printBtn.addEventListener('click', () => { win.focus(); win.print(); });
          if (closeBtn) closeBtn.addEventListener('click', () => win.close());
        } catch (_) { /* cross-window quirks — buttons still render, Ctrl+P works */ }
        return win;
      }
    }
    return renderPrintOverlay(title, doc);
  }

  // Full-screen in-page print preview. The document is dropped into an iframe so
  // its stylesheet (which restyles bare `table`, `body`, `.field-row` …) cannot
  // leak out and repaint the app behind it.
  function renderPrintOverlay(title, doc) {
    const existing = qs('.pp-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'pp-overlay';
    overlay.innerHTML = `
      <div class="pp-overlay-bar">
        <strong>Print Preview — ${escapeHtml(title)}</strong>
        <span class="pp-overlay-actions">
          <button class="pp-overlay-print" type="button">Print</button>
          <button class="pp-overlay-close" type="button">Close</button>
        </span>
      </div>
      <iframe class="pp-overlay-frame" title="Print preview"></iframe>`;
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    // The iframe carries the preview's own toolbar; hide it so the only Print and
    // Close controls are the overlay's, which we know respond.
    const frame = qs('.pp-overlay-frame', overlay);
    frame.srcdoc = doc.replace('</style>', '.pp-toolbar{display:none !important;}</style>');

    function close() {
      overlay.remove();
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
    }
    function onKey(event) { if (event.key === 'Escape') close(); }

    qs('.pp-overlay-close', overlay).addEventListener('click', close);
    document.addEventListener('keydown', onKey);

    qs('.pp-overlay-print', overlay).addEventListener('click', () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (_) {
        toast('Printing is not available on this device — use Export CSV instead.', { type: 'error' });
      }
    });

    return overlay;
  }

  // ---------------------------------------------------------------------------
  // Signature pad — freehand capture on a <canvas>, used where someone has to sign
  // on the spot (e.g. a member acknowledging a payment to a collector). Works with
  // mouse, touch and stylus via Pointer Events.
  // ---------------------------------------------------------------------------
  function createSignaturePad(canvas) {
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    let drawing = false;
    let dirty = false;

    // Back the canvas with the device pixel ratio so the ink isn't blurry, and
    // re-apply on resize since a CSS-sized canvas resets its bitmap.
    function fit() {
      const ratio = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const data = dirty ? canvas.toDataURL('image/png') : null;
      canvas.width = Math.round(rect.width * ratio);
      canvas.height = Math.round(rect.height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#0f172a';
      if (data) {
        const img = new Image();
        img.onload = () => ctx.drawImage(img, 0, 0, rect.width, rect.height);
        img.src = data;
      }
    }

    function pointAt(event) {
      const rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    canvas.addEventListener('pointerdown', (event) => {
      if (canvas.dataset.readonly === '1') return;
      drawing = true;
      dirty = true;
      canvas.setPointerCapture(event.pointerId);
      const p = pointAt(event);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      event.preventDefault();
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!drawing) return;
      const p = pointAt(event);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      event.preventDefault();
    });
    const stop = (event) => {
      if (!drawing) return;
      drawing = false;
      try { canvas.releasePointerCapture(event.pointerId); } catch (_) { /* already released */ }
    };
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('pointerleave', stop);
    window.addEventListener('resize', fit);
    fit();

    return {
      isEmpty: () => !dirty,
      clear() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        dirty = false;
        canvas.dataset.readonly = '';
      },
      // Null when nothing was drawn, so callers can require a real signature.
      toDataUrl: () => (dirty ? canvas.toDataURL('image/png') : null),
      // Render a stored signature back into the pad (locked — a record of what
      // was signed, not a new capture).
      load(dataUrl) {
        this.clear();
        if (!dataUrl) return;
        const rect = canvas.getBoundingClientRect();
        const img = new Image();
        img.onload = () => {
          ctx.drawImage(img, 0, 0, rect.width, rect.height);
          dirty = true;
          canvas.dataset.readonly = '1';
        };
        img.src = dataUrl;
      },
      refit: fit,
    };
  }

  // ---------------------------------------------------------------------------
  // Certificate of Full Payment -- the printed document, shared by the
  // collections screen and the member record so both issue the same thing.
  // ---------------------------------------------------------------------------
  // The print preview opens as about:blank, so relative asset paths do not
  // resolve there -- the logo has to travel inline as a data URL.
  let logoDataUrlCache = null;

  async function logoDataUrl() {
    if (logoDataUrlCache !== null) return logoDataUrlCache;
    try {
      const response = await fetch('../assets/img/mata.png');
      const blob = await response.blob();
      logoDataUrlCache = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('logo unreadable'));
        reader.readAsDataURL(blob);
      });
    } catch (error) {
      console.warn('Certificate logo unavailable, printing without it:', error);
      logoDataUrlCache = '';
    }
    return logoDataUrlCache;
  }

  // One corner of the gold filigree frame, drawn once and mirrored into the
  // other three corners so the border matches the printed certificate. Built
  // symmetrically about the 45-degree diagonal so all four corners read alike.
  const CORNER_SVG = `
    <svg class="cert-corner" viewBox="0 0 200 200" aria-hidden="true">
      <!-- Vines: thin stems that sweep the corner and throw off tendrils. -->
      <g fill="none" stroke="#D9A521" stroke-width="5" stroke-linecap="round">
        <path d="M18 186C18 92 92 18 186 18"/>
        <path d="M54 186C54 114 114 54 186 54"/>
      </g>
      <g fill="none" stroke="#D9A521" stroke-width="3.4" stroke-linecap="round">
        <path d="M31 96c15 3 26 14 29 29"/>
        <path d="M96 31c3 15 14 26 29 29"/>
        <path d="M24 140c12 5 20 15 22 28"/>
        <path d="M140 24c5 12 15 20 28 22"/>
        <path d="M64 88c8 5 13 13 14 23"/>
        <path d="M88 64c5 8 13 13 23 14"/>
        <path d="M40 74c11 1 19 9 21 20"/>
        <path d="M74 40c1 11 9 19 20 21"/>
      </g>
      <g fill="#D9A521">
        <!-- Leaves on the outer vine, turned to face the page edge. -->
        <path d="M0 0C10-9 28-9 38 0C28 9 10 9 0 0Z" transform="translate(20,152) rotate(196)"/>
        <path d="M0 0C10-9 28-9 38 0C28 9 10 9 0 0Z" transform="translate(152,20) rotate(286)"/>
        <path d="M0 0C9-8 25-8 34 0C25 8 9 8 0 0Z" transform="translate(29,110) rotate(212)"/>
        <path d="M0 0C9-8 25-8 34 0C25 8 9 8 0 0Z" transform="translate(110,29) rotate(302)"/>
        <path d="M0 0C8-7 22-7 30 0C22 7 8 7 0 0Z" transform="translate(54,70) rotate(232)"/>
        <path d="M0 0C8-7 22-7 30 0C22 7 8 7 0 0Z" transform="translate(70,54) rotate(322)"/>
        <path d="M0 0C8-7 21-7 29 0C21 7 8 7 0 0Z" transform="translate(20,178) rotate(180)"/>
        <path d="M0 0C8-7 21-7 29 0C21 7 8 7 0 0Z" transform="translate(178,20) rotate(270)"/>
        <!-- Leaves on the inner vine, turned back toward the centre. -->
        <path d="M0 0C8-7 21-7 29 0C21 7 8 7 0 0Z" transform="translate(60,142) rotate(28)"/>
        <path d="M0 0C8-7 21-7 29 0C21 7 8 7 0 0Z" transform="translate(142,60) rotate(118)"/>
        <path d="M0 0C7-6 18-6 25 0C18 6 7 6 0 0Z" transform="translate(74,106) rotate(46)"/>
        <path d="M0 0C7-6 18-6 25 0C18 6 7 6 0 0Z" transform="translate(106,74) rotate(136)"/>
        <path d="M0 0C6-5 16-5 22 0C16 5 6 5 0 0Z" transform="translate(58,120) rotate(64)"/>
        <path d="M0 0C6-5 16-5 22 0C16 5 6 5 0 0Z" transform="translate(120,58) rotate(154)"/>

        <!-- Bloom on the diagonal: six petals round a seed, the corner's anchor. -->
        <g transform="translate(46,46)">
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(60)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(120)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(180)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(240)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(300)"/>
          <circle r="4.5" fill="#fff" stroke="#D9A521" stroke-width="2.5"/>
        </g>

        <!-- Smaller blooms further along each vine. -->
        <g transform="translate(60,152) scale(0.62)">
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(72)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(144)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(216)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(288)"/>
          <circle r="5" fill="#fff" stroke="#D9A521" stroke-width="3.5"/>
        </g>
        <g transform="translate(152,60) scale(0.62)">
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(72)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(144)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(216)"/>
          <path d="M0 0C-6-8-6-17 0-23C6-17 6-8 0 0Z" transform="rotate(288)"/>
          <circle r="5" fill="#fff" stroke="#D9A521" stroke-width="3.5"/>
        </g>

        <!-- Buds closing the tendrils. -->
        <circle cx="60" cy="125" r="4"/>
        <circle cx="125" cy="60" r="4"/>
        <circle cx="46" cy="168" r="3.5"/>
        <circle cx="168" cy="46" r="3.5"/>
        <circle cx="78" cy="111" r="3"/>
        <circle cx="111" cy="78" r="3"/>
      </g>
    </svg>`;

  function certificateHTML(cert, logo, issuedOn) {
    const name = (cert.member_name || `Member ${cert.member_id}`).toUpperCase();
    const service = cert.package_name || 'N/A';
    const amount = formatMoney(cert.total_paid);
    const day = issuedOn.getDate();
    const monthYear = issuedOn.toLocaleDateString('en-PH', { month: 'short', year: 'numeric' });
    const mark = logo
      ? `<img class="cert-logo" src="${logo}" alt="Mata Memorial Chapel" />`
      : '';

    return `
      <div class="cert-sheet">
        <div class="cert-frame">
          <span class="corner tl">${CORNER_SVG}</span>
          <span class="corner tr">${CORNER_SVG}</span>
          <span class="corner bl">${CORNER_SVG}</span>
          <span class="corner br">${CORNER_SVG}</span>

          <div class="cert-body">
            ${mark}
            <div class="cert-org">MAR MATA FUNERAL LAYAWAY &amp; SERVICES</div>
            <div class="cert-addr">480 R. Calo St. Brgy. Humabon, Butuan City</div>
            <div class="cert-addr">Contact no# 815-50-16 / 09502808158</div>

            <div class="rule"></div>
            <h1 class="cert-title">Certificate of Full Payment</h1>
            <div class="rule"></div>

            <div class="awarded">This Certificate is awarded to</div>
            <div class="cert-name">${escapeHtml(name)}</div>

            <p class="cert-text">
              <span class="gold">For having completed the payment of his/her memberships contributions as a member of</span>
              <strong>MARMATA FUNERAL Lay Away and Services</strong>
              <span class="gold">program issued this</span>
              <strong>${day} day of ${escapeHtml(monthYear)}</strong>
              <span class="gold">at Butuan City Philippines</span>
            </p>

            <div class="cert-line"><strong>Type of Service :</strong> ${escapeHtml(service)}</div>
            <div class="cert-line"><strong>Amount :</strong> Php ${amount}</div>

            <div class="cert-sign">
              <div class="sign-name">Marietto Kingsley D Mata</div>
              <div class="sign-role">Proprietor</div>
            </div>

            <div class="cert-no">Certificate No. ${escapeHtml(cert.cert_no)}</div>
          </div>
        </div>
      </div>`;
  }

  const CERT_STYLES = `
    /* Printed on 8 x 4.5 inch landscape stock. Every size below is tuned to
       that sheet -- 768 x 432 CSS pixels -- so the whole certificate lands on
       one card with no second page and no scaling by the print dialog. */
    @page { size: 8in 4.5in; margin: 0; }
    body { background: #fff; }
    .pp-body { background: #fff; }
    .pp-doc { max-width: none; padding: 0; background: transparent; box-shadow: none; }
    .cert-sheet {
      width: 8in;
      height: 4.5in;
      padding: 0.09in;
      margin: 0 auto;
      background: #fff;
      overflow: hidden;
    }
    .cert-frame {
      position: relative;
      height: 100%;
      border: 5px solid #D9A521;
      outline: 1.5px solid #D9A521;
      outline-offset: 3px;
      padding: 10px 30px 12px;
      background: #fff;
    }
    /* Inner hairline, the second rule of the double frame. */
    .cert-frame::after {
      content: '';
      position: absolute;
      inset: 7px;
      border: 1.2px solid #D9A521;
      pointer-events: none;
    }
    .corner { position: absolute; width: 76px; height: 76px; line-height: 0; }
    .corner .cert-corner { width: 76px; height: 76px; display: block; }
    .corner.tl { top: 4px; left: 4px; }
    .corner.tr { top: 4px; right: 4px; transform: scaleX(-1); }
    .corner.bl { bottom: 4px; left: 4px; transform: scaleY(-1); }
    .corner.br { bottom: 4px; right: 4px; transform: scale(-1, -1); }

    .cert-body { position: relative; text-align: center; z-index: 1; }
    /* In the flow at the foot of the certificate, centred and clear of the
       corner flourishes. The printed original carries no number; this is for
       the office's own audit trail. */
    .cert-no { margin-top: 7px; font-size: 7px; color: #a3946f; letter-spacing: 0.3px; }
    .cert-logo { height: 42px; width: auto; object-fit: contain; margin-bottom: 2px; }
    .cert-org { color: #D9A521; font-size: 17px; font-weight: 800; letter-spacing: 0.4px; }
    .cert-addr { color: #D9A521; font-size: 9px; margin-top: 1px; }
    .rule { height: 1.2px; background: #D9A521; margin: 8px auto; width: 76%; }
    .cert-title {
      font-family: 'Segoe Script', 'Brush Script MT', 'Lucida Handwriting', 'Apple Chancery', cursive;
      font-size: 22px; font-weight: 600; color: #14110c; margin: 4px 0; letter-spacing: 0.4px;
    }
    .awarded { color: #8a8a8a; font-size: 10px; margin-top: 10px; }
    .cert-name {
      font-size: 23px; font-weight: 800; color: #0f172a; letter-spacing: 0.8px;
      margin: 3px auto 0; padding-bottom: 4px; width: 68%;
      border-bottom: 1.2px solid #D9A521;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .cert-text { font-size: 9.5px; line-height: 1.55; margin: 10px auto 10px; width: 92%; }
    .cert-text .gold { color: #C79A2E; }
    .cert-text strong { color: #0f172a; }
    .cert-line { font-size: 10.5px; margin-top: 2px; }
    .cert-sign { margin-top: 20px; display: inline-block; text-align: center; }
    .sign-name { font-weight: 700; font-size: 10.5px; border-bottom: 1px solid #0f172a; padding: 0 8px 2px; }
    .sign-role { font-size: 9px; margin-top: 1px; }`;


  // Issue and open the certificate for an already-issued cert payload.
  function openFullPaymentCertificate(cert) {
    return logoDataUrl().then((logo) => {
      const issuedOn = cert.dissued ? new Date(`${cert.dissued}T00:00:00`) : new Date();
      return openPrintPreview({
        title: `Certificate of Full Payment \u2014 ${cert.member_name || cert.member_id}`,
        brandHeader: false,
        styles: CERT_STYLES,
        html: certificateHTML(cert, logo, issuedOn),
      });
    });
  }

  window.Marmata = {
    API_BASE_URL,
    qs,
    qsa,
    getMemberId,
    fetchJson,
    showLoader: beginLoading,
    hideLoader: endLoading,
    formatMoney,
    formatDate,
    joinName,
    initialsFromName,
    setText,
    setHTML,
    setPanelState,
    setSummaryValue,
    setFieldValue,
    setFieldValues,
    highlightActiveView,
    wireMenuToggle,
    wirePageTransitions,
    wireActivityFeed,
    deviceNotify,
    timeAgo,
    roleLabel,
    rowLink,
    renderEmptyRow,
    openPrintPreview,
    openFullPaymentCertificate,
    saveSession,
    getSession,
    clearSession,
    wirePasswordToggles,
    logout,
    wireAuthChrome,
    can,
    canDelete,
    canEditRecords,
    applyPermissionGuards,
    guardDestructiveControls,
    modal,
    toast,
    exportCsv,
    tableToRows,
    chart,
    picker,
    pickMember,
    pickEmployee,
    wirePicker,
    createPager,
    createSignaturePad,
  };

  // Employees on the shared default password are forced to set their own before
  // using the system (non-dismissible modal on any internal page).
  function enforceEmployeePasswordChange() {
    const session = getSession();
    if (!session || session.kind !== 'employee' || !session.mustChangePassword) {
      return;
    }
    const entry = openModal({
      title: 'Change your password',
      dismissible: false,
      bodyHTML: `
        <p class="modal-message">For security, you must replace the shared default password with your own before continuing.</p>
        <div class="auth-field"><label for="ecpCur">Current password</label><input class="auth-input" id="ecpCur" type="password" autocomplete="current-password" placeholder="Your current password" /></div>
        <div class="auth-field"><label for="ecpNew">New password</label><input class="auth-input" id="ecpNew" type="password" autocomplete="new-password" placeholder="At least 6 characters" /></div>
        <div class="auth-field"><label for="ecpConfirm">Confirm new password</label><input class="auth-input" id="ecpConfirm" type="password" autocomplete="new-password" placeholder="Re-type new password" /></div>
        <p class="auth-help" id="ecpFeedback"></p>`,
      actions: [{
        label: 'Save password', variant: 'primary', closeOnClick: false,
        onClick: async () => {
          const cur = qs('#ecpCur')?.value || '';
          const nw = qs('#ecpNew')?.value || '';
          const cf = qs('#ecpConfirm')?.value || '';
          const fb = qs('#ecpFeedback');
          const fail = (m) => { if (fb) { fb.textContent = m; fb.style.color = 'var(--shell-danger)'; } };
          if (nw.length < 6) { fail('New password must be at least 6 characters.'); return; }
          if (nw !== cf) { fail('New password and confirmation do not match.'); return; }
          try {
            await fetchJson('/api/account/change-password', { method: 'POST', body: JSON.stringify({ current_password: cur, new_password: nw }) });
            const s = getSession(); if (s) { s.mustChangePassword = false; saveSession(s); }
            entry.close(true);
          } catch (error) {
            fail(String(error && error.message).includes('400') ? 'Current password is incorrect (or the new one is too short).' : 'Could not change the password.');
          }
        },
      }],
    });
  }

  // ---- Show/hide password ---------------------------------------------------
  // Lets someone re-read what they typed before submitting. Delegated from the
  // document so it also covers fields rendered later into modals, and driven by
  // a listener rather than an inline handler because the pages run under
  // script-src 'self'.
  const EYE_SHOW = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_HIDE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-6.5 0-10-8-10-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

  function setPasswordToggleState(button, input) {
    const shown = input.type === 'text';
    button.innerHTML = shown ? EYE_HIDE : EYE_SHOW;
    button.setAttribute('aria-pressed', shown ? 'true' : 'false');
    button.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
    button.setAttribute('title', shown ? 'Hide password' : 'Show password');
  }

  function wirePasswordToggles(scope) {
    const root = scope || document;
    // Auto-attach to any bare password field — login, change password, set
    // password, and anything added later — so the markup is not repeated in
    // every form and none of them get missed.
    qsa('input[type="password"]', root).forEach((input) => {
      if (!input.id || input.closest('.auth-password')) {
        return;
      }
      const wrap = document.createElement('div');
      wrap.className = 'auth-password';
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'auth-password-toggle';
      button.setAttribute('data-password-toggle', input.id);
      wrap.appendChild(button);
    });
    qsa('[data-password-toggle]', root).forEach((button) => {
      const input = document.getElementById(button.getAttribute('data-password-toggle'));
      if (input) setPasswordToggleState(button, input);
    });
  }

  document.addEventListener('click', (event) => {
    // The click usually lands on the inner <svg>/<path>, so walk up from there.
    const target = event.target;
    const button = target && typeof target.closest === 'function'
      ? target.closest('[data-password-toggle]')
      : null;
    if (!button) return;
    const input = document.getElementById(button.getAttribute('data-password-toggle'));
    if (!input) return;
    event.preventDefault();
    // Preserve the caret so revealing mid-typing does not jump to the end.
    const start = input.selectionStart;
    const end = input.selectionEnd;
    input.type = input.type === 'password' ? 'text' : 'password';
    setPasswordToggleState(button, input);
    input.focus();
    try {
      if (start !== null && end !== null) input.setSelectionRange(start, end);
    } catch (error) {
      /* some input types reject setSelectionRange; harmless */
    }
  });

  // Enforce authentication on internal views as soon as the shell loads.
  function bootChrome() {
    wireAuthChrome();
    wirePageTransitions();
    wireActivityFeed();
    wireStaffNotifications();
    enforceEmployeePasswordChange();
    wirePasswordToggles();

    // Change-password / set-password forms are rendered into modals long after
    // load, so watch for password fields appearing and wire them then. Cheaper
    // and less brittle than remembering to call this at every call site.
    guardDestructiveControls();

    if (typeof MutationObserver === 'function' && document.body) {
      new MutationObserver((records) => {
        const added = records.some((r) => Array.from(r.addedNodes).some(
          (n) => n.nodeType === 1
            && (n.matches?.('input[type="password"]') || n.querySelector?.('input[type="password"]'))
        ));
        if (added) wirePasswordToggles(document);

        // Table rows and modals render long after load, so re-run the role
        // guard whenever new elements appear rather than at every render site.
        const addedElements = records.some((r) => Array.from(r.addedNodes).some((n) => n.nodeType === 1));
        if (addedElements) guardDestructiveControls(document);
      }).observe(document.body, { childList: true, subtree: true });
    }
  }
  if (document.body) {
    bootChrome();
  } else {
    document.addEventListener('DOMContentLoaded', bootChrome);
  }
})();
