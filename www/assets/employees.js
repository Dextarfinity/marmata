(function () {
  const {
    fetchJson, formatMoney, setSummaryValue, setPanelState,
    highlightActiveView, wireMenuToggle, renderEmptyRow, modal, exportCsv, tableToRows, createPager, toast,
  } = window.Marmata;

  const gridBody = document.getElementById('employees-grid-body');
  const searchInput = document.getElementById('employeeSearchInput');
  const commissionBody = document.getElementById('commission-grid-body');

  let employeesPager = null;
  let commissionPager = null;

  let positions = [];
  let sections = [];
  let employeeRows = [];

  function el(id) { return document.getElementById(id); }
  const esc = modal.escapeHtml;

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
      gridBody.innerHTML = renderEmptyRow(7, 'No employees found.');
      return;
    }
    gridBody.innerHTML = rows.map((r) => `
      <tr>
        <td>${r.id}</td>
        <td>${esc(r.username || 'N/A')}</td>
        <td>${esc(r.full_name || 'N/A')}</td>
        <td>${esc(r.position || 'N/A')}</td>
        <td>${esc(r.branch || 'N/A')}</td>
        <td>${r.status === '10' ? 'Active' : esc(r.status || 'N/A')}</td>
        <td><button class="ghost-btn" type="button" data-emp-edit="${r.id}">Edit</button></td>
      </tr>`).join('');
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
      gridBody.innerHTML = renderEmptyRow(7, 'Unable to load employees.');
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
