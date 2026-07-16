(function () {
  const {
    fetchJson, formatDate, formatMoney, joinName, initialsFromName,
    setFieldValue, setSummaryValue, setPanelState, highlightActiveView,
    wireMenuToggle, renderEmptyRow, getSession, getMemberId, toast, openPrintPreview,
    modal, saveSession,
  } = window.Marmata;

  // First-time members log in with their birthdate and are then REQUIRED to set a
  // real password before they can use the portal (non-dismissible modal).
  async function enforcePasswordSetup() {
    const session = getSession();
    if (!session || !session.mustSetPassword) {
      return;
    }
    await new Promise((resolve) => {
      const entry = modal.open({
        title: 'Set your password',
        dismissible: false,
        bodyHTML: `
          <p class="modal-message">Welcome! For your security, please set a password now to replace your birthdate login.</p>
          <div class="auth-field"><label for="mspNew">New password</label><input class="auth-input" id="mspNew" type="password" autocomplete="new-password" placeholder="At least 6 characters" /></div>
          <div class="auth-field"><label for="mspConfirm">Confirm password</label><input class="auth-input" id="mspConfirm" type="password" autocomplete="new-password" placeholder="Re-type password" /></div>
          <p class="auth-help" id="mspFeedback"></p>`,
        actions: [
          {
            label: 'Save password', variant: 'primary', closeOnClick: false,
            onClick: async () => {
              const np = document.getElementById('mspNew')?.value || '';
              const cf = document.getElementById('mspConfirm')?.value || '';
              const fb = document.getElementById('mspFeedback');
              const fail = (m) => { if (fb) { fb.textContent = m; fb.style.color = 'var(--shell-danger)'; } };
              if (np.length < 6) { fail('Password must be at least 6 characters.'); return; }
              if (np !== cf) { fail('Passwords do not match.'); return; }
              try {
                await fetchJson('/api/member/self/set-password', { method: 'POST', body: JSON.stringify({ new_password: np }) });
                const s = getSession(); if (s) { s.mustSetPassword = false; saveSession(s); }
                if (toast) toast('Password set — use it the next time you log in.', { type: 'success' });
                entry.close(true);
                resolve();
              } catch (error) {
                fail('Could not save your password. Please try again.');
              }
            },
          },
        ],
      });
    });
  }

  highlightActiveView();
  wireMenuToggle();

  const session = getSession();
  // A member ALWAYS uses their own session id — never a URL parameter — so the
  // portal can only ever show their own record (the backend enforces this too).
  const memberId = (session && session.role === 'member' && session.id)
    ? session.id
    : getMemberId();

  // Keep the loaded record around for the contact form and the SOA print.
  let currentProfile = null;
  let currentCollections = [];
  let currentPackages = [];

  function calcAge(birthdate) {
    if (!birthdate) return 'N/A';
    const b = new Date(birthdate);
    if (Number.isNaN(b.getTime())) return 'N/A';
    return `${Math.max(Math.floor((Date.now() - b.getTime()) / 31556926000), 0)} yrs`;
  }

  function renderProfile(p, collections) {
    const fullName = joinName([p.cmem_fname, p.cmem_mname, p.cmem_lname, p.cmem_suffix]) || 'Member';
    const welcome = document.getElementById('portal-welcome');
    if (welcome) welcome.textContent = `, ${p.cmem_fname || 'Member'}`;
    document.getElementById('portal-name').textContent = fullName;
    document.getElementById('portal-sub').textContent = `${p.cmem_status || 'Member'} · ${p.cpackage_name || 'No package'}`;
    document.getElementById('portal-avatar').textContent = initialsFromName(fullName);

    setFieldValue('p-id', p.nmem_id);
    setFieldValue('p-gender', p.cmem_gender);
    setFieldValue('p-civil', p.cmem_civilstatus);
    setFieldValue('p-bday', `${formatDate(p.dmem_birhdate)} (${calcAge(p.dmem_birhdate)})`);
    setFieldValue('p-contact', p.cmem_contactnumber1 || p.cmem_contactnumber2 || 'N/A');
    setFieldValue('p-address', joinName([p.cmem_houseblocknumber, p.cmem_street, p.cmem_brgy, p.cmem_city, p.cmem_province, p.cmem_zipcode]));
    setFieldValue('p-package', p.cpackage_name);
    setFieldValue('p-mdate', formatDate(p.dmem_dateofmembership));

    const paid = (collections || []).reduce((s, r) => s + Number(r.ncol_amount || 0), 0);
    const price = Number(p.npackage_price || 0);
    setSummaryValue('mstatus', p.cmem_status || 'N/A');
    setSummaryValue('mpaid', `PHP ${formatMoney(paid)}`);
    setSummaryValue('mbalance', `PHP ${formatMoney(Math.max(price - paid, 0))}`);
  }

  function renderPayments(rows) {
    const body = document.getElementById('portal-payments-body');
    if (!rows || !rows.length) { body.innerHTML = renderEmptyRow(6, 'No payments on record yet.'); return; }
    body.innerHTML = rows.map((r) => `
      <tr>
        <td>${r.ccol_or_number || 'N/A'}</td>
        <td>${r.package_name || 'N/A'}</td>
        <td>${formatMoney(r.ncol_amount)}</td>
        <td>${formatDate(r.dcol_or_date)}</td>
        <td>${r.c_comstatus || r.isrecieved || 'N/A'}</td>
        <td>${joinName([r.first_name, r.middle_name, r.last_name, r.suffix]) || 'N/A'}</td>
      </tr>`).join('');
  }

  function renderBeneficiaries(rows) {
    const body = document.getElementById('portal-beneficiaries-body');
    if (!rows || !rows.length) { body.innerHTML = renderEmptyRow(5, 'No beneficiaries linked to your account.'); return; }
    body.innerHTML = rows.map((r, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${joinName([r.cben_fname, r.cben_mname, r.cben_clname, r.cben_suffix]) || 'N/A'}</td>
        <td>${r.cben_relationship || 'N/A'}</td>
        <td>${r.cben_age ?? 'N/A'}${r.cben_ageindicator ? ` ${r.cben_ageindicator}` : ''}</td>
        <td>${r.cben_contact || 'N/A'}</td>
      </tr>`).join('');
  }

  function renderClaims(rows) {
    const body = document.getElementById('portal-claims-body');
    if (!body) return;
    if (!rows || !rows.length) { body.innerHTML = renderEmptyRow(5, 'No claims on record.'); return; }
    body.innerHTML = rows.map((r) => `
      <tr>
        <td>${r.cseries_number || 'N/A'}</td>
        <td>${r.patient_name || 'N/A'}</td>
        <td>${r.hospital_name || 'N/A'}</td>
        <td>${r.cstatus || 'N/A'}</td>
        <td>${r.endorsed_by_name || 'N/A'}</td>
      </tr>`).join('');
  }

  function renderPackages(rows) {
    const body = document.getElementById('portal-packages-body');
    if (!rows || !rows.length) { body.innerHTML = renderEmptyRow(6, 'No packages available right now.'); return; }
    window.__portalPackages = rows;
    body.innerHTML = rows.map((r) => `
      <tr>
        <td>${r.cpackage_name || 'N/A'}</td>
        <td>${formatMoney(r.npackage_price)}</td>
        <td>${formatMoney(r.cpackage_monthly_amount)}</td>
        <td>${formatMoney(r.cpackage_quarterly_amount)}</td>
        <td>${formatMoney(r.cpackage_annual_amount)}</td>
        <td><button class="primary-btn" type="button" data-request-package="${r.npackage_id}">Request Inquiry</button></td>
      </tr>`).join('');
  }

  // ---- Package inquiry requests (member -> office) ----
  function requestStatusStyle(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'approved') return 'background:#dcfce7;color:#166534;';
    if (s === 'declined') return 'background:#fee2e2;color:#991b1b;';
    if (s === 'contacted') return 'background:#dbeafe;color:#1e40af;';
    return 'background:#fef9c3;color:#854d0e;'; // Pending
  }

  function renderMyRequests(rows) {
    const body = document.getElementById('portal-requests-body');
    if (!body) return;
    if (!rows || !rows.length) { body.innerHTML = renderEmptyRow(6, 'You have not requested any package inquiries yet.'); return; }
    body.innerHTML = rows.map((r, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${r.package_name || 'N/A'}</td>
        <td>${r.cmode_payment || 'Any'}</td>
        <td><span class="assign-status-tag" style="${requestStatusStyle(r.cstatus)}">${r.cstatus || 'Pending'}</span></td>
        <td>${formatDate(r.dcreated)}</td>
        <td>${r.dreviewed ? formatDate(r.dreviewed) : '—'}</td>
      </tr>`).join('');
  }

  function openRequestModal(pkg) {
    if (!pkg) return;
    const esc = modal.escapeHtml;
    const bodyHTML = `
      <p class="modal-message">Request an inquiry for <strong>${esc(pkg.cpackage_name || 'this package')}</strong> (${formatMoney(pkg.npackage_price)}). The office will call you to confirm.</p>
      <div class="auth-field"><label for="reqMode">Preferred Payment Scheme</label>
        <select class="auth-input" id="reqMode">
          <option value="">No preference</option>
          <option value="Monthly">Monthly (${formatMoney(pkg.cpackage_monthly_amount)})</option>
          <option value="Quarterly">Quarterly (${formatMoney(pkg.cpackage_quarterly_amount)})</option>
          <option value="Annual">Annual (${formatMoney(pkg.cpackage_annual_amount)})</option>
        </select>
      </div>
      <div class="auth-field"><label for="reqMessage">Message (optional)</label>
        <textarea class="auth-input" id="reqMessage" rows="3" placeholder="Anything you'd like the office to know"></textarea>
      </div>`;
    const entry = modal.open({
      title: 'Request Package Inquiry',
      bodyHTML,
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: 'Send Request', variant: 'primary', closeOnClick: false,
          onClick: () => submitRequest(pkg.npackage_id, entry) },
      ],
    });
  }

  async function submitRequest(packageId, entry) {
    const mode = document.getElementById('reqMode')?.value || null;
    const message = (document.getElementById('reqMessage')?.value || '').trim() || null;
    try {
      await fetchJson('/api/member/self/package-requests', {
        method: 'POST',
        body: JSON.stringify({ npackage_id: Number(packageId), cmode_payment: mode, cmessage: message }),
      });
      entry.close(true);
      if (toast) toast('Your inquiry request was sent. The office will call you to confirm.', { type: 'success' });
      await load();
    } catch (error) {
      console.error(error);
      const msg = String(error && error.message);
      if (msg.includes('409')) {
        if (toast) toast('You already have an open request for this package.', { type: 'error' });
      } else {
        if (toast) toast('Could not send your request. Please try again.', { type: 'error' });
      }
    }
  }

  // ---- Editable contact details (the only thing a member may change) ----
  const CONTACT_FIELDS = {
    'mc-contact1': 'cmem_contactnumber1',
    'mc-contact2': 'cmem_contactnumber2',
    'mc-house': 'cmem_houseblocknumber',
    'mc-street': 'cmem_street',
    'mc-village': 'cmem_sub_village',
    'mc-brgy': 'cmem_brgy',
    'mc-city': 'cmem_city',
    'mc-province': 'cmem_province',
  };

  function fillContactForm(p) {
    Object.entries(CONTACT_FIELDS).forEach(([inputId, column]) => {
      const node = document.getElementById(inputId);
      if (node) node.value = p && p[column] != null ? String(p[column]).trim() : '';
    });
  }

  function contactFeedback(message, isError) {
    const el = document.getElementById('portalContactFeedback');
    if (el) { el.textContent = message; el.style.color = isError ? 'var(--shell-danger)' : ''; }
  }

  async function saveContact(event) {
    event.preventDefault();
    const body = {};
    Object.entries(CONTACT_FIELDS).forEach(([inputId, column]) => {
      const node = document.getElementById(inputId);
      body[column] = node ? node.value.trim() || null : null;
    });
    contactFeedback('Saving your contact details...', false);
    try {
      // The backend takes the member id from the session token, never the body.
      await fetchJson('/api/member/self/contact', { method: 'PUT', body: JSON.stringify(body) });
      contactFeedback('Your contact details have been updated.', false);
      if (toast) toast('Contact details updated.', { type: 'success' });
      await load();
    } catch (error) {
      console.error(error);
      contactFeedback('Sorry, we could not save your contact details. Please try again or contact a MAR-MATA employee.', true);
      if (toast) toast('Could not update contact details.', { type: 'error' });
    }
  }

  // ---- Community dashboard: system-wide membership counts ----
  function renderCommunityStats(stats) {
    const s = stats || {};
    setSummaryValue('c_total_members', s.total_members ?? '--');
    setSummaryValue('c_new_week', s.new_members_week ?? '--');
    setSummaryValue('c_new_month', s.new_members_month ?? '--');
    setSummaryValue('c_new_year', s.new_members_year ?? '--');
  }

  // ---- My Personal Data Sheet (editable once a month) ----
  const PDS_FIELDS = {
    'pd-gender': 'cmem_gender',
    'pd-civil': 'cmem_civilstatus',
    'pd-bday': 'dmem_birhdate',
    'pd-pob': 'cmem_placeofbirth',
    'pd-height': 'cmem_height',
    'pd-weight': 'cmem_weight',
    'pd-citizenship': 'ccitizenship',
    'pd-bloodtype': 'cbloodtype',
    'pd-gsis': 'cgsis_no',
    'pd-pagibig': 'cpagibig_no',
    'pd-philhealth': 'cphilhealth_no',
    'pd-sss': 'csss_no',
    'pd-tin': 'ctin_no',
  };

  function pdsFeedback(message, isError) {
    const el = document.getElementById('portalPdsFeedback');
    if (el) { el.textContent = message; el.style.color = isError ? 'var(--shell-danger)' : ''; }
  }

  function setPdsLocked(locked, nextDate) {
    const save = document.getElementById('portalPdsSave');
    Object.keys(PDS_FIELDS).forEach((id) => { const n = document.getElementById(id); if (n) n.disabled = locked; });
    if (save) save.disabled = locked;
    if (locked) {
      pdsFeedback(`Already updated this month. You can edit your Personal Data Sheet again on ${nextDate || 'next month'}.`, false);
    } else {
      pdsFeedback('You may update your Personal Data Sheet once a month. Contact number and address are updated below at any time.', false);
    }
  }

  function fillPdsForm(p) {
    if (!p) return;
    Object.entries(PDS_FIELDS).forEach(([id, column]) => {
      const node = document.getElementById(id);
      if (node) node.value = p[column] != null ? String(p[column]).trim() : '';
    });
    setPdsLocked(Boolean(p.pds_locked), p.pds_next_edit_date);
  }

  async function savePds(event) {
    event.preventDefault();
    const body = {};
    Object.entries(PDS_FIELDS).forEach(([id, column]) => {
      const node = document.getElementById(id);
      body[column] = node ? node.value.trim() || null : null;
    });
    pdsFeedback('Saving your Personal Data Sheet...', false);
    try {
      await fetchJson('/api/member/self/pds', { method: 'PUT', body: JSON.stringify(body) });
      pdsFeedback('Your Personal Data Sheet has been updated.', false);
      if (toast) toast('Personal Data Sheet updated.', { type: 'success' });
      await load();
    } catch (error) {
      console.error(error);
      const msg = String(error && error.message);
      if (msg.includes('429')) {
        pdsFeedback('Your Personal Data Sheet can only be edited once a month. Please try again next month.', true);
        if (toast) toast('You can only edit your Personal Data Sheet once a month.', { type: 'error' });
        await load();
      } else {
        pdsFeedback('Sorry, we could not save your Personal Data Sheet. Please try again or contact a MAR-MATA employee.', true);
        if (toast) toast('Could not update your Personal Data Sheet.', { type: 'error' });
      }
    }
  }

  // ---- PDS Parts II-IV: the same records employees keep, member-scoped ----
  // pk is 'nid' (member PDS tables). Field names match the backend whitelist.
  const MEMBER_PDS_SECTION_DEFS = {
    family: { label: 'Family Background', pk: 'nid', cols: ['csurname', 'cfname', 'crelationship', 'dbirthdate'], fields: [
      { name: 'csurname', label: 'Surname', required: true }, { name: 'cfname', label: 'First Name', required: true },
      { name: 'cmname', label: 'Middle Name' }, { name: 'csuffix', label: 'Suffix' },
      { name: 'crelationship', label: 'Relationship', required: true }, { name: 'dbirthdate', label: 'Birth Date', type: 'date' },
      { name: 'coccupation', label: 'Occupation' }, { name: 'cemployer_busines_name', label: 'Employer / Business' },
      { name: 'cbusiness_address', label: 'Business Address' }, { name: 'ctelephone_number', label: 'Telephone' } ] },
    education: { label: 'Educational Background', pk: 'nid', cols: ['clevel_name', 'cschool_name', 'ceducation_degree', 'nyear_graduated'], fields: [
      { name: 'clevel_name', label: 'Level', required: true }, { name: 'cschool_name', label: 'School', required: true },
      { name: 'ceducation_degree', label: 'Degree / Course' }, { name: 'dfrom', label: 'From', type: 'date' },
      { name: 'dto', label: 'To', type: 'date' }, { name: 'nyear_graduated', label: 'Year Graduated' },
      { name: 'chonor_received', label: 'Honors Received' }, { name: 'nunit_earn', label: 'Units Earned' } ] },
    eligibility: { label: 'Civil Service Eligibility', pk: 'nid', cols: ['celigibility', 'nrating', 'clicense_no'], fields: [
      { name: 'celigibility', label: 'Eligibility', required: true }, { name: 'nrating', label: 'Rating', type: 'number' },
      { name: 'ddate_exam', label: 'Exam Date', type: 'date' }, { name: 'cplace_exam', label: 'Place of Exam' },
      { name: 'clicense_no', label: 'License No.' }, { name: 'clicense_datevalidity', label: 'License Validity', type: 'date' } ] },
    work: { label: 'Work Experience', pk: 'nid', cols: ['cposition_title', 'compony_name', 'cstatus_appointment'], fields: [
      { name: 'cposition_title', label: 'Position Title', required: true }, { name: 'compony_name', label: 'Company', required: true },
      { name: 'ddate_from', label: 'From', type: 'date' }, { name: 'ddate_to', label: 'To', type: 'date' },
      { name: 'nmonthly_salary', label: 'Monthly Salary', type: 'number' }, { name: 'csalary_grade', label: 'Salary Grade' },
      { name: 'cstatus_appointment', label: 'Appointment Status' }, { name: 'cisgoverment_service', label: 'Gov Service (Yes/No)' } ] },
    voluntary: { label: 'Voluntary Work', pk: 'nid', cols: ['corganization_address', 'corg_position', 'norg_numhours'], fields: [
      { name: 'corganization_address', label: 'Organization / Address', required: true }, { name: 'corg_position', label: 'Position' },
      { name: 'dorg_datefrom', label: 'From', type: 'date' }, { name: 'dorg_dateto', label: 'To', type: 'date' },
      { name: 'norg_numhours', label: 'Number of Hours', type: 'number' } ] },
    training: { label: 'Training Programs', pk: 'nid', cols: ['ctraining_description', 'ctraining_type', 'ctraining_numberhours'], fields: [
      { name: 'ctraining_description', label: 'Title / Description', required: true }, { name: 'ctraining_conducted', label: 'Conducted By' },
      { name: 'dtraining_datefrom', label: 'From', type: 'date' }, { name: 'dtraining_dateto', label: 'To', type: 'date' },
      { name: 'ctraining_numberhours', label: 'Number of Hours', type: 'number' }, { name: 'ctraining_type', label: 'Type' } ] },
    otherinfo: { label: 'Other Information', pk: 'nid', cols: ['cspecialskills', 'cnonacademic', 'corganization'], fields: [
      { name: 'cspecialskills', label: 'Special Skills & Hobbies', type: 'textarea' }, { name: 'cnonacademic', label: 'Non-Academic Distinctions', type: 'textarea' },
      { name: 'corganization', label: 'Membership in Organizations', type: 'textarea' } ] },
    references: { label: 'Character References', pk: 'nid', cols: ['crefname', 'creflname', 'ccontact_number'], fields: [
      { name: 'crefname', label: 'First Name', required: true }, { name: 'crefmname', label: 'Middle Name' },
      { name: 'creflname', label: 'Last Name', required: true }, { name: 'csuffix', label: 'Suffix' },
      { name: 'caddress', label: 'Address' }, { name: 'ccontact_number', label: 'Contact Number' } ] },
    govid: { label: 'Government-Issued ID', pk: 'nid', cols: ['cgov_issued_iddesc', 'cgov_idnumber', 'dpalce_issuance'], fields: [
      { name: 'cgov_issued_iddesc', label: 'ID Type', required: true }, { name: 'cgov_idnumber', label: 'ID Number', required: true },
      { name: 'dpalce_issuance', label: 'Place of Issuance' } ] },
  };

  function currentPdsSectionKey() {
    return document.getElementById('memberPdsSectionSelect')?.value || 'family';
  }

  function memberSectionFeedback(message, isError) {
    const node = document.getElementById('memberPdsSectionFeedback');
    if (node) { node.textContent = message; node.style.color = isError ? 'var(--shell-danger)' : ''; }
  }

  async function loadMemberSection() {
    const key = currentPdsSectionKey();
    const def = MEMBER_PDS_SECTION_DEFS[key];
    const head = document.getElementById('member-pds-section-head');
    const bodyEl = document.getElementById('member-pds-section-body');
    if (!def || !head || !bodyEl) return;

    head.innerHTML = '<tr>' + def.cols.map((c) => {
      const field = def.fields.find((f) => f.name === c);
      return `<th>${field ? field.label : c}</th>`;
    }).join('') + '<th>Actions</th></tr>';

    memberSectionFeedback('Loading entries...', false);
    try {
      const rows = await fetchJson(`/api/member/self/pds-sections/${encodeURIComponent(key)}`);
      if (!rows.length) {
        bodyEl.innerHTML = `<tr><td colspan="${def.cols.length + 1}">No ${def.label.toLowerCase()} entries yet.</td></tr>`;
      } else {
        bodyEl.innerHTML = rows.map((row) => {
          const cells = def.cols.map((c) => `<td>${row[c] == null || row[c] === '' ? 'N/A' : String(row[c])}</td>`).join('');
          return `<tr>${cells}<td><div class="member-row-actions">
            <button class="ghost-btn" type="button" data-member-section-edit="${row[def.pk]}">Edit</button>
            <button class="ghost-btn" type="button" data-member-section-delete="${row[def.pk]}">Delete</button>
          </div></td></tr>`;
        }).join('');
      }
      window.__memberPdsRows = rows;
      memberSectionFeedback(`${rows.length} ${def.label.toLowerCase()} entr${rows.length === 1 ? 'y' : 'ies'}.`, false);
    } catch (error) {
      console.error(error);
      bodyEl.innerHTML = `<tr><td colspan="${def.cols.length + 1}">Unable to load entries.</td></tr>`;
      memberSectionFeedback('Failed to load entries.', true);
    }
  }

  function openMemberSectionForm(row) {
    const key = currentPdsSectionKey();
    const def = MEMBER_PDS_SECTION_DEFS[key];
    const esc = modal.escapeHtml;
    const bodyHTML = '<form class="member-form" id="memberPdsSectionForm"><div class="grid-2">' +
      def.fields.map((f) => {
        const val = row && row[f.name] != null ? String(row[f.name]) : '';
        const input = f.type === 'textarea'
          ? `<textarea class="auth-input" name="${f.name}" rows="3">${esc(val)}</textarea>`
          : `<input class="auth-input" name="${f.name}" type="${f.type || 'text'}" value="${esc(val)}" ${f.required ? 'required' : ''} />`;
        return `<div class="auth-field"><label>${esc(f.label)}${f.required ? ' *' : ''}</label>${input}</div>`;
      }).join('') + '</div></form>';

    const entry = modal.open({
      title: `${row ? 'Edit' : 'Add'} ${def.label} entry`,
      bodyHTML,
      size: 'lg',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: row ? 'Save changes' : 'Add entry', variant: 'primary', closeOnClick: false,
          onClick: () => submitMemberSection(key, def, row, entry) },
      ],
    });
  }

  async function submitMemberSection(key, def, row, entry) {
    const form = document.getElementById('memberPdsSectionForm');
    if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
    const payload = {};
    def.fields.forEach((f) => {
      const node = form.elements[f.name];
      payload[f.name] = node ? (node.value || '').trim() || null : null;
    });

    const isUpdate = Boolean(row && row[def.pk] != null);
    const url = isUpdate
      ? `/api/member/self/pds-sections/${encodeURIComponent(key)}/${encodeURIComponent(row[def.pk])}`
      : `/api/member/self/pds-sections/${encodeURIComponent(key)}`;

    try {
      await fetchJson(url, { method: isUpdate ? 'PUT' : 'POST', body: JSON.stringify(payload) });
      entry.close(true);
      await loadMemberSection();
      memberSectionFeedback(`${def.label} entry ${isUpdate ? 'updated' : 'added'}.`, false);
      if (toast) toast(`${def.label} entry ${isUpdate ? 'updated' : 'added'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      if (toast) toast('The entry could not be saved.', { type: 'error' });
      await modal.alert({ title: 'Save failed', message: 'Check the required (*) fields and try again.' });
    }
  }

  async function deleteMemberSectionRow(rowId) {
    const key = currentPdsSectionKey();
    const def = MEMBER_PDS_SECTION_DEFS[key];
    const confirmed = await modal.confirm({
      title: `Delete ${def.label} entry`,
      message: `Permanently delete this ${def.label.toLowerCase()} entry?`,
      confirmText: 'Delete entry', danger: true,
    });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/member/self/pds-sections/${encodeURIComponent(key)}/${encodeURIComponent(rowId)}`, { method: 'DELETE' });
      await loadMemberSection();
      memberSectionFeedback(`${def.label} entry deleted.`, false);
      if (toast) toast(`${def.label} entry deleted.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      if (toast) toast('The entry could not be deleted.', { type: 'error' });
    }
  }

  // ---- Notifications (payments, inquiries, package status) ----
  const NOTIF_ICON = { payment: '💰', inquiry: '📦', package: '🏷️' };

  function setUnreadBadge(count) {
    const badge = document.getElementById('portalNotifBadge');
    const header = document.getElementById('notifHeaderCount');
    const n = Number(count || 0);
    if (badge) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.hidden = n === 0;
    }
    if (header) {
      header.textContent = n ? `${n} new` : '';
      header.hidden = n === 0;
    }
  }

  function renderNotifications(data) {
    const list = document.getElementById('portal-notifications-list');
    if (!list) return;
    const items = (data && data.items) || [];
    setUnreadBadge(data ? data.unread : 0);
    if (!items.length) {
      list.innerHTML = '<p class="auth-help">You have no notifications yet.</p>';
      return;
    }
    const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    list.innerHTML = items.map((n) => {
      const unread = !n.is_read;
      const icon = NOTIF_ICON[n.ccategory] || '🔔';
      return `
        <div class="detail-card" data-notif-id="${n.nnotif_id}" data-notif-link="${esc(n.clink || '')}"
             style="cursor:pointer;margin-bottom:0.5rem;padding:0.75rem 1rem;border-left:4px solid ${unread ? '#2563eb' : 'transparent'};${unread ? 'background:rgba(37,99,235,0.06);' : ''}">
          <div style="display:flex;gap:0.75rem;align-items:flex-start;">
            <span style="font-size:1.25rem;" aria-hidden="true">${icon}</span>
            <div style="flex:1;">
              <strong>${esc(n.ctitle)}${unread ? ' <span style="color:#2563eb;font-size:0.75rem;">● new</span>' : ''}</strong>
              <div class="auth-help" style="margin:2px 0;">${esc(n.cmessage || '')}</div>
              <div class="auth-help" style="font-size:0.75rem;">${esc(n.dcreated || '')}</div>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  async function loadNotifications() {
    try {
      const data = await fetchJson('/api/member/self/notifications?limit=50');
      window.__notifData = data;
      renderNotifications(data);
    } catch (error) {
      console.error(error);
    }
  }

  async function markNotificationsRead(ids) {
    try {
      await fetchJson('/api/member/self/notifications/mark-read', {
        method: 'POST',
        body: JSON.stringify(ids && ids.length ? { ids } : { all: true }),
      });
      await loadNotifications();
    } catch (error) {
      console.error(error);
    }
  }

  // ---- Print my Statement of Account (uses the shared print-preview window) ----
  function printMySoa() {
    if (!currentProfile) {
      if (toast) toast('Your records are still loading — please try again in a moment.', { type: 'error' });
      return;
    }
    const p = currentProfile;
    const rows = currentCollections || [];
    const fullName = joinName([p.cmem_fname, p.cmem_mname, p.cmem_lname, p.cmem_suffix]) || `Member ${p.nmem_id}`;
    const price = Number(p.npackage_price || 0);
    const paid = rows.reduce((s, r) => s + Number(r.ncol_amount || 0), 0);
    const balance = Math.max(price - paid, 0);
    const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const bodyRows = rows.length
      ? rows.map((r, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${esc(r.ccol_or_number || 'N/A')}</td>
            <td>${esc(r.package_name || 'N/A')}</td>
            <td>${esc(r.payment_type || 'Contribution')}</td>
            <td class="num">${formatMoney(r.ncol_amount)}</td>
            <td>${formatDate(r.dcol_or_date)}</td>
            <td>${esc(r.isrecieved || r.c_comstatus || 'N/A')}</td>
            <td>${esc(joinName([r.first_name, r.middle_name, r.last_name, r.suffix]) || 'N/A')}</td>
          </tr>`).join('')
      : '<tr><td colspan="8" style="text-align:center;">No payment transactions recorded.</td></tr>';

    const styles = `
      .head { border-bottom: 3px double #0f4c81; padding-bottom: 12px; margin-bottom: 18px; }
      .head h1 { color: #0f4c81; letter-spacing: 1px; margin: 0; font-size: 20px; }
      .head h2 { margin: 2px 0 0; font-weight: 600; font-size: 15px; color: #334155; }
      .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; font-size: 13px; margin: 14px 0 18px; }
      .meta span { color: #475569; }
      td.num, th.num { text-align: right; }
      .totals { margin-top: 16px; font-size: 14px; text-align: right; }`;

    const body = `
      <div class="head">
        <h1>MAR MATA II FUNERAL LAY AWAY</h1>
        <h2>STATEMENT OF ACCOUNT</h2>
      </div>
      <div class="meta">
        <div><span>Member:</span> <strong>${esc(fullName)}</strong></div>
        <div><span>Member ID:</span> <strong>${esc(p.nmem_id)}</strong></div>
        <div><span>Package:</span> <strong>${esc(p.cpackage_name || 'N/A')}</strong></div>
        <div><span>Contract Price:</span> <strong>PHP ${formatMoney(price)}</strong></div>
        <div><span>Membership Date:</span> <strong>${formatDate(p.dmem_dateofmembership)}</strong></div>
        <div><span>Account Status:</span> <strong>${esc(p.cmem_status || 'N/A')}</strong></div>
      </div>
      <table>
        <thead><tr><th>#</th><th>OR No.</th><th>Package</th><th>Payment Type</th><th class="num">Amount</th><th>Date</th><th>Status</th><th>Collector</th></tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>
      <div class="totals">
        <div>Total Paid: <strong>PHP ${formatMoney(paid)}</strong></div>
        <div>Remaining Balance: <strong>PHP ${formatMoney(balance)}</strong></div>
      </div>`;

    if (openPrintPreview) {
      openPrintPreview({ title: `Statement of Account — ${fullName}`, brandHeader: false, styles, html: body });
    }
  }

  // Full "Account Statement & Details" — personal details, packages, and payment history in one printout.
  function printMyAccountStatement() {
    if (!currentProfile) {
      if (toast) toast('Your records are still loading — please try again in a moment.', { type: 'error' });
      return;
    }
    const p = currentProfile;
    const payments = currentCollections || [];
    const packages = currentPackages || [];
    const fullName = joinName([p.cmem_fname, p.cmem_mname, p.cmem_lname, p.cmem_suffix]) || `Member ${p.nmem_id}`;
    const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const accountStatus = p.cmem_status || 'N/A';
    const isRendered = String(accountStatus).trim().toLowerCase() === 'rendered';

    const address = [p.cmem_houseblocknumber, p.cmem_street, p.cmem_sub_village, p.cmem_brgy, p.cmem_city, p.cmem_province, p.cmem_zipcode]
      .filter((x) => x && String(x).trim()).map(esc).join(', ') || 'N/A';
    const infoRow = (label, value) => `<div><span>${label}:</span> <strong>${esc(value || 'N/A')}</strong></div>`;

    const pkgRows = packages.length
      ? packages.map((mp) => `
          <tr>
            <td>${esc(mp.package_name || 'N/A')}</td>
            <td>${esc(mp.cmem_status || 'Active')}</td>
            <td class="num">${formatMoney(mp.package_price)}</td>
            <td class="num">${formatMoney(mp.total_paid)}</td>
            <td class="num">${formatMoney(mp.balance)}</td>
          </tr>`).join('')
      : '<tr><td colspan="5" style="text-align:center;">No packages on record.</td></tr>';

    const totalPaidAll = payments.reduce((s, r) => s + Number(r.ncol_amount || 0), 0);
    const payRows = payments.length
      ? payments.map((r, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${esc(r.ccol_or_number || 'N/A')}</td>
            <td>${esc(r.package_name || 'N/A')}</td>
            <td>${esc(r.payment_type || 'Contribution')}</td>
            <td class="num">${formatMoney(r.ncol_amount)}</td>
            <td>${formatDate(r.dcol_or_date)}</td>
            <td>${esc(r.isrecieved || r.c_comstatus || 'N/A')}</td>
            <td>${esc(joinName([r.first_name, r.middle_name, r.last_name, r.suffix]) || 'N/A')}</td>
          </tr>`).join('')
      : '<tr><td colspan="8" style="text-align:center;">No payment transactions recorded.</td></tr>';

    const styles = `
      .head { border-bottom: 3px double #0f4c81; padding-bottom: 12px; margin-bottom: 16px; position: relative; }
      .head h1 { color: #0f4c81; letter-spacing: 1px; margin: 0; font-size: 20px; }
      .head h2 { margin: 2px 0 0; font-weight: 600; font-size: 15px; color: #334155; }
      .status-stamp { position: absolute; top: 0; right: 0; border: 3px solid #b91c1c; color: #b91c1c;
        font-weight: 800; letter-spacing: 2px; text-transform: uppercase; padding: 6px 16px; border-radius: 6px; transform: rotate(6deg); font-size: 16px; }
      .sec-title { margin: 18px 0 6px; font-size: 13px; font-weight: 700; color: #0f4c81; text-transform: uppercase; letter-spacing: 1px; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 24px; font-size: 12.5px; }
      .grid span, .meta span { color: #475569; }
      .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 24px; font-size: 13px; margin: 8px 0; }
      td.num, th.num { text-align: right; }
      .totals { margin-top: 12px; font-size: 14px; text-align: right; }`;

    const body = `
      <div class="head">
        ${isRendered ? '<div class="status-stamp">Rendered</div>' : ''}
        <h1>MAR MATA II FUNERAL LAY AWAY</h1>
        <h2>ACCOUNT STATEMENT &amp; DETAILS</h2>
      </div>
      <div class="meta">
        <div><span>Member:</span> <strong>${esc(fullName)}</strong></div>
        <div><span>Member ID:</span> <strong>${esc(p.nmem_id)}</strong></div>
        <div><span>Account Status:</span> <strong>${esc(accountStatus)}</strong></div>
        <div><span>Membership Date:</span> <strong>${formatDate(p.dmem_dateofmembership)}</strong></div>
      </div>

      <div class="sec-title">Personal Information</div>
      <div class="grid">
        ${infoRow('Gender', p.cmem_gender)}
        ${infoRow('Civil Status', p.cmem_civilstatus)}
        ${infoRow('Birth Date', formatDate(p.dmem_birhdate))}
        ${infoRow('Place of Birth', p.cmem_placeofbirth)}
        ${infoRow('Contact No.', p.cmem_contactnumber1 || p.cmem_contactnumber2)}
        ${infoRow('Height', p.cmem_height)}
        ${infoRow('Weight', p.cmem_weight)}
        ${infoRow('Citizenship', p.ccitizenship)}
        ${infoRow('Blood Type', p.cbloodtype)}
        ${infoRow('GSIS No.', p.cgsis_no)}
        ${infoRow('Pag-IBIG No.', p.cpagibig_no)}
        ${infoRow('PhilHealth No.', p.cphilhealth_no)}
        ${infoRow('SSS No.', p.csss_no)}
        ${infoRow('TIN', p.ctin_no)}
        ${infoRow('Membership', (p.cmem_membership_type || 'old') === 'new' ? 'New Member' : 'Old Member')}
      </div>

      <div class="sec-title">Address</div>
      <div class="grid"><div style="grid-column:1/-1;"><strong>${address}</strong></div></div>

      <div class="sec-title">Packages Owned</div>
      <table>
        <thead><tr><th>Package</th><th>Status</th><th class="num">Contract Price</th><th class="num">Total Paid</th><th class="num">Balance</th></tr></thead>
        <tbody>${pkgRows}</tbody>
      </table>

      <div class="sec-title">Payment History (Statement of Account)</div>
      <table>
        <thead><tr><th>#</th><th>OR No.</th><th>Package</th><th>Type</th><th class="num">Amount</th><th>Date</th><th>Status</th><th>Collector</th></tr></thead>
        <tbody>${payRows}</tbody>
      </table>
      <div class="totals">Total Paid (all packages): <strong>PHP ${formatMoney(totalPaidAll)}</strong></div>`;

    if (openPrintPreview) {
      openPrintPreview({ title: `Account Statement & Details — ${fullName}`, brandHeader: false, styles, html: body });
    }
  }

  async function load() {
    if (!memberId) {
      setPanelState('portal', 'error', 'No member session');
      return;
    }
    setPanelState('portal', 'loading', 'Loading your records...');
    try {
      const [profile, collections, beneficiaries, claims, packages, ownedPackages, communityStats, myRequests] = await Promise.all([
        fetchJson(`/api/member-profile/${encodeURIComponent(memberId)}`),
        fetchJson(`/api/member-collections/${encodeURIComponent(memberId)}`),
        fetchJson(`/api/member-beneficiaries/${encodeURIComponent(memberId)}`),
        fetchJson(`/api/member-claims/${encodeURIComponent(memberId)}`).catch(() => []),
        fetchJson('/api/packages/recent?limit=50'),
        fetchJson(`/api/member-packages/${encodeURIComponent(memberId)}`).catch(() => []),
        fetchJson('/api/member/community-stats').catch(() => null),
        fetchJson('/api/member/self/package-requests').catch(() => []),
      ]);
      currentProfile = profile;
      currentCollections = collections || [];
      currentPackages = ownedPackages || [];
      renderProfile(profile, collections);
      renderCommunityStats(communityStats);
      fillPdsForm(profile);
      loadMemberSection();
      fillContactForm(profile);
      renderPayments(collections);
      renderClaims(claims);
      renderBeneficiaries(beneficiaries);
      renderPackages(packages);
      renderMyRequests(myRequests);
      loadNotifications();
      setPanelState('portal', 'ready', 'Your records are up to date');
    } catch (error) {
      console.error(error);
      setPanelState('portal', 'error', 'Unable to load your records');
    }
  }

  document.getElementById('portal-packages-body')?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-request-package]');
    if (!btn) return;
    const rows = window.__portalPackages || [];
    const pkg = rows.find((r) => String(r.npackage_id) === btn.dataset.requestPackage);
    openRequestModal(pkg || null);
  });
  // Notifications: bell scrolls to the panel; clicking a notification marks it read
  // and jumps to the related section.
  document.getElementById('portalNotifBell')?.addEventListener('click', () => {
    document.getElementById('notifications')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('notifMarkAllButton')?.addEventListener('click', () => markNotificationsRead(null));
  document.getElementById('notifRefreshButton')?.addEventListener('click', loadNotifications);
  document.getElementById('portal-notifications-list')?.addEventListener('click', (event) => {
    const card = event.target.closest('[data-notif-id]');
    if (!card) return;
    const id = Number(card.dataset.notifId);
    const link = card.dataset.notifLink;
    const data = window.__notifData;
    const item = data && data.items && data.items.find((n) => n.nnotif_id === id);
    if (item && !item.is_read) markNotificationsRead([id]);
    if (link && link.startsWith('#')) {
      document.querySelector(link)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  // Keep the badge fresh while the portal is open.
  setInterval(loadNotifications, 60000);

  document.getElementById('portalContactForm')?.addEventListener('submit', saveContact);
  document.getElementById('portalContactReset')?.addEventListener('click', () => fillContactForm(currentProfile));
  document.getElementById('portalPdsForm')?.addEventListener('submit', savePds);
  document.getElementById('portalPdsReset')?.addEventListener('click', () => fillPdsForm(currentProfile));
  document.getElementById('memberPdsSectionSelect')?.addEventListener('change', loadMemberSection);
  document.getElementById('memberPdsRefreshButton')?.addEventListener('click', loadMemberSection);
  document.getElementById('memberPdsAddButton')?.addEventListener('click', () => openMemberSectionForm(null));
  document.getElementById('member-pds-section-body')?.addEventListener('click', (event) => {
    const editBtn = event.target.closest('[data-member-section-edit]');
    const delBtn = event.target.closest('[data-member-section-delete]');
    if (editBtn) {
      const rows = window.__memberPdsRows || [];
      const def = MEMBER_PDS_SECTION_DEFS[currentPdsSectionKey()];
      const row = rows.find((r) => String(r[def.pk]) === editBtn.dataset.memberSectionEdit);
      openMemberSectionForm(row || null);
    } else if (delBtn) {
      deleteMemberSectionRow(delBtn.dataset.memberSectionDelete);
    }
  });
  document.getElementById('portalPrintSoaButton')?.addEventListener('click', printMySoa);
  document.getElementById('portalAccountStatementButton')?.addEventListener('click', printMyAccountStatement);

  // Force first-time password setup, then load the member's records.
  enforcePasswordSetup().finally(load);
})();
