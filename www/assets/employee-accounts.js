(function () {
  const {
    fetchJson, setPanelState, highlightActiveView, wireMenuToggle,
    renderEmptyRow, createPager, toast, modal, wirePasswordToggles, getSession,
  } = window.Marmata;

  highlightActiveView();
  wireMenuToggle();
  wirePasswordToggles();

  const form = document.getElementById('accountForm');
  const bodyEl = document.getElementById('employee-accounts-body');
  const searchInput = document.getElementById('acctSearchInput');
  const refreshButton = document.getElementById('acctRefreshButton');
  const submitButton = document.getElementById('acctSubmit');
  const accessSelect = document.getElementById('acctAccessLevel');
  const accessHint = document.getElementById('accessLevelHint');

  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const val = (id) => (document.getElementById(id)?.value || '').trim();

  // Plain-language summary of what each bundle lets the new account do, so
  // whoever opens the account knows what they are handing out.
  const ACCESS_HINTS = {
    staff: 'Can add, edit and delete members and payments. Cannot open accounts for other people.',
    accounts: 'Everything office staff can do, plus opening accounts for new hires from this page.',
    agent: 'Can enrol members and record payments. Cannot delete anything, and cannot open accounts.',
  };

  function showAccessHint() {
    if (accessHint) accessHint.textContent = ACCESS_HINTS[accessSelect?.value] || '';
  }
  accessSelect?.addEventListener('change', showAccessHint);
  showAccessHint();

  // --- Reference dropdowns ------------------------------------------------

  async function loadOptions(id, endpoint, valueKey, labelKey, placeholder) {
    const select = document.getElementById(id);
    if (!select) return;
    try {
      const rows = await fetchJson(endpoint);
      select.innerHTML = `<option value="">${placeholder}</option>`
        + (rows || []).map((r) => `<option value="${esc(r[valueKey])}">${esc(r[labelKey])}</option>`).join('');
    } catch (error) {
      // A missing lookup list must not block account creation -- both fields
      // are optional on the server, so degrade to "not set" instead of failing.
      select.innerHTML = `<option value="">${placeholder}</option>`;
      console.warn(`Could not load ${endpoint}:`, error.message);
    }
  }

  // --- Existing accounts table -------------------------------------------

  const COLUMNS = 9;

  // Rows from the last load, so the role editor can read an account's current
  // role without a second request.
  let lastRows = [];

  // The signed-in user's own row: the server refuses changing your own status
  // or role, so those buttons are not offered.
  const myId = String((getSession() || {}).id || '');

  // Only these two roles are assignable. Admin is deliberately not offered --
  // the server rejects it too, so this is not the only thing stopping it.
  const ROLE_LABELS = { employee: 'Office staff', agent: 'Agent' };

  // What the account is today, read back from its position.
  function roleOf(row) {
    return String(row.position_name || '').trim().toLowerCase() === 'sales agent' ? 'agent' : 'employee';
  }

  function renderRows(rows) {
    if (!rows || !rows.length) {
      bodyEl.innerHTML = renderEmptyRow(COLUMNS, 'No accounts match this search.');
      return;
    }
    bodyEl.innerHTML = rows.map((row) => {
      const active = String(row.status || '') === '10';
      const pill = active
        ? '<span class="status-pill" style="background:#dcfce7;color:#166534;">Active</span>'
        : '<span class="status-pill" style="background:#fee2e2;color:#991b1b;">Disabled</span>';
      const isSelf = String(row.id) === myId;
      const role = roleOf(row);
      const roleCell = row.is_admin
        ? '<span class="status-pill" style="background:#e0e7ff;color:#3730a3;">Administrator</span>'
        : `${esc(ROLE_LABELS[role])}${row.can_manage_accounts ? '<br><small class="auth-help">can open accounts</small>' : ''}`;

      let actions;
      if (isSelf) {
        actions = '<span class="auth-help">This is you</span>';
      } else if (row.is_admin) {
        // An administrator's role and status are an admin-only concern.
        actions = '<span class="auth-help">Admin — not editable here</span>';
      } else {
        actions = `<button class="ghost-btn" type="button" data-account-edit="${esc(row.id)}">Edit role</button>
          <button class="ghost-btn" type="button" data-account-toggle="${esc(row.id)}"
             data-active="${active ? '1' : '0'}" data-username="${esc(row.username)}">${active ? 'Disable' : 'Enable'}</button>`;
      }

      return `<tr>
        <td>${esc(row.id)}</td>
        <td><strong>${esc(row.username)}</strong></td>
        <td>${esc(row.full_name) || 'N/A'}</td>
        <td>${esc(row.position)}</td>
        <td>${roleCell}</td>
        <td>${esc(row.branch)}</td>
        <td>${esc(row.collection_table) || '—'}</td>
        <td>${pill}</td>
        <td><div class="member-row-actions">${actions}</div></td>
      </tr>`;
    }).join('');
  }

  // Move an account between Office staff and Agent. Admin is not an option.
  async function editRole(id) {
    const row = (lastRows || []).find((r) => String(r.id) === String(id));
    if (!row) return;
    const current = roleOf(row);

    const entry = modal.open({
      title: `Role for ${row.username}`,
      size: 'sm',
      bodyHTML: `
        <div class="member-form">
          <div class="auth-field">
            <label for="roleSelect">Role</label>
            <select class="auth-input" id="roleSelect">
              <option value="employee"${current === 'employee' ? ' selected' : ''}>Office staff — members &amp; payments</option>
              <option value="agent"${current === 'agent' ? ' selected' : ''}>Agent — enrol members &amp; collect</option>
            </select>
          </div>
          <label class="auth-field" style="flex-direction:row;align-items:center;gap:0.5rem;" id="manageWrap">
            <input type="checkbox" id="canManageAccounts"${row.can_manage_accounts ? ' checked' : ''} />
            <span>Can open and manage accounts for new hires</span>
          </label>
          <p class="auth-help" id="roleHint"></p>
        </div>`,
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: 'Save role', variant: 'primary', value: true, autofocus: true },
      ],
    });

    const select = document.getElementById('roleSelect');
    const manageWrap = document.getElementById('manageWrap');
    const manageBox = document.getElementById('canManageAccounts');
    const hint = document.getElementById('roleHint');

    // Opening accounts is an office duty; an agent is never offered it.
    const syncRole = () => {
      const isAgent = select.value === 'agent';
      manageWrap.hidden = isAgent;
      hint.textContent = isAgent
        ? 'Agents enrol members and record payments. They cannot delete records or change office settings.'
        : 'Office staff run the member and payment desk, and may delete records.';
    };
    select?.addEventListener('change', syncRole);
    syncRole();

    if (!(await entry.result)) return;

    const role = select.value;
    try {
      const result = await fetchJson(`/api/employees/${encodeURIComponent(id)}/role`, {
        method: 'PUT',
        body: JSON.stringify({
          role,
          can_manage_accounts: role === 'employee' && Boolean(manageBox?.checked),
        }),
      });
      toast(`${row.username} is now ${ROLE_LABELS[result.role] || result.role}.`, { type: 'success' });
      loadAccounts();
    } catch (error) {
      const message = error.message || 'Could not change the role';
      toast(message.includes('403')
        ? 'Your account is not permitted to change this role.'
        : message, { type: 'error' });
    }
  }

  // Suspend or restore a login. Needs the "Disable User Account" permission;
  // the server is what enforces that, and also refuses a non-admin trying to
  // change an administrator's account.
  async function toggleAccount(button) {
    const id = button.getAttribute('data-account-toggle');
    const username = button.getAttribute('data-username') || `account ${id}`;
    const enable = button.getAttribute('data-active') !== '1';

    const confirmed = await modal.confirm({
      title: enable ? 'Enable this account?' : 'Disable this account?',
      message: enable
        ? `${username} will be able to sign in again.`
        : `${username} will be blocked from signing in, and loses access on their next action. Their records are kept.`,
      confirmText: enable ? 'Enable' : 'Disable',
      danger: !enable,
    });
    if (!confirmed) return;

    button.disabled = true;
    try {
      await fetchJson(`/api/admin/users/${encodeURIComponent(id)}/status`, {
        method: 'PUT',
        body: JSON.stringify({ active: enable }),
      });
      toast(`${username} ${enable ? 'enabled' : 'disabled'}.`, { type: 'success' });
      loadAccounts();
    } catch (error) {
      const message = error.message || 'Could not change the account status';
      toast(message.includes('403')
        ? 'Your account is not permitted to change this account’s status.'
        : message, { type: 'error' });
      button.disabled = false;
    }
  }

  bodyEl?.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-account-toggle]');
    if (toggle) {
      toggleAccount(toggle);
      return;
    }
    const edit = event.target.closest('[data-account-edit]');
    if (edit) editRole(edit.getAttribute('data-account-edit'));
  });

  const pager = createPager('employee-accounts-body', () => loadAccounts(), { initialSize: 50 });

  async function loadAccounts() {
    setPanelState('employee-accounts', 'loading', 'Loading accounts...');
    try {
      const q = encodeURIComponent(searchInput?.value.trim() || '');
      const rows = await fetchJson(`/api/employees/recent?q=${q}&${pager.params()}`);
      lastRows = rows || [];   // the role editor reads the row it was opened on
      pager.setCount(lastRows.length);
      renderRows(rows);
      setPanelState('employee-accounts', 'ready', `${(rows || []).length} account${(rows || []).length === 1 ? '' : 's'}`);
    } catch (error) {
      bodyEl.innerHTML = renderEmptyRow(COLUMNS, 'Could not load accounts.');
      setPanelState('employee-accounts', 'error', 'Accounts unavailable');
      toast(error.message || 'Could not load accounts', { type: 'error' });
    }
  }

  let searchTimer = null;
  searchInput?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { pager.reset(); loadAccounts(); }, 250);
  });
  refreshButton?.addEventListener('click', () => { pager.reset(); loadAccounts(); });

  // --- Create ------------------------------------------------------------

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();

    const username = val('acctUsername');
    const password = document.getElementById('acctPassword')?.value || '';
    if (!username || !val('acctFirstName') || !val('acctLastName')) {
      toast('Username, first name and last name are required', { type: 'error' });
      return;
    }
    if (password.length < 6) {
      toast('The password must be at least 6 characters', { type: 'error' });
      return;
    }

    const level = accessSelect?.value || 'staff';
    const confirmed = await modal.confirm({
      title: 'Create this account?',
      message: `${username} will be able to sign in immediately. ${ACCESS_HINTS[level] || ''} Give them the password in person and have them change it on first sign-in.`,
      confirmText: 'Create account',
    });
    if (!confirmed) return;

    const payload = {
      username,
      password,
      first_name: val('acctFirstName'),
      middle_name: val('acctMiddleName') || null,
      last_name: val('acctLastName'),
      suffix: val('acctSuffix') || null,
      email: val('acctEmail') || null,
      idnumber: val('acctIdNumber') || null,
      cgender: val('acctGender') || null,
      npost_id: val('acctPosition') ? Number(val('acctPosition')) : null,
      nsection_id: val('acctSection') ? Number(val('acctSection')) : null,
      cemployment_status: val('acctEmploymentStatus') || null,
      collection_table: val('acctCollectionTable') || null,
      status: '10',
      access_level: level,
    };

    submitButton.disabled = true;
    submitButton.textContent = 'Creating...';
    try {
      const result = await fetchJson('/api/employees', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      toast(`Account created for ${username}`, { type: 'success' });
      // Shown once, because the password is stored hashed and can never be read
      // back -- only reset. Whoever opened the account has to hand it over now.
      await modal.open({
        title: 'Account ready',
        size: 'sm',
        bodyHTML: `
          <p class="modal-message">Give these details to the new hire, then have them change the password on first sign-in.</p>
          <div class="modal-detail">
            <div class="modal-detail-row"><span>Username</span><strong>${esc(username)}</strong></div>
            <div class="modal-detail-row"><span>Password</span><strong>${esc(password)}</strong></div>
            <div class="modal-detail-row"><span>Account ID</span><strong>${esc(result.id)}</strong></div>
          </div>
          <p class="auth-help">Write the password down now — it is stored encrypted and cannot be read back later.</p>`,
        actions: [{ label: 'Done', variant: 'primary', value: true, autofocus: true }],
      }).result;
      form.reset();
      showAccessHint();
      pager.reset();
      loadAccounts();
    } catch (error) {
      const message = error.message || 'Could not create the account';
      if (message.includes('403')) {
        toast('Your account is not allowed to create accounts. Ask an administrator.', { type: 'error' });
      } else if (message.includes('409')) {
        toast('That username is already taken — pick another.', { type: 'error' });
      } else {
        toast(message, { type: 'error' });
      }
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Create account';
    }
  });

  form?.addEventListener('reset', () => setTimeout(showAccessHint, 0));

  loadOptions('acctPosition', '/api/positions', 'npost_id', 'cpost_name', 'Not set');
  loadOptions('acctSection', '/api/sections', 'nsection_id', 'cbranch_name', 'Not set');
  loadAccounts();
})();
