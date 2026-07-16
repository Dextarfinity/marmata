(function () {
  const { fetchJson, setSummaryValue, renderEmptyRow, modal, toast, roleLabel, getSession } = window.Marmata;

  const bodyEl = document.getElementById('user-access-body');
  const searchInput = document.getElementById('userAccessSearch');
  const feedbackEl = document.getElementById('userAccessFeedback');
  if (!bodyEl) return; // panel not on this page

  const session = getSession();
  const myId = session && session.id != null ? Number(session.id) : null;

  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function feedback(msg, isError) {
    if (feedbackEl) { feedbackEl.textContent = msg; feedbackEl.style.color = isError ? 'var(--shell-danger)' : ''; }
  }

  function statusTag(active) {
    return active
      ? '<span class="assign-status-tag" style="background:#dcfce7;color:#166534;">Enabled</span>'
      : '<span class="assign-status-tag" style="background:#fee2e2;color:#991b1b;">Disabled</span>';
  }

  async function loadSummary() {
    try {
      const s = await fetchJson('/api/admin/users/summary');
      setSummaryValue('ua_total', s.total ?? 0);
      setSummaryValue('ua_active', s.active ?? 0);
      setSummaryValue('ua_disabled', s.disabled ?? 0);
    } catch (error) { console.error(error); }
  }

  async function loadUsers() {
    const q = searchInput && searchInput.value.trim() ? `?q=${encodeURIComponent(searchInput.value.trim())}` : '';
    feedback('Loading user accounts...', false);
    try {
      const rows = await fetchJson(`/api/admin/users${q}`);
      window.__userAccessRows = rows;
      if (!rows.length) {
        bodyEl.innerHTML = renderEmptyRow(6, 'No user accounts match this search.');
      } else {
        bodyEl.innerHTML = rows.map((u) => {
          const isSelf = myId != null && Number(u.id) === myId;
          const action = isSelf
            ? '<span class="auth-help">(you)</span>'
            : (u.active
              ? `<button class="ghost-btn" type="button" data-user-toggle="${u.id}" data-active="1">Disable</button>`
              : `<button class="primary-btn" type="button" data-user-toggle="${u.id}" data-active="0">Enable</button>`);
          return `
            <tr>
              <td>${esc(u.username)}</td>
              <td>${esc((u.full_name || '').trim() || 'N/A')}</td>
              <td>${esc(u.position || 'N/A')}</td>
              <td>${esc(roleLabel ? roleLabel(u.role) : u.role)}</td>
              <td>${statusTag(u.active)}</td>
              <td><div class="member-row-actions">${action}</div></td>
            </tr>`;
        }).join('');
      }
      feedback(`${rows.length} user account${rows.length === 1 ? '' : 's'}.`, false);
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      bodyEl.innerHTML = renderEmptyRow(6, denied ? 'Admin access required.' : 'Unable to load user accounts.');
      feedback(denied ? 'Admin access required to manage user accounts.' : 'Failed to load user accounts.', true);
    }
  }

  async function toggleUser(row, enable) {
    const verb = enable ? 'enable' : 'disable';
    const confirmed = await modal.confirm({
      title: `${enable ? 'Enable' : 'Disable'} account`,
      message: enable
        ? `Re-enable ${row.username}'s account? They will be able to sign in again.`
        : `Disable ${row.username}'s account? They will be signed out immediately and blocked from logging in.`,
      confirmText: enable ? 'Enable' : 'Disable',
      danger: !enable,
    });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/admin/users/${encodeURIComponent(row.id)}/status`, {
        method: 'PUT',
        body: JSON.stringify({ active: enable }),
      });
      if (toast) toast(`${row.username} ${enable ? 'enabled' : 'disabled'}.`, { type: 'success' });
      await Promise.all([loadUsers(), loadSummary()]);
    } catch (error) {
      console.error(error);
      const msg = String(error && error.message);
      const detail = msg.includes('400') ? 'You cannot disable your own account.'
        : msg.includes('403') ? 'Admin access required.'
        : 'Could not update the account.';
      if (toast) toast(detail, { type: 'error' });
    }
  }

  bodyEl.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-user-toggle]');
    if (!btn) return;
    const rows = window.__userAccessRows || [];
    const row = rows.find((r) => String(r.id) === btn.dataset.userToggle);
    if (row) toggleUser(row, btn.dataset.active === '0');
  });

  document.getElementById('userAccessRefresh')?.addEventListener('click', () => { loadUsers(); loadSummary(); });
  let timer = null;
  searchInput?.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(loadUsers, 300); });

  loadSummary();
  loadUsers();
})();
