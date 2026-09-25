(function () {
  const { fetchJson, formatDate, formatMoney, joinName, initialsFromName, setFieldValue, setPanelState, highlightActiveView, wireMenuToggle, getSession, modal, toast, roleLabel, wirePicker } = window.Marmata;

  // ---- Account settings: view identity + change own username/password ----
  function acctFeedback(msg, isError) {
    const el = document.getElementById('accountFeedback');
    if (el) { el.textContent = msg; el.style.color = isError ? 'var(--shell-danger)' : ''; }
  }
  async function loadAccount() {
    try {
      const me = await fetchJson('/api/account/me');
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v || '—'; };
      set('accountUsername', me.username);
      set('accountName', me.full_name);
      set('accountRole', roleLabel ? roleLabel(me.role) : me.role);
    } catch (error) {
      console.error('account load failed', error);
    }
  }
  const usernameForm = document.getElementById('usernameForm');
  if (usernameForm) {
    usernameForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const newU = document.getElementById('acctNewUsername').value.trim();
      const pw = document.getElementById('acctUsernameCurrentPw').value;
      if (!newU || !pw) { acctFeedback('Enter a new username and your current password.', true); return; }
      try {
        const r = await fetchJson('/api/account/change-username', { method: 'POST', body: JSON.stringify({ new_username: newU, current_password: pw }) });
        toast(`Username changed to "${r.username}".`, { type: 'success' });
        acctFeedback('Username updated — use it the next time you sign in.', false);
        usernameForm.reset();
        loadAccount();
      } catch (error) {
        const msg = String(error && error.message);
        acctFeedback(msg.includes('409') ? 'That username is already taken.' : msg.includes('400') ? 'Your current password is incorrect.' : 'Could not change the username.', true);
        toast('Username change failed.', { type: 'error' });
      }
    });
  }
  const passwordForm = document.getElementById('passwordForm');
  if (passwordForm) {
    passwordForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const cur = document.getElementById('acctCurrentPw').value;
      const nw = document.getElementById('acctNewPw').value;
      const cf = document.getElementById('acctConfirmPw').value;
      if (!cur || !nw) { acctFeedback('Enter your current and new password.', true); return; }
      if (nw.length < 6) { acctFeedback('New password must be at least 6 characters.', true); return; }
      if (nw !== cf) { acctFeedback('New password and confirmation do not match.', true); return; }
      try {
        await fetchJson('/api/account/change-password', { method: 'POST', body: JSON.stringify({ current_password: cur, new_password: nw }) });
        toast('Password updated.', { type: 'success' });
        acctFeedback('Password updated successfully.', false);
        passwordForm.reset();
      } catch (error) {
        const msg = String(error && error.message);
        acctFeedback(msg.includes('400') ? 'Your current password is incorrect (or the new one is too short).' : 'Could not change the password.', true);
        toast('Password change failed.', { type: 'error' });
      }
    });
  }
  loadAccount();

  // Section I edit form field id -> tbl_employee column.
  const PDS_EDIT_FIELDS = {
    pdsEditFirstName: 'first_name',
    pdsEditMiddleName: 'middle_name',
    pdsEditLastName: 'last_name',
    pdsEditSuffix: 'suffix',
    pdsEditBirthdate: 'birthdate',
    pdsEditGender: 'cgender',
    pdsEditCivilStatus: 'ccivil_status',
    pdsEditCitizenship: 'ccitizenship',
    pdsEditPlace: 'cplaceofbirth',
    pdsEditHeight: 'cheight',
    pdsEditWeight: 'cweight',
    pdsEditBloodType: 'cbloodtype',
    pdsEditGsis: 'cgsis_no',
    pdsEditPagibig: 'cpagibig_no',
    pdsEditPhilhealth: 'cphilhealth_no',
    pdsEditSss: 'csss_no',
    pdsEditTin: 'ctin_no',
    pdsEditMobile: 'cmobile_no',
    pdsEditTelephone: 'ctelephone_no',
    pdsEditResHouse: 'resident_houseblocklotno',
    pdsEditResStreet: 'cresident_street',
    pdsEditResVillage: 'resident_sub_villagge',
    pdsEditResBrgy: 'resident_brgy',
    pdsEditResCity: 'resident_city',
    pdsEditResProvince: 'resident_province',
    pdsEditResZip: 'cresidential_zipcode',
    pdsEditPermHouse: 'permanent_house_block_lot_no',
    pdsEditPermStreet: 'permanent_street',
    pdsEditPermVillage: 'permanent_sub_village',
    pdsEditPermBrgy: 'permanent_brgy',
    pdsEditPermCity: 'permanent_city',
    pdsEditPermProvince: 'permanent_province',
    pdsEditPermZip: 'cpermanent_zipcode',
  };

  let currentProfile = null;
  let currentRelatedId = null;

  // Editable PDS sub-sections: pk + field definitions (mirror the backend config).
  const SECTION_DEFS = {
    family: { label: 'Family Background', pk: 'nfamily_id', cols: ['csurname', 'cfname', 'crelationship', 'dbirthdate'], fields: [
      { name: 'csurname', label: 'Surname', required: true }, { name: 'cfname', label: 'First Name', required: true },
      { name: 'cmname', label: 'Middle Name' }, { name: 'csuffix', label: 'Suffix' },
      { name: 'crelationship', label: 'Relationship', required: true }, { name: 'dbirthdate', label: 'Birth Date', type: 'date', required: true },
      { name: 'coccupation', label: 'Occupation' }, { name: 'cemployer_busines_name', label: 'Employer / Business' },
      { name: 'cbusiness_address', label: 'Business Address' }, { name: 'ctelephone_number', label: 'Telephone' } ] },
    education: { label: 'Educational Background', pk: 'neduc_id', cols: ['clevel_name', 'cschool_name', 'ceducation_degree', 'nyear_graduated'], fields: [
      { name: 'clevel_name', label: 'Level', required: true }, { name: 'cschool_name', label: 'School', required: true },
      { name: 'ceducation_degree', label: 'Degree / Course', required: true }, { name: 'dfrom', label: 'From', type: 'date', required: true },
      { name: 'dto', label: 'To', type: 'date', required: true }, { name: 'nyear_graduated', label: 'Year Graduated' },
      { name: 'chonor_received', label: 'Honors Received' }, { name: 'nunit_earn', label: 'Units Earned' } ] },
    eligibility: { label: 'Civil Service Eligibility', pk: 'neligibility_no', cols: ['celigibility', 'nrating', 'clicense_no'], fields: [
      { name: 'celigibility', label: 'Eligibility', required: true }, { name: 'nrating', label: 'Rating', type: 'number' },
      { name: 'ddate_exam', label: 'Exam Date', type: 'date' }, { name: 'cplace_exam', label: 'Place of Exam' },
      { name: 'clicense_no', label: 'License No.' }, { name: 'clicense_datevalidity', label: 'License Validity', type: 'date' } ] },
    work: { label: 'Work Experience', pk: 'nwork_id', cols: ['cposition_title', 'compony_name', 'cstatus_appointment'], fields: [
      { name: 'cposition_title', label: 'Position Title', required: true }, { name: 'compony_name', label: 'Company', required: true },
      { name: 'ddate_from', label: 'From', type: 'date', required: true }, { name: 'ddate_to', label: 'To', type: 'date' },
      { name: 'nmonthly_salary', label: 'Monthly Salary', type: 'number' }, { name: 'csalary_grade', label: 'Salary Grade' },
      { name: 'cstatus_appointment', label: 'Appointment Status', required: true }, { name: 'cisgoverment_service', label: 'Gov Service (Yes/No)', required: true } ] },
    voluntary: { label: 'Voluntary Work', pk: 'nvolunter_id', cols: ['corganization_address', 'corg_position', 'norg_numhours'], fields: [
      { name: 'corganization_address', label: 'Organization / Address', required: true }, { name: 'corg_position', label: 'Position', required: true },
      { name: 'dorg_datefrom', label: 'From', type: 'date', required: true }, { name: 'dorg_dateto', label: 'To', type: 'date' },
      { name: 'norg_numhours', label: 'Number of Hours', type: 'number' } ] },
    training: { label: 'Training Programs', pk: 'ntraining_id', cols: ['ctraining_description', 'ctraining_type', 'ctraining_numberhours'], fields: [
      { name: 'ctraining_description', label: 'Title / Description', required: true }, { name: 'ctraining_conducted', label: 'Conducted By', required: true },
      { name: 'dtraining_datefrom', label: 'From', type: 'date', required: true }, { name: 'dtraining_dateto', label: 'To', type: 'date' },
      { name: 'ctraining_numberhours', label: 'Number of Hours', type: 'number' }, { name: 'ctraining_type', label: 'Type' } ] },
    otherinfo: { label: 'Other Information', pk: 'notherid', cols: ['cspecialskills', 'cnonacademic', 'corganization'], fields: [
      { name: 'cspecialskills', label: 'Special Skills & Hobbies', type: 'textarea' }, { name: 'cnonacademic', label: 'Non-Academic Distinctions', type: 'textarea' },
      { name: 'corganization', label: 'Membership in Organizations', type: 'textarea' } ] },
    references: { label: 'Character References', pk: 'nrefid', cols: ['crefname', 'creflname', 'ccontact_number'], fields: [
      { name: 'crefname', label: 'First Name', required: true }, { name: 'crefmname', label: 'Middle Name' },
      { name: 'creflname', label: 'Last Name', required: true }, { name: 'csuffix', label: 'Suffix' },
      { name: 'caddress', label: 'Address' }, { name: 'ccontact_number', label: 'Contact Number' } ] },
    govid: { label: 'Government-Issued ID', pk: 'nissued_id', cols: ['cgov_issued_iddesc', 'cgov_idnumber', 'dpalce_issuance'], fields: [
      { name: 'cgov_issued_iddesc', label: 'ID Type', required: true }, { name: 'cgov_idnumber', label: 'ID Number', required: true },
      { name: 'dpalce_issuance', label: 'Place of Issuance', required: true } ] },
  };

  function el(id) {
    return document.getElementById(id);
  }

  function pdsFeedback(message, isError) {
    const node = el('pdsEditFeedback');
    if (node) {
      node.textContent = message;
      node.style.color = isError ? 'var(--shell-danger)' : '';
    }
  }

  function fillEditForm(profile) {
    if (!profile) {
      return;
    }
    const empIdNode = el('pdsEditEmpId');
    if (empIdNode) {
      empIdNode.value = profile.emp_id ?? '';
    }
    Object.entries(PDS_EDIT_FIELDS).forEach(([fieldId, column]) => {
      const node = el(fieldId);
      if (node) {
        node.value = profile[column] == null ? '' : String(profile[column]).trim();
      }
    });
  }

  async function savePersonal(event) {
    event.preventDefault();
    const empId = el('pdsEditEmpId')?.value;
    if (!empId) {
      pdsFeedback('No PDS record loaded to update.', true);
      return;
    }

    const confirmed = await modal.confirm({
      title: `Save PDS Section I (employee #${empId})`,
      message: 'Save the personal information changes to this Personal Data Sheet?',
      confirmText: 'Save changes',
    });
    if (!confirmed) {
      return;
    }

    const body = {};
    Object.entries(PDS_EDIT_FIELDS).forEach(([fieldId, column]) => {
      const node = el(fieldId);
      body[column] = node ? node.value.trim() || null : null;
    });

    pdsFeedback('Saving personal information...', false);
    try {
      await fetchJson(`/api/pds/${encodeURIComponent(empId)}/personal`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      pdsFeedback('Personal information saved.', false);
      toast('Personal information saved.', { type: 'success' });
      await loadPds();
    } catch (error) {
      console.error(error);
      // Show the server's reason -- the once-a-month lock returns a 429 whose
      // detail names the last edit date, which is the whole explanation.
      const message = String(error && error.message).includes('401')
        ? 'Save failed: an employee login is required to edit the PDS.'
        : (error && error.detail) || 'Unable to save personal information.';
      pdsFeedback(message, true);
      toast(message, { type: 'error' });
    }
  }

  function setPdsValues(pds) {
    if (!pds || !pds.profile) {
      return;
    }

    const profile = pds.profile;
    currentProfile = profile;
    currentRelatedId = pds.related_id ?? profile.nuser_id ?? profile.emp_id ?? null;
    fillEditForm(profile);
    const family = pds.familyBackground?.[0] || null;
    const education = pds.education?.[0] || null;
    const eligibility = pds.eligibility?.[0] || null;
    const work = pds.workExperience?.[0] || null;
    const volunteer = pds.voluntaryWork?.[0] || null;
    const training = pds.training?.[0] || null;
    const otherInfo = pds.otherInfo?.[0] || null;
    const reference = pds.references?.[0] || null;
    const governmentId = pds.governmentIssuedId || null;

    const fullName = joinName([profile.first_name, profile.middle_name, profile.last_name, profile.suffix]);
    setFieldValue('pds-employee-id', profile.emp_id ?? 'N/A');
    setFieldValue('pds-user-id', profile.nuser_id ?? 'N/A');
    setFieldValue('pds-full-name', fullName || 'N/A');
    setFieldValue('pds-birthdate', formatDate(profile.birthdate));
    setFieldValue('pds-place', profile.cplaceofbirth || 'N/A');
    setFieldValue('pds-gender', profile.cgender || 'N/A');
    setFieldValue('pds-civil-status', profile.ccivil_status || 'N/A');
    setFieldValue('pds-citizenship', profile.ccitizenship || 'N/A');
    setFieldValue('pds-height', profile.cheight || 'N/A');
    setFieldValue('pds-weight', profile.cweight || 'N/A');
    setFieldValue('pds-bloodtype', profile.cbloodtype || 'N/A');
    setFieldValue('pds-employment-status', profile.cemployment_status || 'N/A');
    setFieldValue('pds-gsis', profile.cgsis_no || 'N/A');
    setFieldValue('pds-pagibig', profile.cpagibig_no || 'N/A');
    setFieldValue('pds-philhealth', profile.cphilhealth_no || 'N/A');
    setFieldValue('pds-sss', profile.csss_no || 'N/A');
    setFieldValue('pds-tin', profile.ctin_no || 'N/A');
    setFieldValue('pds-mobile', profile.cmobile_no || 'N/A');
    setFieldValue('pds-telephone', profile.ctelephone_no || 'N/A');
    setFieldValue('pds-residential-address', [profile.resident_houseblocklotno, profile.cresident_street, profile.resident_sub_villagge, profile.resident_brgy, profile.resident_city, profile.resident_province].filter(Boolean).join(', ') || 'N/A');
    setFieldValue('pds-permanent-address', [profile.permanent_house_block_lot_no, profile.permanent_street, profile.permanent_sub_village, profile.permanent_brgy, profile.permanent_city, profile.permanent_province].filter(Boolean).join(', ') || 'N/A');
    setFieldValue('pds-residential-zip', profile.cresidential_zipcode || 'N/A');
    setFieldValue('pds-permanent-zip', profile.cpermanent_zipcode || 'N/A');
    setFieldValue('pds-position', work?.cposition_title || 'N/A');
    setFieldValue('pds-company', work?.compony_name || 'N/A');
    setFieldValue('pds-work-dates', work ? `${formatDate(work.ddate_from)} - ${formatDate(work.ddate_to)}` : 'N/A');
    setFieldValue('pds-work-salary', work?.nmonthly_salary ? formatMoney(work.nmonthly_salary) : 'N/A');
    setFieldValue('pds-work-status', work?.cstatus_appointment || 'N/A');
    setFieldValue('pds-work-govservice', work?.cisgoverment_service || 'N/A');
    setFieldValue('pds-father', family ? joinName([family.cfname, family.cmname, family.csurname, family.csuffix]) : 'N/A');
    setFieldValue('pds-mother', family ? `${family.crelationship || 'Family'} | ${family.coccupation || 'N/A'}` : 'N/A');
    setFieldValue('pds-spouse', family ? `${family.cemployer_busines_name || 'N/A'} | ${family.cbusiness_address || 'N/A'}` : 'N/A');
    setFieldValue('pds-education', education ? `${education.clevel_name || 'N/A'} - ${education.cschool_name || 'N/A'}` : 'N/A');
    setFieldValue('pds-eligibility', eligibility ? `${eligibility.celigibility || 'N/A'} | ${eligibility.clicense_no || 'N/A'}` : 'N/A');
    setFieldValue('pds-rating', eligibility?.nrating ?? 'N/A');
    setFieldValue('pds-exam-date', formatDate(eligibility?.ddate_exam));
    setFieldValue('pds-training', training ? `${training.ctraining_description || 'N/A'} (${training.ctraining_type || 'N/A'})` : 'N/A');
    setFieldValue('pds-training-hours', training?.ctraining_numberhours ?? 'N/A');
    setFieldValue('pds-training-type', training?.ctraining_type || 'N/A');
    setFieldValue('pds-training-conducted', training?.ctraining_conducted || 'N/A');
    setFieldValue('pds-voluntary', volunteer ? `${volunteer.corganization_address || 'N/A'} - ${volunteer.corg_position || 'N/A'}` : 'N/A');
    setFieldValue('pds-other-info', otherInfo ? [otherInfo.cspecialskills, otherInfo.cnonacademic, otherInfo.corganization].filter(Boolean).join(' | ') : 'N/A');
    setFieldValue('pds-reference', reference ? joinName([reference.crefname, reference.crefmname, reference.creflname, reference.csuffix]) : 'N/A');
    setFieldValue('pds-government-id', governmentId?.cgov_issued_iddesc || 'N/A');
    setFieldValue('pds-id-number', governmentId?.cgov_idnumber || profile.idnumber || 'N/A');
    setFieldValue('pds-id-issue', governmentId?.dpalce_issuance || 'N/A');

    const note = document.getElementById('pds-note');
    if (note) {
      note.textContent = `Loaded live PDS data for ${fullName || 'the selected employee'} from PostgreSQL.`;
    }

    const avatar = document.querySelector('[data-view="pds"] .brand-mark');
    if (avatar) {
      avatar.textContent = initialsFromName(fullName);
    }
  }

  async function loadPds(overrideId) {
    // Default to the signed-in user's OWN PDS (/api/pds/me). An explicit id (from
    // the admin lookup) or a ?memberId= in the URL loads a specific record — the
    // backend only honours that for the owner or an admin, so ordinary staff
    // always end up on their own sheet.
    let memberId;
    if (overrideId === 'me') {
      memberId = null; // force own sheet, ignoring any ?memberId= in the URL
    } else if (overrideId != null && overrideId !== '') {
      memberId = String(overrideId);
    } else {
      memberId = window.Marmata.getMemberId();
    }
    setPanelState('pds-view', 'loading', 'Loading PDS...');

    try {
      const result = await fetchJson(memberId ? `/api/pds/${encodeURIComponent(memberId)}` : '/api/pds/me');
      setPdsValues(result);
      setPanelState('pds-view', 'ready', memberId ? `Loaded PDS #${memberId}` : 'Loaded your PDS');
    } catch (error) {
      const msg = String(error && error.message);

      // Account has no PDS of its own. Admins fall back to the latest employee's
      // sheet (their old convenience); everyone else sees a friendly empty state.
      if (!memberId && msg.includes('404')) {
        try {
          const latest = await fetchJson('/api/pds/latest');
          setPdsValues(latest);
          setPanelState('pds-view', 'ready', 'No personal PDS on file — showing the latest employee.');
        } catch (_) {
          setPanelState('pds-view', 'ready', 'No PDS is linked to your account.');
        }
        return;
      }

      // A non-admin tried to open someone else's record — fall back to their own.
      if (memberId && (msg.includes('403') || msg.includes('404'))) {
        const own = await fetchJson('/api/pds/me');
        setPdsValues(own);
        setPanelState('pds-view', 'ready', 'Loaded your PDS');
        return;
      }
      throw error;
    }
  }

  // ---- PDS sub-section editor ----
  function currentSectionKey() {
    return el('pdsSectionSelect')?.value || 'family';
  }

  function sectionFeedback(message, isError) {
    const node = el('pdsSectionFeedback');
    if (node) {
      node.textContent = message;
      node.style.color = isError ? 'var(--shell-danger)' : '';
    }
  }

  async function loadSection() {
    const key = currentSectionKey();
    const def = SECTION_DEFS[key];
    const head = el('pds-section-head');
    const bodyEl = el('pds-section-body');
    if (!def || !bodyEl || !head) {
      return;
    }
    if (!currentRelatedId) {
      bodyEl.innerHTML = '<tr><td>Load a PDS record first.</td></tr>';
      return;
    }

    head.innerHTML = '<tr>' + def.cols.map((c) => {
      const field = def.fields.find((f) => f.name === c);
      return `<th>${field ? field.label : c}</th>`;
    }).join('') + '<th>Actions</th></tr>';

    sectionFeedback('Loading entries...', false);
    try {
      const rows = await fetchJson(`/api/pds/${encodeURIComponent(currentRelatedId)}/sections/${key}`);
      if (!rows.length) {
        bodyEl.innerHTML = `<tr><td colspan="${def.cols.length + 1}">No ${def.label.toLowerCase()} entries yet.</td></tr>`;
      } else {
        bodyEl.innerHTML = rows.map((row) => {
          const cells = def.cols.map((c) => `<td>${row[c] == null || row[c] === '' ? 'N/A' : String(row[c])}</td>`).join('');
          return `<tr>${cells}<td><div class="member-row-actions">
            <button class="ghost-btn" type="button" data-section-edit="${row[def.pk]}">Edit</button>
            <button class="ghost-btn" type="button" data-section-delete="${row[def.pk]}">Delete</button>
          </div></td></tr>`;
        }).join('');
      }
      window.__pdsSectionRows = rows;
      sectionFeedback(`${rows.length} ${def.label.toLowerCase()} entr${rows.length === 1 ? 'y' : 'ies'}.`, false);
    } catch (error) {
      console.error(error);
      bodyEl.innerHTML = `<tr><td colspan="${def.cols.length + 1}">Unable to load entries.</td></tr>`;
      sectionFeedback('Failed to load entries.', true);
    }
  }

  function openSectionForm(row) {
    const key = currentSectionKey();
    const def = SECTION_DEFS[key];
    const esc = modal.escapeHtml;
    const bodyHTML = '<form class="member-form" id="pdsSectionForm"><div class="grid-2">' +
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
        {
          label: row ? 'Save changes' : 'Add entry',
          variant: 'primary',
          closeOnClick: false,
          onClick: () => { submitSection(key, def, row, entry); },
        },
      ],
    });
  }

  async function submitSection(key, def, row, entry) {
    const form = document.getElementById('pdsSectionForm');
    if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) {
      return;
    }
    const payload = {};
    def.fields.forEach((f) => {
      const node = form.elements[f.name];
      payload[f.name] = node ? (node.value || '').trim() || null : null;
    });

    const isUpdate = Boolean(row && row[def.pk] != null);
    const url = isUpdate
      ? `/api/pds/sections/${key}/${encodeURIComponent(row[def.pk])}`
      : `/api/pds/${encodeURIComponent(currentRelatedId)}/sections/${key}`;

    try {
      await fetchJson(url, { method: isUpdate ? 'PUT' : 'POST', body: JSON.stringify(payload) });
      entry.close(true);
      await loadSection();
      sectionFeedback(`${def.label} entry ${isUpdate ? 'updated' : 'added'}.`, false);
      toast(`${def.label} entry ${isUpdate ? 'updated' : 'added'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      toast(denied ? 'Not permitted to edit the PDS.' : 'The entry could not be saved.', { type: 'error' });
      await modal.alert({
        title: denied ? 'Not permitted' : 'Save failed',
        message: denied ? 'Your account lacks the PDS permission.' : 'Check the required (*) fields and try again.',
      });
    }
  }

  async function deleteSectionRow(rowId) {
    const key = currentSectionKey();
    const def = SECTION_DEFS[key];
    const confirmed = await modal.confirm({
      title: `Delete ${def.label} entry`,
      message: `Permanently delete this ${def.label.toLowerCase()} entry (#${rowId})?`,
      confirmText: 'Delete entry',
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await fetchJson(`/api/pds/sections/${key}/${encodeURIComponent(rowId)}`, { method: 'DELETE' });
      await loadSection();
      sectionFeedback(`${def.label} entry deleted.`, false);
      toast(`${def.label} entry deleted.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      toast('The entry could not be deleted.', { type: 'error' });
      await modal.alert({ title: 'Delete failed', message: 'The entry could not be deleted.' });
    }
  }

  function setupEditing() {
    const session = getSession();
    const isEmployee = session && session.kind === 'employee';

    if (isEmployee) {
      const sectionsPanel = el('pds-sections-panel');
      if (sectionsPanel) {
        sectionsPanel.hidden = false;
      }
      el('pdsSectionSelect')?.addEventListener('change', loadSection);
      el('pdsSectionRefreshButton')?.addEventListener('click', loadSection);
      el('pdsSectionAddButton')?.addEventListener('click', () => openSectionForm(null));
      const bodyEl = el('pds-section-body');
      if (bodyEl) {
        bodyEl.addEventListener('click', (event) => {
          const editBtn = event.target.closest('[data-section-edit]');
          const delBtn = event.target.closest('[data-section-delete]');
          if (editBtn) {
            const rows = window.__pdsSectionRows || [];
            const def = SECTION_DEFS[currentSectionKey()];
            const row = rows.find((r) => String(r[def.pk]) === editBtn.dataset.sectionEdit);
            openSectionForm(row || null);
          } else if (delBtn) {
            deleteSectionRow(delBtn.dataset.sectionDelete);
          }
        });
      }
      loadSection();
    }

    const toggle = el('pdsEditToggle');
    const panel = el('pds-edit-panel');
    const form = el('pdsPersonalForm');
    const discard = el('pdsEditReload');

    // Only employees may edit Section I; keep the panel hidden for members.
    if (isEmployee && toggle) {
      toggle.hidden = false;
      toggle.addEventListener('click', () => {
        if (!panel) {
          return;
        }
        panel.hidden = !panel.hidden;
        if (!panel.hidden) {
          fillEditForm(currentProfile);
          panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }

    if (form) {
      form.addEventListener('submit', savePersonal);
    }

    if (discard) {
      discard.addEventListener('click', () => {
        fillEditForm(currentProfile);
        pdsFeedback('Reverted to the last saved values.', false);
      });
    }
  }

  // Admins can open any employee's PDS. This wires the search/browse + load
  // controls (hidden for everyone else) to re-drive loadPds() with the chosen
  // employee's user id. Non-admins never see this and the backend enforces it too.
  function setupAdminLookup() {
    const session = getSession();
    const isAdmin = session && (session.role === 'admin' || session.isAdmin);
    const panel = el('pdsAdminLookupPanel');
    if (!isAdmin || !panel) {
      return;
    }
    panel.hidden = false;

    const input = el('pdsLookupEmployeeId');
    const info = el('pdsLookupInfo');

    async function openPdsFor(id, label) {
      if (id == null || id === '') {
        return;
      }
      try {
        await loadPds(id);
        if (currentRelatedId) {
          await loadSection();
        }
        if (info) info.textContent = `Viewing PDS for ${label || `employee #${id}`}.`;
      } catch (error) {
        console.error(error);
        toast("Could not load that employee's PDS.", { type: 'error' });
      }
    }

    // "Browse…" button + employee picker (fills the input with the user id).
    if (input && typeof wirePicker === 'function') {
      wirePicker({
        input,
        kind: 'employee',
        getId: (r) => r.id,
        getLabel: (r) => r.full_name || '',
        onSelect: (r) => openPdsFor(r.id, r.full_name),
      });
    }

    el('pdsLookupLoad')?.addEventListener('click', () => openPdsFor(input?.value.trim(), ''));
    el('pdsLookupMine')?.addEventListener('click', async () => {
      if (input) input.value = '';
      await loadPds('me');
      if (currentRelatedId) await loadSection();
      if (info) info.textContent = 'Showing your own PDS.';
    });
  }

  highlightActiveView();
  wireMenuToggle();
  setupEditing();
  setupAdminLookup();

  loadPds()
    .then(() => {
      const session = getSession();
      if (session && session.kind === 'employee' && currentRelatedId) {
        loadSection();
      }
    })
    .catch((error) => {
      console.error(error);
      setPanelState('pds-view', 'error', 'PDS failed');
    });
})();
