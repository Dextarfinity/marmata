(function () {
  const {
    fetchJson, formatMoney, setSummaryValue, setPanelState, initialsFromName,
    highlightActiveView, wireMenuToggle, renderEmptyRow, modal, exportCsv, tableToRows, createPager, toast, getSession,
  } = window.Marmata;

  const gridBody = document.getElementById('employees-grid-body');
  const searchInput = document.getElementById('employeeSearchInput');
  const commissionBody = document.getElementById('commission-grid-body');

  let employeesPager = null;
  let commissionPager = null;

  let positions = [];
  let sections = [];
  let employeeRows = [];
  const session = getSession();
  const currentUserId = session && session.id != null ? String(session.id) : null;
  const isAdmin = Boolean(session && session.isAdmin);
  const canDeleteAccounts = isAdmin || session?.role === 'employee';

  function el(id) { return document.getElementById(id); }
  const esc = modal.escapeHtml;

  // Only these two roles are assignable. Admin is never offered, and the server
  // rejects it, so an account cannot be promoted to administrator from here.
  const ROLE_LABELS = { employee: 'Office staff', agent: 'Agent' };

  function roleOf(row) {
    return String(row.position_name || row.position || '').trim().toLowerCase() === 'sales agent'
      ? 'agent'
      : 'employee';
  }

  function roleCell(row) {
    if (row.is_admin) {
      return '<span class="emp-tag" style="background:#e0e7ff;color:#3730a3;">Administrator</span>';
    }
    const role = roleOf(row);
    const extra = row.can_manage_accounts
      ? '<br><span class="emp-username">can open accounts</span>'
      : '';
    return `<span class="emp-tag">${esc(ROLE_LABELS[role])}</span>${extra}`;
  }

  // Move an account between Office staff and Agent, rewriting both the position
  // that derives the role and the permission bundle behind it.
  async function editRole(id) {
    const row = employeeRows.find((r) => String(r.id) === String(id));
    if (!row) return;
    const current = roleOf(row);

    const entry = modal.open({
      title: `Role for ${row.username}`,
      size: 'sm',
      bodyHTML: `
        <div class="member-form">
          <div class="auth-field">
            <label for="empRoleSelect">Role</label>
            <select class="auth-input" id="empRoleSelect">
              <option value="employee"${current === 'employee' ? ' selected' : ''}>Office staff — members &amp; payments</option>
              <option value="agent"${current === 'agent' ? ' selected' : ''}>Agent — enrol members &amp; collect</option>
            </select>
          </div>
          <label class="auth-field" style="flex-direction:row;align-items:center;gap:0.5rem;" id="empManageWrap">
            <input type="checkbox" id="empCanManage"${row.can_manage_accounts ? ' checked' : ''} />
            <span>Can open and manage accounts for new hires</span>
          </label>
          <p class="auth-help" id="empRoleHint"></p>
        </div>`,
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: 'Save role', variant: 'primary', value: true, autofocus: true },
      ],
    });

    const select = el('empRoleSelect');
    const manageWrap = el('empManageWrap');
    const manageBox = el('empCanManage');
    const hint = el('empRoleHint');

    const syncRole = () => {
      const isAgent = select.value === 'agent';
      manageWrap.hidden = isAgent;
      hint.textContent = isAgent
        ? 'Agents enrol members — which the office approves — and record payments. They cannot edit or delete records.'
        : 'Office staff run the member and payment desk, and approve what agents send in.';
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
      loadEmployees(searchInput?.value.trim() || '');
    } catch (error) {
      const message = error.message || 'Could not change the role';
      toast(message.includes('403')
        ? 'Your account is not permitted to change this role.'
        : message, { type: 'error' });
    }
  }

  async function deleteEmployee(row) {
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
      toast(`${row.username} deleted.`, { type: 'success' });
      await Promise.all([loadEmployees(searchInput?.value.trim() || ''), loadSummary()]);
    } catch (error) {
      const message = String(error && error.message);
      if (message.includes('409')) {
        await modal.alert({
          title: 'Cannot delete this account',
          message: `${row.username} still has operational history (payments, members or records) attached. `
            + 'Deleting would break that history. Disable the account instead so everything they recorded stays on file.',
        });
      } else {
        toast(message.includes('400') ? 'You cannot delete your own account.'
          : message.includes('403') ? 'Admin access required.'
          : 'Could not delete the account.', { type: 'error' });
      }
    }
  }

  async function openEmployeeMembers(row) {
    const bodyHTML = `
      <div class="employee-member-browser">
        <div class="member-toolbar">
          <div class="member-search">
            <label for="employeeMembersSearch">Search members</label>
            <input class="auth-input" id="employeeMembersSearch" type="search" placeholder="Name, member ID, series, or package" />
          </div>
          <div class="auth-field employee-member-filter">
            <label for="employeeMembersType">Membership</label>
            <select class="auth-input" id="employeeMembersType">
              <option value="">All types</option><option value="old">Old</option><option value="new">New</option>
            </select>
          </div>
          <div class="auth-field employee-member-filter">
            <label for="employeeMembersStatus">Plan status</label>
            <select class="auth-input" id="employeeMembersStatus">
              <option value="">All statuses</option><option value="rendered">Rendered</option><option value="unrendered">Unrendered</option>
            </select>
          </div>
          <div class="auth-field employee-member-filter">
            <label for="employeeMembersApproval">Approval</label>
            <select class="auth-input" id="employeeMembersApproval">
              <option value="">All approvals</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="declined">Declined</option>
            </select>
          </div>
        </div>
        <p class="auth-help" id="employeeMembersFeedback">Loading members...</p>
        <div class="table-wrap employee-member-table">
          <table class="table">
            <thead><tr><th>ID</th><th>Member</th><th>Membership date</th><th>Type</th><th>Package</th><th>Status</th><th>Approval</th></tr></thead>
            <tbody id="employeeMembersBody"></tbody>
          </table>
        </div>
      </div>`;
    const entry = modal.open({
      title: `Members opened by ${row.full_name || row.username}`,
      bodyHTML,
      size: 'lg',
      actions: [{ label: 'Close', variant: 'ghost', value: true, autofocus: true }],
    });

    const search = entry.body.querySelector('#employeeMembersSearch');
    const type = entry.body.querySelector('#employeeMembersType');
    const status = entry.body.querySelector('#employeeMembersStatus');
    const approval = entry.body.querySelector('#employeeMembersApproval');
    const feedback = entry.body.querySelector('#employeeMembersFeedback');
    const body = entry.body.querySelector('#employeeMembersBody');
    let requestNumber = 0;

    const render = (members) => {
      if (!members.length) {
        body.innerHTML = renderEmptyRow(7, 'No members match these filters.');
        return;
      }
      body.innerHTML = members.map((member) => `
        <tr>
          <td>${esc(member.nmem_id)}</td>
          <td><strong>${esc(member.member_name || 'N/A')}</strong>${member.series_no ? `<br><span class="emp-username">Series ${esc(member.series_no)}</span>` : ''}</td>
          <td>${esc(member.membership_date || 'N/A')}</td>
          <td><span class="emp-tag">${esc(member.membership_type || 'old')}</span></td>
          <td>${esc(member.package_name || 'N/A')}</td>
          <td>${esc(member.status || 'N/A')}</td>
          <td>${esc(member.approval_status || 'Approved')}</td>
        </tr>`).join('');
    };

    const load = async () => {
      const requestId = ++requestNumber;
      const params = new URLSearchParams({ limit: '500', offset: '0' });
      if (search.value.trim()) params.set('q', search.value.trim());
      if (type.value) params.set('membership_type', type.value);
      if (status.value) params.set('status', status.value);
      if (approval.value) params.set('approval', approval.value);
      feedback.textContent = 'Loading members...';
      try {
        const members = await fetchJson(`/api/employees/${encodeURIComponent(row.id)}/members?${params}`);
        if (requestId !== requestNumber) return;
        render(members);
        feedback.textContent = `${members.length} member${members.length === 1 ? '' : 's'} found.`;
      } catch (error) {
        if (requestId !== requestNumber) return;
        body.innerHTML = renderEmptyRow(7, 'Unable to load this employee\'s members.');
        feedback.textContent = String(error && error.message).includes('403')
          ? 'Admin access required.'
          : 'Member list failed to load.';
      }
    };

    let searchTimer = null;
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(load, 220);
    });
    [type, status, approval].forEach((control) => control.addEventListener('change', load));
    load();
  }

  async function loadReference() {
    try {
      [positions, sections] = await Promise.all([
        fetchJson('/api/positions'),
        fetchJson('/api/sections'),
      ]);
    } catch (error) {
      console.error('reference load failed', error);
    }
  }

  async function loadSummary() {
    try {
      const s = await fetchJson('/api/employees/summary');
      setSummaryValue('total_employees', s.total_employees ?? '--');
      setSummaryValue('active_employees', s.active_employees ?? '--');
      setSummaryValue('distinct_positions', s.distinct_positions ?? '--');
    } catch (error) {
      console.error(error);
    }
  }

  function renderEmployees(rows) {
    employeeRows = rows;
    if (!rows.length) {
      gridBody.innerHTML = renderEmptyRow(9, 'No employees found.');
      return;
    }
    gridBody.innerHTML = rows.map((r) => {
      const active = r.status === '10' || String(r.status || '').toLowerCase() === 'active';
      const statusLabel = active ? 'Active' : esc(r.status === '0' ? 'Inactive' : (r.status || 'N/A'));
      const initials = esc(initialsFromName(r.full_name || r.username || 'NA'));
      return `
      <tr>
        <td class="emp-id">${r.id}</td>
        <td><button class="emp-member-link" type="button" data-emp-members="${r.id}" title="View members opened by this employee">@${esc(r.username || 'n/a')}</button></td>
        <td>
          <div class="emp-user">
            <span class="emp-avatar" aria-hidden="true">${initials}</span>
            <button class="emp-member-link emp-name" type="button" data-emp-members="${r.id}">${esc(r.full_name || 'N/A')}</button>
          </div>
        </td>
        <td>${r.position ? `<span class="emp-tag">${esc(r.position)}</span>` : '<span class="emp-username">N/A</span>'}</td>
        <td>${roleCell(r)}</td>
        <td>${r.collection_table ? `<span class="emp-tag">${esc(r.collection_table)}</span>` : '<span class="emp-username">N/A</span>'}</td>
        <td>${esc(r.branch || 'N/A')}</td>
        <td><span class="emp-status ${active ? 'is-active' : 'is-inactive'}">${statusLabel}</span></td>
        <td>
          <div class="member-row-actions">
            <button class="ghost-btn" type="button" data-emp-edit="${r.id}">Edit</button>
            ${r.is_admin ? '' : `<button class="ghost-btn" type="button" data-emp-role="${r.id}">Edit role</button>`}
            ${canDeleteAccounts && currentUserId !== String(r.id) ? `<button class="ghost-btn is-danger" type="button" data-emp-delete="${r.id}">Delete</button>` : ''}
          </div>
        </td>
      </tr>`;
    }).join('');
  }

  async function loadEmployees(query = '') {
    setPanelState('employees', 'loading', 'Loading employees...');
    try {
      const pageParams = employeesPager ? employeesPager.params() : 'limit=50&offset=0';
      const rows = await fetchJson(`/api/employees/recent?${pageParams}${query ? `&q=${encodeURIComponent(query)}` : ''}`);
      renderEmployees(rows);
      if (employeesPager) employeesPager.setCount(rows.length);
      setPanelState('employees', 'ready', `${rows.length} employees`);
    } catch (error) {
      console.error(error);
      setPanelState('employees', 'error', 'Failed to load employees');
      gridBody.innerHTML = renderEmptyRow(8, 'Unable to load employees.');
    }
  }

  function optionList(items, valueKey, labelKey, selected) {
    return ['<option value="">Select...</option>'].concat(
      items.map((i) => `<option value="${i[valueKey]}" ${String(i[valueKey]) === String(selected) ? 'selected' : ''}>${esc(i[labelKey])}</option>`)
    ).join('');
  }

  function openEmployeeForm(detail) {
    const isUpdate = Boolean(detail && detail.id);
    const d = detail || {};
    const bodyHTML = `
      <form class="member-form" id="employeeForm">
        <div class="grid-2">
          <div class="auth-field"><label>Username *</label><input class="auth-input" name="username" value="${esc(d.username || '')}" required /></div>
          <div class="auth-field"><label>Password ${isUpdate ? '(leave blank to keep)' : '*'}</label><input class="auth-input" name="password" type="password" ${isUpdate ? '' : 'required'} /></div>
          <div class="auth-field"><label>First Name *</label><input class="auth-input" name="first_name" value="${esc(d.first_name || '')}" required /></div>
          <div class="auth-field"><label>Middle Name</label><input class="auth-input" name="middle_name" value="${esc(d.middle_name || '')}" /></div>
          <div class="auth-field"><label>Last Name *</label><input class="auth-input" name="last_name" value="${esc(d.last_name || '')}" required /></div>
          <div class="auth-field"><label>Suffix</label><input class="auth-input" name="suffix" value="${esc(d.suffix || '')}" /></div>
          <div class="auth-field"><label>Email</label><input class="auth-input" name="email" type="email" value="${esc(d.email || '')}" /></div>
          <div class="auth-field"><label>ID Number</label><input class="auth-input" name="idnumber" value="${esc(d.idnumber || '')}" /></div>
          <div class="auth-field"><label>Gender</label><select class="auth-input" name="cgender"><option value="">Select...</option><option ${d.cgender === 'Male' ? 'selected' : ''}>Male</option><option ${d.cgender === 'Female' ? 'selected' : ''}>Female</option></select></div>
          <div class="auth-field"><label>Position</label><select class="auth-input" name="npost_id">${optionList(positions, 'npost_id', 'cpost_name', d.npost_id)}</select></div>
          <div class="auth-field"><label>Collection Table</label><input class="auth-input" name="collection_table" maxlength="50" placeholder="e.g. Table 1" value="${esc(d.collection_table || '')}" /></div>
          <div class="auth-field"><label>Branch / Section</label><select class="auth-input" name="nsection_id">${optionList(sections, 'nsection_id', 'cbranch_name', d.nsection_id)}</select></div>
          <div class="auth-field"><label>Status</label><select class="auth-input" name="status"><option value="10" ${d.status === '10' || !d.status ? 'selected' : ''}>Active</option><option value="0" ${d.status === '0' ? 'selected' : ''}>Inactive</option></select></div>
        </div>
      </form>`;

    const entry = modal.open({
      title: isUpdate ? `Edit employee #${d.id}` : 'Add new employee',
      bodyHTML,
      size: 'lg',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: isUpdate ? 'Save changes' : 'Create employee', variant: 'primary', closeOnClick: false, onClick: () => submitEmployee(d.id, entry) },
      ],
    });
  }

  async function submitEmployee(id, entry) {
    const form = document.getElementById('employeeForm');
    if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) {
      return;
    }
    const payload = {};
    Array.from(form.elements).forEach((node) => {
      if (node.name) {
        payload[node.name] = node.value.trim() || null;
      }
    });
    if (payload.npost_id) payload.npost_id = Number(payload.npost_id);
    if (payload.nsection_id) payload.nsection_id = Number(payload.nsection_id);

    try {
      await fetchJson(id ? `/api/employees/${id}` : '/api/employees', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      entry.close(true);
      await Promise.all([loadEmployees(searchInput?.value.trim() || ''), loadSummary()]);
      toast(`Employee ${id ? 'updated' : 'created'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const msg = String(error && error.message);
      const detail = msg.includes('409') ? 'That username is already taken.'
        : msg.includes('403') ? 'Your account lacks permission to manage employees.'
        : 'Could not save the employee. Check required fields.';
      toast(detail, { type: 'error' });
      await modal.alert({ title: 'Save failed', message: detail });
    }
  }

  // ---- Commission report ----
  function renderCommission(rows) {
    if (!rows.length) {
      commissionBody.innerHTML = renderEmptyRow(7, 'No commission data for the selected range.');
      return;
    }
    commissionBody.innerHTML = rows.map((r) => `
      <tr>
        <td>${r.collector_id ?? 'N/A'}</td>
        <td>${esc((r.collector_name || '').trim() || 'N/A')}</td>
        <td>${esc(r.position || 'N/A')}</td>
        <td>${r.receipts ?? 0}</td>
        <td>${formatMoney(r.total_collected)}</td>
        <td>${formatMoney(r.office_commission)}</td>
        <td>${formatMoney(r.agent_commission)}</td>
      </tr>`).join('');
  }

  async function runCommission() {
    const from = el('commissionFrom')?.value;
    const to = el('commissionTo')?.value;
    const params = new URLSearchParams();
    if (from) params.set('date_from', from);
    if (to) params.set('date_to', to);
    const pageParams = commissionPager ? commissionPager.params() : 'limit=50&offset=0';
    setPanelState('employees', 'loading', 'Running commission report...');
    try {
      const [rows, summary] = await Promise.all([
        fetchJson(`/api/commission/report?${params.toString()}&${pageParams}`),
        fetchJson(`/api/commission/summary?${new URLSearchParams(from || to ? { date_from: from || '', date_to: to || '' } : {}).toString()}`),
      ]);
      renderCommission(rows);
      if (commissionPager) commissionPager.setCount(rows.length);
      setSummaryValue('c_receipts', summary.receipts ?? 0);
      setSummaryValue('c_collected', formatMoney(summary.total_collected));
      setSummaryValue('c_office_commission', formatMoney(summary.office_commission));
      setSummaryValue('c_agent_commission', formatMoney(summary.agent_commission));
      setPanelState('employees', 'ready', `${rows.length} collectors`);
    } catch (error) {
      console.error(error);
      setPanelState('employees', 'error', 'Commission report failed');
      commissionBody.innerHTML = renderEmptyRow(7, 'Unable to run commission report.');
    }
  }

  highlightActiveView();
  wireMenuToggle();

  gridBody.addEventListener('click', async (event) => {
    const membersBtn = event.target.closest('[data-emp-members]');
    if (membersBtn) {
      const row = employeeRows.find((employee) => String(employee.id) === membersBtn.dataset.empMembers);
      if (row) await openEmployeeMembers(row);
      return;
    }

    const deleteBtn = event.target.closest('[data-emp-delete]');
    if (deleteBtn) {
      const row = employeeRows.find((employee) => String(employee.id) === deleteBtn.dataset.empDelete);
      if (row) await deleteEmployee(row);
      return;
    }

    const roleBtn = event.target.closest('[data-emp-role]');
    if (roleBtn) {
      await editRole(roleBtn.dataset.empRole);
      return;
    }

    const editBtn = event.target.closest('[data-emp-edit]');
    if (editBtn) {
      try {
        const detail = await fetchJson(`/api/employees/${editBtn.dataset.empEdit}`);
        openEmployeeForm(detail);
      } catch (error) {
        console.error(error);
      }
    }
  });

  el('employeeAddButton')?.addEventListener('click', () => openEmployeeForm(null));
  el('employeeRefreshButton')?.addEventListener('click', () => loadEmployees(searchInput?.value.trim() || ''));
  searchInput?.addEventListener('input', () => {
    if (employeesPager) employeesPager.reset();
    loadEmployees(searchInput.value.trim());
  });

  employeesPager = createPager('employees-grid-body', () => loadEmployees(searchInput?.value.trim() || ''), { initialSize: 50 });
  commissionPager = createPager('commission-grid-body', () => runCommission(), { initialSize: 50 });
  el('employeeExportButton')?.addEventListener('click', () => {
    const header = ['ID', 'Username', 'Name', 'Position', 'Branch', 'Status'];
    const rows = employeeRows.map((r) => [r.id, r.username, r.full_name, r.position, r.branch, r.status === '10' ? 'Active' : r.status]);
    exportCsv('employees', [header, ...rows]);
  });

  el('commissionRunButton')?.addEventListener('click', runCommission);
  el('commissionPrintButton')?.addEventListener('click', () => window.Marmata.openPrintPreview({
    title: 'Commission Report',
    sourceEl: document.getElementById('commission-grid-body')?.closest('.table-wrap'),
  }));
  el('commissionExportButton')?.addEventListener('click', () => {
    exportCsv('commission-report', tableToRows(document.querySelector('#commission-grid-body').closest('table')));
  });

  (async () => {
    await loadReference();
    await Promise.all([loadSummary(), loadEmployees()]);
  })();
})();
