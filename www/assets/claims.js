(function () {
  const {
    fetchJson,
    formatDate,
    formatMoney,
    joinName,
    initialsFromName,
    setFieldValue,
    setPanelState,
    setSummaryValue,
    highlightActiveView,
    wireMenuToggle,
    renderEmptyRow,
    modal,
    exportCsv,
    tableToRows,
    wirePicker,
    picker,
    createPager,
    toast,
    getSession,
  } = window.Marmata;

  let claimsPager = null;

  const claimsGridBody = document.getElementById('claims-grid-body');
  const claimsDetailTitle = document.getElementById('claims-detail-title');
  const claimsDetailMeta = document.getElementById('claims-detail-meta');
  const claimsDetailAvatar = document.getElementById('claims-detail-avatar');
  const claimsSearchInput = document.getElementById('claimsSearchInput');
  const printClaimsButton = document.getElementById('printClaimsButton');
  const claimsForm = document.getElementById('claimsForm');
  const clearClaimsButton = document.getElementById('clearClaimsButton');
  const claimIdInput = document.getElementById('claimIdInput');
  const claimCaseNumberInput = document.getElementById('claimCaseNumberInput');
  const claimStatusInput = document.getElementById('claimStatusInput');
  const claimReceiveDateInput = document.getElementById('claimReceiveDateInput');
  const claimOrderDateInput = document.getElementById('claimOrderDateInput');
  const claimReviewerInput = document.getElementById('claimReviewerInput');
  const claimRemarksInput = document.getElementById('claimRemarksInput');
  const claimsCurrentMode = document.getElementById('claimsCurrentMode');
  const claimsGridTitle = document.getElementById('claims-grid-title');
  const claimsGridSubtitle = document.getElementById('claims-grid-subtitle');

  const claimFieldNodes = {
    ccase_number: document.querySelector('[data-claim-field="ccase_number"]'),
    ndenial_code: document.querySelector('[data-claim-field="ndenial_code"]'),
    crc_remarks: document.querySelector('[data-claim-field="crc_remarks"]'),
    endorsed_by_name: document.querySelector('[data-claim-field="endorsed_by_name"]'),
    ddate_crc_receive: document.querySelector('[data-claim-field="ddate_crc_receive"]'),
    ddate_order_generation: document.querySelector('[data-claim-field="ddate_order_generation"]'),
  };

  const endpoints = {
    endorsed: '/api/claims/endorsed',
    approved: '/api/claims/approved',
    denied: '/api/claims/denied',
    crc: '/api/claims/crc',
  };

  const labels = {
    endorsed: ['Endorsed Claims', 'Queue ready for CRC review'],
    approved: ['Approved Claims', 'Committee-approved claim history'],
    denied: ['Denied Claims', 'Committee-denied claim history'],
    crc: ['CRC Review Log', 'Saved CRC decisions and remarks'],
  };

  let activeMode = 'endorsed';
  let selectedClaimId = null;
  let currentRows = [];

  function normalizeClaimRow(row) {
    return {
      claimId: row.nclaims_id,
      seriesNumber: row.series_number || row.cseries_number,
      memberName: row.member_name,
      patientName: row.patient_name,
      hospitalName: row.hospital_name,
      admissionDate: row.admission_date || row.ddate_admission,
      dischargeDate: row.discharge_date || row.ddate_discharge,
      status: row.status || row.cstatus,
      caseNumber: row.case_number || row.ccase_number,
      denialCode: row.denial_code || row.ndenial_code,
      remarks: row.remarks || row.crc_remarks,
      crcReceiveDate: row.crc_receive || row.ddate_crc_receive,
      orderDate: row.order_generation || row.ddate_order_generation,
      endorsedByName: row.endorsed_by_name,
      raw: row,
    };
  }

  function renderClaims(rows) {
    if (!claimsGridBody) {
      return;
    }

    if (!rows.length) {
      claimsGridBody.innerHTML = renderEmptyRow(9, 'No claims found for the selected bucket.');
      return;
    }

    claimsGridBody.innerHTML = rows
      .map((row, index) => `
        <tr data-claim-id="${row.claimId}">
          <td>${index + 1}</td>
          <td>${row.seriesNumber || 'N/A'}</td>
          <td>${row.memberName || 'N/A'}</td>
          <td>${row.patientName || 'N/A'}</td>
          <td>${row.hospitalName || 'N/A'}</td>
          <td>${formatDate(row.admissionDate)}</td>
          <td>${formatDate(row.dischargeDate)}</td>
          <td>${row.status || 'N/A'}</td>
          <td>${row.endorsedByName || 'N/A'}</td>
        </tr>
      `)
      .join('');
  }

  function getRequestedMode() {
    const params = new URLSearchParams(window.location.search);
    const requestedMode = params.get('mode');
    return Object.prototype.hasOwnProperty.call(endpoints, requestedMode) ? requestedMode : 'endorsed';
  }

  function updateCurrentMode(mode) {
    activeMode = mode;
    const [title, subtitle] = labels[mode] || labels.endorsed;
    if (claimsGridTitle) {
      claimsGridTitle.textContent = title;
    }
    if (claimsGridSubtitle) {
      claimsGridSubtitle.textContent = subtitle;
    }
    if (claimsCurrentMode) {
      claimsCurrentMode.textContent = mode;
    }
  }

  function renderDetail(claim) {
    if (!claim) {
      return;
    }

    const title = joinName([claim.member_name, claim.patient_name]);
    if (claimsDetailTitle) {
      claimsDetailTitle.textContent = title || `Claim ${claim.claimId}`;
    }
    if (claimsDetailMeta) {
      claimsDetailMeta.textContent = `${claim.hospitalName || 'N/A'} | ${claim.status || 'N/A'}`;
    }
    if (claimsDetailAvatar) {
      claimsDetailAvatar.textContent = initialsFromName(title || `CR ${claim.claimId}`);
    }

    setFieldValue(claimFieldNodes.ccase_number, claim.caseNumber || 'N/A');
    setFieldValue(claimFieldNodes.ndenial_code, claim.denialCode || 'N/A');
    setFieldValue(claimFieldNodes.crc_remarks, claim.remarks || 'N/A');
    setFieldValue(claimFieldNodes.endorsed_by_name, claim.endorsedByName || 'N/A');
    setFieldValue(claimFieldNodes.ddate_crc_receive, formatDate(claim.crcReceiveDate));
    setFieldValue(claimFieldNodes.ddate_order_generation, formatDate(claim.orderDate));

    if (claimIdInput) {
      claimIdInput.value = claim.claimId ?? '';
    }
    if (claimCaseNumberInput) {
      claimCaseNumberInput.value = claim.caseNumber || '';
    }
    if (claimStatusInput) {
      claimStatusInput.value = (claim.status || 'PENDING').toUpperCase();
    }
    if (claimReceiveDateInput) {
      claimReceiveDateInput.value = (claim.crcReceiveDate || '').slice(0, 10);
    }
    if (claimOrderDateInput) {
      claimOrderDateInput.value = (claim.orderDate || '').slice(0, 10);
    }
    if (claimRemarksInput) {
      claimRemarksInput.value = claim.remarks || '';
    }
  }

  async function loadClaimDetail(claimId) {
    selectedClaimId = String(claimId);
    setPanelState('claims-status', 'loading', `Loading claim ${claimId}...`);

    try {
      const claim = normalizeClaimRow(await fetchJson(`/api/claims/${encodeURIComponent(claimId)}`));
      renderDetail(claim);
      setPanelState('claims-status', 'ready', `Loaded claim ${claimId}`);
    } catch (error) {
      console.error(error);
      setPanelState('claims-status', 'error', 'Claim detail unavailable');
    }
  }

  async function loadMode(mode = activeMode, searchTerm = '') {
    updateCurrentMode(mode);
    selectedClaimId = null;
    setPanelState('claims-status', 'loading', `Loading ${mode} claims...`);

    try {
      const base = endpoints[mode] || endpoints.endorsed;
      const pageParams = claimsPager ? claimsPager.params() : 'limit=50&offset=0';
      const response = await fetchJson(`${base}?${pageParams}`);
      const rows = Array.isArray(response) ? response : response.rows || [];
      if (claimsPager) claimsPager.setCount(rows.length);
      let normalizedRows = rows.map(normalizeClaimRow);

      if (searchTerm) {
        const query = searchTerm.toLowerCase();
        normalizedRows = normalizedRows.filter((row) => [
          row.seriesNumber,
          row.memberName,
          row.patientName,
          row.hospitalName,
          row.caseNumber,
          row.status,
          row.denialCode,
        ].some((value) => String(value || '').toLowerCase().includes(query)));
      }

      currentRows = normalizedRows;
      renderClaims(normalizedRows);
      setSummaryValue('claims_visible_rows', normalizedRows.length);
      setPanelState('claims-status', 'ready', `${labels[mode]?.[0] || 'Claims'} loaded`);

      if (normalizedRows.length && !selectedClaimId) {
        await loadClaimDetail(normalizedRows[0].claimId);
      }
    } catch (error) {
      console.error(error);
      setPanelState('claims-status', 'error', 'Claims failed');
      renderClaims([]);
    }
  }

  async function loadSummary() {
    try {
      const summary = await fetchJson('/api/claims/summary');
      setSummaryValue('total_claims', summary.total_claims ?? 0);
      setSummaryValue('endorsed_claims', summary.endorsed_claims ?? 0);
      setSummaryValue('approved_claims', summary.approved_claims ?? 0);
      setSummaryValue('denied_claims', summary.denied_claims ?? 0);
      setSummaryValue('crc_reviews', summary.crc_reviews ?? 0);
    } catch (error) {
      console.error(error);
    }
  }

  // Admin-only: per-employee endorsement counts. The panel stays hidden for
  // non-admins (and if the API 403s), so only admins can track this.
  function isAdmin() {
    const session = getSession();
    return !!(session && (session.role === 'admin' || session.isAdmin));
  }

  function isAgent() {
    const session = getSession();
    return !!(session && session.role === 'agent');
  }

  async function loadEndorsers() {
    const panel = document.getElementById('endorsementTrackingPanel');
    const body = document.getElementById('endorsers-grid-body');
    if (!panel || !body || !isAdmin()) {
      if (panel) panel.hidden = true;
      return;
    }
    try {
      const rows = await fetchJson('/api/claims/endorsers');
      panel.hidden = false;
      if (!rows.length) {
        body.innerHTML = renderEmptyRow(4, 'No endorsements recorded yet.');
        return;
      }
      body.innerHTML = rows
        .map((r, i) => `
          <tr class="picker-row" data-endorser="${r.endorsed_by}" data-endorser-name="${String(r.endorsed_by_name || 'Unknown').replace(/"/g, '&quot;')}">
            <td>${i + 1}</td>
            <td>${r.endorsed_by_name || 'Unknown'}</td>
            <td>${r.username || 'N/A'}</td>
            <td>${r.claim_count}</td>
          </tr>`)
        .join('');
    } catch (error) {
      // Non-admins get a 403 here — keep the panel hidden.
      panel.hidden = true;
    }
  }

  async function loadEndorserClaims(endorsedBy, name) {
    selectedClaimId = null;
    setPanelState('claims-status', 'loading', `Loading claims endorsed by ${name}...`);
    try {
      const rows = (await fetchJson(`/api/claims/by-endorser/${encodeURIComponent(endorsedBy)}`)).map(normalizeClaimRow);
      currentRows = rows;
      renderClaims(rows);
      if (claimsGridTitle) claimsGridTitle.textContent = `Claims Endorsed by ${name}`;
      if (claimsGridSubtitle) claimsGridSubtitle.textContent = `${rows.length} claim(s) endorsed by ${name}`;
      setSummaryValue('claims_visible_rows', rows.length);
      setPanelState('claims-status', 'ready', `Loaded ${rows.length} claim(s) for ${name}`);
    } catch (error) {
      console.error(error);
      setPanelState('claims-status', 'error', 'Could not load that endorser\'s claims');
    }
  }

  async function submitClaimReview(event) {
    event.preventDefault();

    const payload = {
      nclaims_id: Number(claimIdInput?.value || selectedClaimId || 0),
      ccase_number: claimCaseNumberInput?.value.trim() || undefined,
      cstatus: claimStatusInput?.value || undefined,
      ddate_crc_receive: claimReceiveDateInput?.value || undefined,
      ddate_order_generation: claimOrderDateInput?.value || undefined,
      crc_remarks: claimRemarksInput?.value.trim() || undefined,
      reviewer_id: claimReviewerInput?.value ? Number(claimReviewerInput.value) : undefined,
    };

    if (!payload.nclaims_id) {
      setPanelState('claims-status', 'error', 'Select a claim first');
      await modal.alert({ title: 'No claim selected', message: 'Select a claim from the grid before saving a CRC review.' });
      return;
    }

    const confirmed = await modal.confirm({
      title: `Save CRC review for claim #${payload.nclaims_id}`,
      message: payload.cstatus
        ? `Record this claim as "${payload.cstatus}"?`
        : 'Save the CRC review for this claim?',
      confirmText: 'Save review',
    });
    if (!confirmed) {
      return;
    }

    try {
      const method = selectedClaimId ? 'PUT' : 'POST';
      const endpoint = selectedClaimId ? `/api/claims/crc/${encodeURIComponent(payload.nclaims_id)}` : '/api/claims/crc';
      const result = await fetchJson(endpoint, {
        method,
        body: JSON.stringify(payload),
      });

      setPanelState('claims-status', 'ready', `${result.cstatus} saved for claim ${result.nclaims_id}`);
      toast(`CRC review saved for claim #${result.nclaims_id}${result.cstatus ? ` (${result.cstatus})` : ''}.`, { type: 'success' });
      closeClaimPanel();
      await loadSummary();
      await loadMode(activeMode, claimsSearchInput?.value.trim() || '');
      await loadEndorsers();
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      setPanelState('claims-status', 'error', denied ? 'Not permitted' : (error.message || 'CRC save failed'));
      toast(denied ? 'Not permitted to save CRC reviews.' : 'The CRC review could not be saved.', { type: 'error' });
      await modal.alert({
        title: denied ? 'Not permitted' : 'Save failed',
        message: denied ? 'Your account lacks permission to save CRC reviews.' : 'The CRC review could not be saved.',
      });
    }
  }

  function clearForm() {
    selectedClaimId = null;
    claimsForm?.reset();
    if (claimStatusInput) {
      claimStatusInput.value = 'PENDING';
    }
  }

  // ---- Claim create / edit / delete / import ----
  const esc = modal.escapeHtml;
  const CLAIM_FIELDS = [
    { name: 'cseries_number', label: 'Series No.', placeholder: 'Auto: CS-YYYY-00001' },
    { name: 'cmembers_name', label: 'Member Name' },
    { name: 'nmem_id', label: 'Member ID', type: 'number', placeholder: 'Enter to auto-fill member name' },
    { name: 'cpatients_name', label: 'Patient Name' },
    { name: 'chospital_pmcc_no', label: 'Hospital', ref: { endpoint: '/api/claims/hospitals', value: 'chospital_pmcc_no', label: 'chospital_name', title: 'Select Hospital', valueHeader: 'PMCC No.', labelHeader: 'Hospital Name' } },
    { name: 'cclaims_type', label: 'Claim Type' },
    { name: 'cillness_code', label: 'Illness / ICD Code', ref: { endpoint: '/api/claims/illnesses', value: 'cillness_code', label: 'cillness_desc', title: 'Select Illness / ICD Code', valueHeader: 'Code', labelHeader: 'Description' } },
    { name: 'ndenial_code', label: 'Denial Reason (if denied)', ref: { endpoint: '/api/claims/denials', value: 'ndenial_code', label: 'cdenial_desc', title: 'Select Denial Reason', valueHeader: 'Code', labelHeader: 'Reason' } },
    { name: 'ddate_admission', label: 'Admission Date', type: 'date' },
    { name: 'ddate_discharge', label: 'Discharge Date', type: 'date' },
    { name: 'ddate_bas_received', label: 'Date Endorsed to CRC', type: 'date' },
    { name: 'ccase_number', label: 'Case Number' },
    { name: 'cstatus', label: 'Status', type: 'select', options: ['', 'PENDING', 'APPROVED', 'DENIED'] },
  ];

  function summaryToForm(d) {
    const clean = (v) => (v == null || v === 'N/A' ? '' : String(v));
    return {
      cseries_number: clean(d.series_number),
      cmembers_name: clean(d.member_name), cpatients_name: clean(d.patient_name),
      chospital_pmcc_no: clean(d.hospital_name), cclaims_type: clean(d.claim_type),
      cillness_code: clean(d.illness_code), ndenial_code: clean(d.denial_code),
      ddate_admission: clean(d.admission_date), ddate_discharge: clean(d.discharge_date),
      ddate_bas_received: clean(d.bas_received),
      ccase_number: clean(d.case_number), cstatus: clean(d.status),
    };
  }

  // A searchable modal table for a PhilHealth reference lookup (hospital / illness
  // / denial), matching the member/employee "Browse…" pickers. Server-side search
  // keeps it fast even for the 4,696-row illness list. Resolves to the chosen row.
  function pickRef(ref) {
    return picker({
      title: ref.title,
      placeholder: 'Search by code or name',
      recent: () => `${ref.endpoint}?limit=30`,
      search: (q) => `${ref.endpoint}?q=${encodeURIComponent(q)}&limit=50`,
      columns: [
        { header: ref.valueHeader, value: (r) => r[ref.value] },
        { header: ref.labelHeader, value: (r) => r[ref.label] },
      ],
    });
  }

  function openClaimForm(prefill, claimId) {
    const v = prefill || {};
    const bodyHTML = '<form class="member-form" id="claimForm"><div class="grid-2">' +
      CLAIM_FIELDS.map((f) => {
        const val = v[f.name] != null ? String(v[f.name]) : '';
        let input;
        if (f.type === 'select') {
          input = `<select class="auth-input" name="${f.name}">` +
            f.options.map((o) => `<option value="${o}" ${o === val ? 'selected' : ''}>${o || '—'}</option>`).join('') + '</select>';
        } else {
          input = `<input class="auth-input" name="${f.name}" type="${f.type || 'text'}"${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''} value="${esc(val)}" />`;
        }
        return `<div class="auth-field"><label>${esc(f.label)}</label>${input}</div>`;
      }).join('') + '</div>' +
      '<p class="auth-help">Leave Series No. blank to auto-generate. Enter a Member ID to auto-fill the member name.</p></form>';

    const entry = modal.open({
      title: claimId ? `Edit claim #${claimId}` : 'Add new claim',
      bodyHTML,
      size: 'lg',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: claimId ? 'Save changes' : 'Create claim', variant: 'primary', closeOnClick: false, onClick: () => submitClaim(claimId, entry) },
      ],
    });

    // Auto-fill member name from Member ID (reduces retyping / typos).
    const form = document.getElementById('claimForm');

    // Agents file claims but cannot set the CRC decision: force a new claim to
    // PENDING and disable the Status control for them.
    if (isAgent() && form?.elements?.cstatus) {
      if (!claimId) {
        form.elements.cstatus.value = 'PENDING';
      }
      form.elements.cstatus.disabled = true;
    }

    // Wire the PhilHealth reference fields (hospital / illness / denial) to a
    // "Browse…" modal table picker driven by the migrated legacy data. The input
    // holds the code; a small caption shows the chosen human-readable name.
    CLAIM_FIELDS.forEach((f) => {
      const input = form?.elements?.[f.name];
      if (!f.ref || !input) {
        return;
      }
      const caption = document.createElement('small');
      caption.className = 'auth-help';
      caption.style.display = 'block';
      input.parentNode.appendChild(caption);
      wirePicker({
        input,
        pick: () => pickRef(f.ref),
        getId: (r) => r[f.ref.value],
        getLabel: (r) => r[f.ref.label],
        labelEl: caption,
      });
    });

    const memberIdInput = form?.elements?.nmem_id;
    if (memberIdInput) {
      // Click-to-select member instead of typing the ID.
      wirePicker({ input: memberIdInput, kind: 'member', getId: (r) => r.nmem_id });
      memberIdInput.addEventListener('change', async () => {
        const id = memberIdInput.value.trim();
        if (!id) return;
        try {
          const p = await fetchJson(`/api/member-profile/${encodeURIComponent(id)}`);
          const full = [p.cmem_fname, p.cmem_mname, p.cmem_lname, p.cmem_suffix].filter(Boolean).join(' ').trim();
          if (full && form.elements.cmembers_name && !form.elements.cmembers_name.value.trim()) {
            form.elements.cmembers_name.value = full;
          }
          if (form.elements.cpatients_name && !form.elements.cpatients_name.value.trim()) {
            form.elements.cpatients_name.value = full;
          }
        } catch (error) {
          /* member not found — leave fields as-is */
        }
      });
    }
  }

  async function submitClaim(claimId, entry) {
    const form = document.getElementById('claimForm');
    const payload = {};
    CLAIM_FIELDS.forEach((f) => {
      const node = form.elements[f.name];
      let value = node ? node.value.trim() : '';
      if (value === '') { payload[f.name] = null; return; }
      payload[f.name] = f.type === 'number' ? Number(value) : value;
    });
    if (!payload.cseries_number && !payload.cmembers_name && !payload.cpatients_name) {
      await modal.alert({ title: 'Missing details', message: 'Enter at least a series number, member, or patient name.' });
      return;
    }
    try {
      await fetchJson(claimId ? `/api/claims/${claimId}` : '/api/claims', {
        method: claimId ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      entry.close(true);
      await Promise.all([loadSummary(), loadMode(activeMode, claimsSearchInput?.value.trim() || ''), loadEndorsers()]);
      toast(`Claim ${claimId ? 'updated' : 'created'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      toast(denied ? 'Employee login required to manage claims.' : 'The claim could not be saved.', { type: 'error' });
      await modal.alert({ title: denied ? 'Not permitted' : 'Save failed', message: denied ? 'Employee login required to manage claims.' : 'The claim could not be saved.' });
    }
  }

  async function editSelectedClaim() {
    if (!selectedClaimId) {
      await modal.alert({ title: 'No claim selected', message: 'Select a claim from the grid first.' });
      return;
    }
    try {
      const detail = await fetchJson(`/api/claims/${encodeURIComponent(selectedClaimId)}`);
      openClaimForm(summaryToForm(detail), selectedClaimId);
    } catch (error) {
      console.error(error);
      await modal.alert({ title: 'Load failed', message: 'Could not load the selected claim.' });
    }
  }

  async function deleteSelectedClaim() {
    if (!selectedClaimId) {
      await modal.alert({ title: 'No claim selected', message: 'Select a claim from the grid first.' });
      return;
    }
    const confirmed = await modal.confirm({
      title: `Delete claim #${selectedClaimId}`,
      message: 'This permanently deletes the claim and any linked CRC review. Continue?',
      confirmText: 'Delete claim', danger: true,
    });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/claims/${encodeURIComponent(selectedClaimId)}`, { method: 'DELETE' });
      const deletedId = selectedClaimId;
      selectedClaimId = null;
      await Promise.all([loadSummary(), loadMode(activeMode, claimsSearchInput?.value.trim() || ''), loadEndorsers()]);
      toast(`Claim #${deletedId} deleted.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      toast('The claim could not be deleted.', { type: 'error' });
      await modal.alert({ title: 'Delete failed', message: 'The claim could not be deleted.' });
    }
  }

  function parseCsv(text) {
    const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim().length);
    if (lines.length < 2) return [];
    const splitLine = (line) => {
      const out = []; let cur = ''; let inQ = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') { if (inQ && line[i + 1] === '"') { cur += '"'; i += 1; } else inQ = !inQ; }
        else if (ch === ',' && !inQ) { out.push(cur); cur = ''; }
        else cur += ch;
      }
      out.push(cur);
      return out;
    };
    const headers = splitLine(lines[0]).map((h) => h.trim());
    return lines.slice(1).map((line) => {
      const cells = splitLine(line);
      const obj = {};
      headers.forEach((h, i) => { const val = (cells[i] || '').trim(); if (val !== '') obj[h] = val; });
      return obj;
    });
  }

  function openImport() {
    const cols = CLAIM_FIELDS.map((f) => f.name).join(', ');
    const bodyHTML = `
      <p class="modal-message">Paste CSV with a header row. Recognized columns:</p>
      <p class="auth-help" style="word-break:break-word;">${esc(cols)}</p>
      <form class="member-form" id="claimImportForm">
        <div class="auth-field"><label for="claimCsvInput">CSV data</label>
        <textarea class="auth-input" id="claimCsvInput" rows="10" placeholder="cseries_number,cmembers_name,cpatients_name,cclaims_type&#10;SER-001,Juan Cruz,Maria Cruz,Regular"></textarea></div>
      </form>`;
    const entry = modal.open({
      title: 'Import claims from CSV',
      bodyHTML,
      size: 'lg',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: 'Import', variant: 'primary', closeOnClick: false, onClick: () => runImport(entry) },
      ],
    });
  }

  async function runImport(entry) {
    const text = document.getElementById('claimCsvInput')?.value || '';
    const claims = parseCsv(text);
    if (!claims.length) {
      await modal.alert({ title: 'Nothing to import', message: 'Provide a header row and at least one data row.' });
      return;
    }
    try {
      const result = await fetchJson('/api/claims/import', { method: 'POST', body: JSON.stringify({ claims }) });
      entry.close(true);
      await Promise.all([loadSummary(), loadMode(activeMode, claimsSearchInput?.value.trim() || ''), loadEndorsers()]);
      toast(`Imported ${result.created} claim(s).${result.failed ? ` ${result.failed} failed.` : ''}`, { type: result.failed ? 'info' : 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      toast(denied ? 'Employee login required to import claims.' : 'The import could not be completed.', { type: 'error' });
      await modal.alert({ title: denied ? 'Not permitted' : 'Import failed', message: denied ? 'Employee login required to import claims.' : 'The import could not be completed.' });
    }
  }

  highlightActiveView();
  wireMenuToggle();

  document.getElementById('claimAddButton')?.addEventListener('click', () => openClaimForm(null, null));
  document.getElementById('claimEditButton')?.addEventListener('click', editSelectedClaim);
  document.getElementById('claimDeleteButton')?.addEventListener('click', deleteSelectedClaim);
  document.getElementById('claimImportButton')?.addEventListener('click', openImport);

  let claimPanelEntry = null;
  function openClaimPanel(title) {
    if (claimPanelEntry) { return; }
    claimPanelEntry = modal.panel(document.getElementById('claimDetailPanel'), {
      title: title || 'Claim review', size: 'lg', onClose: () => { claimPanelEntry = null; },
    });
  }
  function closeClaimPanel() {
    if (claimPanelEntry) { claimPanelEntry.close(true); claimPanelEntry = null; }
  }

  // The Selected Claim detail + CRC form is shown as a modal (grid is full-width).
  if (claimsGridBody) {
    claimsGridBody.addEventListener('click', async (event) => {
      const row = event.target.closest('tr[data-claim-id]');
      if (row) {
        await loadClaimDetail(row.dataset.claimId);
        openClaimPanel(`Claim #${row.dataset.claimId}`);
      }
    });
  }

  document.getElementById('endorsers-grid-body')?.addEventListener('click', (event) => {
    const row = event.target.closest('[data-endorser]');
    if (row) {
      loadEndorserClaims(row.dataset.endorser, row.dataset.endorserName || 'Unknown');
    }
  });

  document.querySelectorAll('[data-claims-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      if (claimsPager) claimsPager.reset();
      loadMode(button.dataset.claimsMode, claimsSearchInput?.value.trim() || '');
    });
  });

  if (claimsSearchInput) {
    claimsSearchInput.addEventListener('input', () => {
      if (claimsPager) claimsPager.reset();
      loadMode(activeMode, claimsSearchInput.value.trim());
    });
  }

  claimsPager = createPager('claims-grid-body', () => loadMode(activeMode, claimsSearchInput?.value.trim() || ''), { initialSize: 50 });

  if (printClaimsButton) {
    printClaimsButton.addEventListener('click', () => window.Marmata.openPrintPreview({
      title: 'Claims Report',
      sourceEl: document.querySelector('.report-printable') || document.getElementById('claims-grid-body')?.closest('.table-wrap'),
    }));
  }

  const exportClaimsButton = document.getElementById('exportClaimsButton');
  if (exportClaimsButton) {
    exportClaimsButton.addEventListener('click', () => {
      const table = document.getElementById('claims-grid-body')?.closest('table');
      exportCsv('claims-report', tableToRows(table, { skipLastColumn: false }));
    });
  }

  if (claimsForm) {
    claimsForm.addEventListener('submit', submitClaimReview);
  }

  // Agents can file claims but never record a CRC decision, so the decision
  // Status control and the "Save CRC Review" action are disabled for them.
  if (isAgent()) {
    if (claimStatusInput) {
      claimStatusInput.disabled = true;
    }
    const saveCrcButton = claimsForm?.querySelector('button[type="submit"]');
    if (saveCrcButton) {
      saveCrcButton.disabled = true;
      saveCrcButton.title = 'Only the CRC (admin / regular employee) can record a decision';
    }
  }

  if (clearClaimsButton) {
    clearClaimsButton.addEventListener('click', clearForm);
  }

  Promise.all([
    loadSummary(),
    loadMode(getRequestedMode()),
    loadEndorsers(),
  ]).catch((error) => {
    console.error(error);
    setPanelState('claims-status', 'error', 'Claims failed');
  });
})();
