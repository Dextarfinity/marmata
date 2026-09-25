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
              ? `<button class="ghost-btn" type="button" data-user-toggle="${u.id}" data-active="1">Disable</button>
                 <button class="ghost-btn is-danger" type="button" data-user-delete="${u.id}">Delete</button>`
              : `<button class="primary-btn" type="button" data-user-toggle="${u.id}" data-active="0">Enable</button>
                 <button class="ghost-btn is-danger" type="button" data-user-delete="${u.id}">Delete</button>`);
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

  async function deleteUser(row) {
    const confirmed = await modal.confirm({
      title: 'Delete account permanently',
      message: `Permanently delete ${row.username}? This also removes their PDS and personal records, `
        + 'and cannot be undone. If they have recorded payments or recruited members, the delete will be '
        + 'refused — disable the account instead so the history stays intact.',
      confirmText: 'Delete permanently',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/employees/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
      if (toast) toast(`${row.username} deleted.`, { type: 'success' });
      await Promise.all([loadUsers(), loadSummary()]);
    } catch (error) {
      const msg = String(error && error.message);
      // 409 means the account still owns payments/members — say so plainly.
      if (msg.includes('409')) {
        modal.alert({
          title: 'Cannot delete this account',
          message: `${row.username} still has operational history (payments, members or records) attached. `
            + 'Deleting would break that history. Disable the account instead — they will be blocked from '
            + 'signing in while everything they recorded stays on file.',
        });
      } else if (toast) {
        toast(msg.includes('400') ? 'You cannot delete your own account.'
          : msg.includes('403') ? 'Admin access required.'
          : 'Could not delete the account.', { type: 'error' });
      }
    }
  }

  bodyEl.addEventListener('click', (event) => {
    const rows = window.__userAccessRows || [];
    const del = event.target.closest('[data-user-delete]');
    if (del) {
      const row = rows.find((r) => String(r.id) === del.dataset.userDelete);
      if (row) deleteUser(row);
      return;
    }
    const btn = event.target.closest('[data-user-toggle]');
    if (!btn) return;
    const row = rows.find((r) => String(r.id) === btn.dataset.userToggle);
    if (row) toggleUser(row, btn.dataset.active === '0');
  });

  // ---------------------------------------------------------------------------
  // Create account (admin only)
  //
  // Sign-in role is derived from the POSITION, not a free-standing role field:
  // "Sales Agent" -> agent, "Collector ..." -> collector, anything else ->
  // regular employee. The form therefore offers positions and states plainly
  // which role each one grants, so the admin is never guessing.
  // ---------------------------------------------------------------------------
  const NEW_ACCOUNT_FIELDS = [
    ['newAccFirstName', 'first_name'], ['newAccMiddleName', 'middle_name'],
    ['newAccLastName', 'last_name'], ['newAccSuffix', 'suffix'],
    ['newAccEmail', 'email'], ['newAccIdNumber', 'idnumber'],
  ];

  function roleForPosition(name) {
    const pos = String(name || '').trim().toLowerCase();
    if (pos === 'sales agent') return 'Agent — records members and payments';
    if (pos.startsWith('collector')) return 'Collector — records payments only';
    return 'Regular employee — full office access';
  }

  async function openCreateAccount() {
    let positions = [];
    let sections = [];
    try {
      [positions, sections] = await Promise.all([
        fetchJson('/api/positions'),
        fetchJson('/api/sections'),
      ]);
    } catch (error) {
      if (toast) toast('Could not load positions and branches.', { type: 'error' });
      return;
    }

    const posOptions = positions
      .map((p) => `<option value="${p.npost_id}">${esc(p.cpost_name)}</option>`).join('');
    const secOptions = ['<option value="">— none —</option>'].concat(
      sections.map((s) => `<option value="${s.nsection_id}">${esc(s.cbranch_name)}</option>`)
    ).join('');

    const bodyHTML = `
      <div class="field-list">
        <div class="field-row">
          <label class="auth-field"><span>Username *</span>
            <input class="auth-input" id="newAccUsername" type="text" autocomplete="off" /></label>
          <label class="auth-field"><span>ID number</span>
            <input class="auth-input" id="newAccIdNumber" type="text" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Password *</span>
            <input class="auth-input" id="newAccPassword" type="password" autocomplete="new-password" /></label>
          <label class="auth-field"><span>Confirm password *</span>
            <input class="auth-input" id="newAccPassword2" type="password" autocomplete="new-password" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>First name *</span>
            <input class="auth-input" id="newAccFirstName" type="text" /></label>
          <label class="auth-field"><span>Middle name</span>
            <input class="auth-input" id="newAccMiddleName" type="text" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Last name *</span>
            <input class="auth-input" id="newAccLastName" type="text" /></label>
          <label class="auth-field"><span>Suffix</span>
            <input class="auth-input" id="newAccSuffix" type="text" placeholder="Jr., II" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Position (sets the role) *</span>
            <select class="auth-input" id="newAccPosition">${posOptions}</select></label>
          <label class="auth-field"><span>Branch</span>
            <select class="auth-input" id="newAccSection">${secOptions}</select></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Email</span>
            <input class="auth-input" id="newAccEmail" type="email" /></label>
          <label class="auth-field"><span>Account status</span>
            <select class="auth-input" id="newAccStatus">
              <option value="10">Enabled</option>
              <option value="0">Disabled</option>
            </select></label>
        </div>
        <p class="auth-help" id="newAccRoleHint"></p>
        <p class="auth-help">The password you set here is temporary — the new user is asked to choose their own the first time they sign in.</p>
        <p class="auth-help" id="newAccFeedback"></p>
      </div>`;

    const entry = modal.open({
      title: 'Create user account',
      bodyHTML,
      size: 'lg',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: 'Create account', variant: 'primary', closeOnClick: false, onClick: () => submitNewAccount(entry) },
      ],
    });

    const posSel = document.getElementById('newAccPosition');
    const hint = document.getElementById('newAccRoleHint');
    const showRole = () => {
      const name = posSel.options[posSel.selectedIndex] ? posSel.options[posSel.selectedIndex].text : '';
      hint.textContent = `Signs in as: ${roleForPosition(name)}`;
    };
    posSel.addEventListener('change', showRole);
    showRole();
  }

  async function submitNewAccount(entry) {
    const val = (id) => (document.getElementById(id).value || '').trim();
    const fb = document.getElementById('newAccFeedback');
    const fail = (msg) => { fb.textContent = msg; fb.style.color = 'var(--shell-danger)'; };

    const username = val('newAccUsername');
    const password = document.getElementById('newAccPassword').value || '';
    const confirm = document.getElementById('newAccPassword2').value || '';

    if (!username) return fail('Username is required.');
    if (!password) return fail('Password is required.');
    if (password.length < 8) return fail('Use at least 8 characters for the password.');
    if (password !== confirm) return fail('The two passwords do not match.');
    if (!val('newAccFirstName') || !val('newAccLastName')) return fail('First and last name are required.');

    const payload = { username, password, status: val('newAccStatus') || '10' };
    NEW_ACCOUNT_FIELDS.forEach(([id, key]) => { payload[key] = val(id) || null; });
    payload.npost_id = Number(val('newAccPosition')) || null;
    payload.nsection_id = Number(val('newAccSection')) || null;

    fb.textContent = 'Creating account…';
    fb.style.color = '';
    try {
      await fetchJson('/api/employees', { method: 'POST', body: JSON.stringify(payload) });
      entry.close(true);
      if (toast) toast(`Account "${username}" created.`, { type: 'success' });
      await Promise.all([loadUsers(), loadSummary()]);
    } catch (error) {
      const msg = String(error && error.message);
      fail(msg.includes('409') ? 'That username is already taken.'
        : msg.includes('403') ? 'Only an admin may create accounts.'
        : msg.includes('400') ? 'Please check the details and try again.'
        : 'Could not create the account.');
    }
  }

  document.getElementById('userAccessCreate')?.addEventListener('click', openCreateAccount);
  document.getElementById('userAccessRefresh')?.addEventListener('click', () => { loadUsers(); loadSummary(); });
  let timer = null;
  searchInput?.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(loadUsers, 300); });

  loadSummary();
  loadUsers();
})();
