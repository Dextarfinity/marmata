(function () {
  // ===========================================================================
  // Backend address.
  //   • Desktop / browser: the backend runs on the same machine -> localhost.
  //   • MOBILE (Android): the phone is NOT the server, so localhost won't work.
  //     Set MOBILE_API_BASE_URL to your backend PC's LAN address, e.g.
  //     'http://192.168.1.20:8000', then run `npm run android:sync` and rebuild.
  //     (Find the IP with `ipconfig` on the PC; both devices must share Wi-Fi,
  //      and the backend must run with --host 0.0.0.0 with port 8000 allowed
  //      through the firewall.)
  // ===========================================================================
  const MOBILE_API_BASE_URL = 'http://192.168.0.101:8000'; // this PC's LAN IP (from ipconfig); update if it changes

  const IS_NATIVE = !!(window.Capacitor
    && (typeof window.Capacitor.isNativePlatform === 'function'
      ? window.Capacitor.isNativePlatform()
      : window.Capacitor.platform && window.Capacitor.platform !== 'web'));

  const API_BASE_URL = (
    window.MARMATA_API_BASE_URL
    || (IS_NATIVE && MOBILE_API_BASE_URL)
    || 'http://127.0.0.1:8000'
  ).replace(/\/$/, '');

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
        throw new Error(`Request failed: ${response.status}`);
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
    function webSupported() {
      return typeof window.Notification === 'function';
    }
    function isSupported() {
      return !!capPlugin() || webSupported();
    }
    async function ensurePermission() {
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
      if (capPlugin()) return 'capacitor';
      if (webSupported()) return Notification.permission;
      return 'unsupported';
    }
    async function send(title, body, opts) {
      const options = opts || {};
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
    bell.innerHTML = '<span class="activity-bell-glyph" aria-hidden="true">🔔</span><span class="activity-badge" data-activity-badge hidden></span>';
    actions.insertBefore(bell, actions.firstChild);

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
        const title = others.length === 1 ? 'MARMATA — New activity' : `MARMATA — ${others.length} new activities`;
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
    document.addEventListener('click', (event) => {
      if (!panel.hasAttribute('hidden') && !panel.contains(event.target) && !event.target.closest('[data-activity-bell]')) {
        closePanel();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !panel.hasAttribute('hidden')) closePanel();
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
    bell.innerHTML = '<span class="activity-bell-glyph" aria-hidden="true">🔔</span><span class="activity-badge" data-activity-badge hidden></span>';
    actions.insertBefore(bell, actions.firstChild);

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
        const title = fresh.length === 1 ? 'MARMATA — Notification' : `MARMATA — ${fresh.length} new notifications`;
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
    document.addEventListener('click', (event) => {
      if (!panel.hasAttribute('hidden') && !panel.contains(event.target) && !event.target.closest('[data-activity-bell]')) {
        closePanel();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !panel.hasAttribute('hidden')) closePanel();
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

  // Which views each role may open (page-level access control).
  const ROLE_VIEWS = {
    admin: ['dashboard', 'members', 'beneficiaries', 'collections', 'claims', 'packages', 'package-requests', 'assignments', 'employees', 'po', 'master-data', 'pds', 'member-portal'],
    employee: ['dashboard', 'members', 'beneficiaries', 'collections', 'claims', 'packages', 'package-requests', 'assignments', 'po', 'pds'],
    agent: ['dashboard', 'members', 'collections', 'claims', 'packages', 'package-requests', 'pds'],
    collector: ['dashboard', 'members', 'beneficiaries', 'collections', 'claims', 'packages', 'pds'],
    member: ['member-portal'],
  };
  // Where each role lands / gets sent when it hits a page it may not open.
  const ROLE_HOME = { admin: 'dashboard.html', employee: 'dashboard.html', agent: 'dashboard.html', collector: 'dashboard.html', member: 'member-portal.html' };

  function sessionRole(session) {
    if (!session) return null;
    if (session.role) return session.role;
    // Back-compat for sessions saved before roles existed.
    return session.kind === 'member' ? 'member' : (session.isAdmin ? 'admin' : 'employee');
  }

  // Standardized role titles used across the UI.
  const ROLE_TITLES = { admin: 'Admin', employee: 'Regular Employee', agent: 'Agent', collector: 'Collector', member: 'Member' };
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
  }

  function logout() {
    clearSession();
    window.location.href = 'landing.html';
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

    const identity = document.createElement('span');
    identity.className = 'status-pill';
    identity.dataset.state = 'ready';
    const roleTitle = roleLabel(role);
    // Show the standardized role, plus the specific position when it adds detail.
    const label = session.position && session.position !== roleTitle
      ? `${roleTitle} · ${session.position}`
      : roleTitle;
    identity.textContent = `${session.name || 'Signed in'} · ${label}`;

    const logoutButton = document.createElement('button');
    logoutButton.className = 'ghost-btn';
    logoutButton.type = 'button';
    logoutButton.textContent = 'Logout';
    logoutButton.addEventListener('click', logout);

    actions.appendChild(identity);
    actions.appendChild(logoutButton);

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

  const modal = {
    open: openModal,
    confirm: confirmModal,
    alert: alertModal,
    detail: detailModal,
    panel: panelModal,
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
    const width = opts.width || 460;
    const rowH = opts.rowHeight || 34;
    const labelW = opts.labelWidth || 150;
    const height = rows.length * rowH + 10;
    const max = Math.max(...rows.map((d) => Number(d.value) || 0), 1);
    const barMax = width - labelW - 60;

    const bars = rows.map((d, i) => {
      const value = Number(d.value) || 0;
      const w = Math.max((value / max) * barMax, 1);
      const y = i * rowH + 8;
      const color = CHART_COLORS[i % CHART_COLORS.length];
      const label = escapeHtml(String(d.label).length > 22 ? `${String(d.label).slice(0, 21)}…` : d.label);
      return `<text x="0" y="${y + 15}" class="chart-label">${label}</text>` +
        `<rect x="${labelW}" y="${y + 3}" width="${w}" height="${rowH - 12}" rx="5" fill="${color}"></rect>` +
        `<text x="${labelW + w + 6}" y="${y + 15}" class="chart-value">${escapeHtml(opts.format ? opts.format(value) : value)}</text>`;
    }).join('');

    return `<svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" preserveAspectRatio="xMinYMin meet">${bars}</svg>`;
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
           <div class="pp-brand">MAR MATA II FUNERAL LAY AWAY</div>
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
          gap: .75rem; background: #0f4c81; color: #fff; padding: 10px 16px; }
        .pp-toolbar strong { font-size: 14px; }
        .pp-toolbar button { font: inherit; border: 0; border-radius: 6px; padding: 7px 16px; cursor: pointer; }
        .pp-print { background: #22c55e; color: #06281a; font-weight: 700; }
        .pp-close { background: rgba(255,255,255,.18); color: #fff; margin-left: .5rem; }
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
          <span>
            <button class="pp-print" type="button">🖨 Print</button>
            <button class="pp-close" type="button">Close</button>
          </span>
        </div>
        <div class="pp-doc">
          ${head}
          ${contentHtml}
        </div>
      </body></html>`;

    const win = window.open('', '_blank');
    if (!win) {
      toast('Allow pop-ups for this site to open the print preview.', { type: 'error' });
      return null;
    }
    win.document.open();
    win.document.write(doc);
    win.document.close();
    // Attach the toolbar handlers from here (the trusted 'self' script) rather than
    // inline onclick attributes, which a strict script-src CSP would block.
    try {
      const printBtn = win.document.querySelector('.pp-print');
      const closeBtn = win.document.querySelector('.pp-close');
      if (printBtn) printBtn.addEventListener('click', () => { win.focus(); win.print(); });
      if (closeBtn) closeBtn.addEventListener('click', () => win.close());
    } catch (_) { /* cross-window quirks — buttons still render, browser print (Ctrl+P) works */ }
    return win;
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
    saveSession,
    getSession,
    clearSession,
    logout,
    wireAuthChrome,
    can,
    applyPermissionGuards,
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

  // Enforce authentication on internal views as soon as the shell loads.
  function bootChrome() {
    wireAuthChrome();
    wirePageTransitions();
    wireActivityFeed();
    wireStaffNotifications();
    enforceEmployeePasswordChange();
  }
  if (document.body) {
    bootChrome();
  } else {
    document.addEventListener('DOMContentLoaded', bootChrome);
  }
})();
