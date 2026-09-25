(function () {
  const {
    fetchJson,
    formatDate,
    formatMoney,
    joinName,
    initialsFromName,
    setFieldValue,
    setSummaryValue,
    setPanelState,
    highlightActiveView,
    wireMenuToggle,
    renderEmptyRow,
    modal,
    toast,
    createPager,
    wirePicker,
    getSession,
  } = window.Marmata;

  let membersPager = null;

  const membersGridBody = document.getElementById('members-grid-body');
  const beneficiariesGridBody = document.getElementById('beneficiaries-grid-body');
  const beneficiariesQuickGridBody = document.getElementById('beneficiaries-quick-grid-body');
  const memberCollectionsGridBody = document.getElementById('member-collections-grid-body');
  const memberDetailName = document.getElementById('member-detail-name');
  const memberDetailRole = document.getElementById('member-detail-role');
  const memberDetailAvatar = document.getElementById('member-detail-avatar');
  const memberSearchInput = document.getElementById('memberSearchInput');
  const memberRefreshButton = document.getElementById('memberRefreshButton');
  const memberAddButton = document.getElementById('memberAddButton');
  const memberUpdateButton = document.getElementById('memberUpdateButton');

  const memberForm = document.getElementById('memberForm');
  const memberFormTitle = document.getElementById('memberFormTitle');
  const memberFormFeedback = document.getElementById('memberFormFeedback');
  const memberClearButton = document.getElementById('memberClearButton');
  const memberUpdateStatusButton = document.getElementById('memberUpdateStatusButton');
  const memberCoverageButton = document.getElementById('memberCoverageButton');
  const memberFullPaymentButton = document.getElementById('memberFullPaymentButton');
  const memberDetailFullPaymentButton = document.getElementById('memberDetailFullPaymentButton');
  const memberPrintButton = document.getElementById('memberPrintButton');
  const soaPrintButton = document.getElementById('soaPrintButton');
  const memberAccountStatus = document.getElementById('member-account-status');
  const memberMarkDeceasedButton = document.getElementById('memberMarkDeceasedButton');
  const memberAccountStatementButton = document.getElementById('memberAccountStatementButton');
  const memberFormPackage = document.getElementById('memberFormPackage');

  // Form field id -> tbl_member column (used for both load and save).
  const FORM_FIELDS = {
    memberFormFirstName: 'cmem_fname',
    memberFormMiddleName: 'cmem_mname',
    memberFormLastName: 'cmem_lname',
    memberFormSuffix: 'cmem_suffix',
    memberFormGender: 'cmem_gender',
    memberFormCivilStatus: 'cmem_civilstatus',
    memberFormBirthdate: 'dmem_birhdate',
    memberFormPlaceOfBirth: 'cmem_placeofbirth',
    memberFormHeight: 'cmem_height',
    memberFormWeight: 'cmem_weight',
    memberFormContact: 'cmem_contactnumber1',
    memberFormContact2: 'cmem_contactnumber2',
    memberFormHouseBlock: 'cmem_houseblocknumber',
    memberFormStreet: 'cmem_street',
    memberFormSubVillage: 'cmem_sub_village',
    memberFormBrgy: 'cmem_brgy',
    memberFormCity: 'cmem_city',
    memberFormProvince: 'cmem_province',
    memberFormZipcode: 'cmem_zipcode',
    memberFormModePayment: 'cmem_mode_payment',
    memberFormMembershipDate: 'dmem_dateofmembership',
    memberFormCommission: 'ncommission',
    memberFormStatus: 'cmem_status',
    memberFormMembershipType: 'cmem_membership_type',
  };

  const memberFormId = document.getElementById('memberFormId');
  const memberFormSerial = document.getElementById('memberFormSerial');
  const memberFormSerialHint = document.getElementById('memberFormSerialHint');
  const memberFormMembershipType = document.getElementById('memberFormMembershipType');
  const memberFormAgentId = document.getElementById('memberFormAgentId');
  const memberFormAgentHint = document.getElementById('memberFormAgentHint');
  const memberFormAge = document.getElementById('memberFormAge');

  // Module-scope escape. Two function-scoped copies already exist further down
  // (inside the SOA and certificate builders); this one is for the grids.
  const escHtml = (value) => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  // Age is derived from the birth date rather than typed and stored: a stored
  // age is wrong the day after it is written. The server derives it the same way
  // for the member profile and the SOA.
  function ageFromBirthdate(value) {
    const born = new Date(String(value || ''));
    if (Number.isNaN(born.getTime())) return '';
    const today = new Date();
    let years = today.getFullYear() - born.getFullYear();
    const monthDelta = today.getMonth() - born.getMonth();
    if (monthDelta < 0 || (monthDelta === 0 && today.getDate() < born.getDate())) {
      years -= 1;
    }
    return years >= 0 && years < 130 ? String(years) : '';
  }

  function refreshAge() {
    if (!memberFormAge) return;
    const years = ageFromBirthdate(el('memberFormBirthdate')?.value);
    memberFormAge.value = years === '' ? '' : `${years} years old`;
  }

  let activeMemberId = null;
  let selectedProfile = null;
  let membershipFilter = '';   // '' = all, 'old', 'new'
  let statusFilter = '';       // '' = all, 'rendered', 'unrendered'
  let approvalFilter = '';     // '' = all, 'pending', 'approved'
  let paymentFilter = '';      // '' = all, 'fully_paid', 'not_fully_paid'

  function el(id) {
    return document.getElementById(id);
  }

  function clean(value) {
    return value === undefined || value === null ? '' : String(value).trim();
  }

  // Office commission is STORED as a fraction (0.10) but ENTERED/SHOWN as a
  // percentage (10). Convert at the form boundary so existing data + reports
  // (which use the fraction) keep working.
  function fractionToPercent(value) {
    const n = parseFloat(value);
    if (value === '' || value === null || value === undefined || Number.isNaN(n)) return '';
    return String(Number((n * 100).toFixed(4)));
  }
  function percentToFraction(value) {
    const n = parseFloat(value);
    if (value === '' || value === null || value === undefined || Number.isNaN(n)) return null;
    return String(Number((n / 100).toFixed(6)));
  }

  // The agent a member is booked under. Legacy systems tracked this in
  // tbl_member.id (a user id), and it is what the member's incentive and
  // commission are credited against.
  function agentLabel(source) {
    if (!source) return 'N/A';
    // agent_label is the office-table name ("Table 1") when the member was
    // booked by office staff, and the person's name for a field agent. Office
    // staff are shown by their table rather than by name, matching the
    // collector column on a payment.
    const label = clean(source.agent_label);
    const name = clean(source.agent_name);
    const id = source.agent_user_id;
    if (!label && !name) return id ? `User #${id}` : 'N/A';
    if (label && label !== name) return label;   // a table stands on its own
    const position = clean(source.agent_position);
    return position ? `${name} (${position})` : name;
  }

  function commissionLabel(value) {
    const percent = fractionToPercent(value);
    return percent === '' ? 'N/A' : `${percent}%`;
  }

  function setFeedback(message, isError) {
    if (!memberFormFeedback) {
      return;
    }
    memberFormFeedback.textContent = message;
    memberFormFeedback.style.color = isError ? 'var(--shell-danger)' : '';
  }

  function calculateAge(birthdate) {
    if (!birthdate) {
      return 'N/A';
    }

    const birth = new Date(birthdate);
    if (Number.isNaN(birth.getTime())) {
      return 'N/A';
    }

    const years = Math.floor((Date.now() - birth.getTime()) / 31556926000);
    return `${Math.max(years, 0)} yrs`;
  }

  // A member an agent enrolled in the field is a request until the office checks
  // it. Anything created at the desk, and every member that predates this, is
  // already Approved and shows no tag.
  function approvalOf(row) {
    return String(row.approval_status || 'Approved').trim() || 'Approved';
  }

  function approvalTag(row) {
    const state = approvalOf(row);
    if (state === 'Pending') {
      return ' <span class="approval-tag approval-pending" title="Enrolled by an agent — awaiting office approval">FOR APPROVAL</span>';
    }
    if (state === 'Declined') {
      return ' <span class="approval-tag approval-declined" title="The office declined this enrolment">DECLINED</span>';
    }
    return '';
  }

  // Only the office decides. The server refuses the route for field roles, so
  // this just keeps the screen honest about who the buttons are for.
  function canApprove() {
    const role = (getSession() || {}).role;
    return role === 'employee' || role === 'admin';
  }

  function approvalActions(row) {
    if (!canApprove() || approvalOf(row) === 'Approved') return '';
    const id = row.nmem_id;
    const approve = `<button class="primary-btn" type="button" data-member-approve="${id}" data-member-name="${escHtml(row.member_name ?? '')}">Approve</button>`;
    const decline = `<button class="ghost-btn" type="button" data-member-decline="${id}" data-member-name="${escHtml(row.member_name ?? '')}">Decline</button>`;
    return approvalOf(row) === 'Declined' ? approve : approve + decline;
  }

  // Approve or decline a field enrolment. Declining keeps the record and its
  // history -- it marks the enrolment as rejected rather than destroying data,
  // and it can be approved later if the paperwork turns up.
  async function decideMember(memberId, memberName, decision) {
    const who = memberName ? `${memberName} (#${memberId})` : `member #${memberId}`;
    const confirmed = await modal.confirm({
      title: decision === 'Approved' ? 'Approve this enrolment?' : 'Decline this enrolment?',
      message: decision === 'Approved'
        ? `Approve ${who}? The member becomes a normal record once you do.`
        : `Decline ${who}? The record and any payments are kept, but it stays marked as declined until approved.`,
      confirmText: decision === 'Approved' ? 'Approve' : 'Decline',
      danger: decision !== 'Approved',
    });
    if (!confirmed) return;

    try {
      await fetchJson(`/api/members/${encodeURIComponent(memberId)}/approval`, {
        method: 'PUT',
        body: JSON.stringify({ status: decision }),
      });
      toast(`${who} ${decision === 'Approved' ? 'approved' : 'declined'}.`, { type: 'success' });
      loadMembers(memberSearchInput?.value.trim() || '');
    } catch (error) {
      const message = error.message || 'Could not update the enrolment';
      toast(message.includes('403')
        ? 'Only a regular employee or an administrator can approve a member.'
        : message, { type: 'error' });
    }
  }

  function renderMembers(rows) {
    if (!membersGridBody) {
      return;
    }

    if (!rows.length) {
      membersGridBody.innerHTML = renderEmptyRow(11, 'No member records found.');
      return;
    }

    membersGridBody.innerHTML = rows
      .map((row) => `
        <tr data-member-id="${row.nmem_id}">
          <td><strong>${row.series_no || 'N/A'}</strong></td>
          <td class="emp-username">${row.nmem_id ?? ''}</td>
          <td>${row.member_name ?? 'N/A'} <span class="member-type-tag member-type-${(row.membership_type || 'old')}">${(row.membership_type || 'old') === 'new' ? 'NEW' : 'OLD'}</span></td>
          <td>${row.gender ?? 'N/A'}</td>
          <td>${row.civil_status ?? 'N/A'}</td>
          <td>${row.package_name ?? 'N/A'}</td>
          <td>${agentLabel(row)}</td>
          <td>${formatDate(row.membership_date)}</td>
          <td>${row.status ?? 'N/A'}${approvalTag(row)}</td>
          <td>${row.rendered_date ? formatDate(row.rendered_date) : 'N/A'}</td>
          <td>
            <div class="member-row-actions">
              <button class="ghost-btn" type="button" data-member-select="${row.nmem_id}">View</button>
              <button class="ghost-btn" type="button" data-member-edit="${row.nmem_id}">Edit</button>
              <button class="ghost-btn" type="button" data-member-beneficiaries="${row.nmem_id}">Beneficiaries</button>
              ${approvalActions(row)}
              <button class="ghost-btn" type="button" data-member-delete="${row.nmem_id}" data-member-name="${row.member_name ?? ''}" data-requires-permission="Delete Member">Delete</button>
            </div>
          </td>
        </tr>
      `)
      .join('');
    if (window.Marmata.applyPermissionGuards) window.Marmata.applyPermissionGuards();
  }

  // Deleting a member takes their payments and beneficiaries with it (both
  // cascade). The confirmation therefore states exactly what will be destroyed,
  // and anyone with payments on file has to type the member ID as well — a
  // stray click must not be able to erase a payment history.
  async function deleteMember(memberId, memberName) {
    let impact = null;
    try {
      impact = await fetchJson(`/api/members/${encodeURIComponent(memberId)}/delete-impact`);
    } catch (error) {
      console.error(error);
    }

    const name = (impact && impact.member_name) || memberName || `Member #${memberId}`;
    const payments = impact ? impact.payments : 0;
    const amount = impact ? formatMoney(impact.amount) : '0.00';
    const beneficiaries = impact ? impact.beneficiaries : 0;

    const detail = impact
      ? `This permanently deletes ${name} (#${memberId}) and everything attached:\n\n`
        + `  • ${payments} payment(s) totalling PHP ${amount}\n`
        + `  • ${beneficiaries} beneficiary record(s)\n`
        + `  • ${impact.packages} package(s)\n\n`
        + `A backup CSV is written to the logs folder first, but this cannot be undone in the app.`
      : `This permanently deletes ${name} (#${memberId}) and everything attached. This cannot be undone.`;

    if (payments > 0) {
      const typed = await modal.prompt({
        title: `Delete ${name}?`,
        message: `${detail}\n\nType the member ID (${memberId}) to confirm.`,
        confirmText: 'Delete member',
        placeholder: String(memberId),
      });
      if (String(typed || '').trim() !== String(memberId)) {
        if (typed !== null && typed !== undefined) {
          await modal.alert({ title: 'Not deleted', message: 'The member ID did not match, so nothing was deleted.' });
        }
        return;
      }
    } else {
      const ok = await modal.confirm({
        title: `Delete ${name}?`,
        message: detail,
        confirmText: 'Delete member',
        danger: true,
      });
      if (!ok) return;
    }

    try {
      const result = await fetchJson(`/api/members/${encodeURIComponent(memberId)}`, { method: 'DELETE' });
      toast(`${name} deleted (${result.payments_removed} payment(s) removed).`, { type: 'success' });
      await loadMembers(memberSearchInput?.value.trim() || '');
    } catch (error) {
      console.error(error);
      const reason = (error && error.detail) || '';
      toast(reason || 'The member could not be deleted.', { type: 'error' });
      await modal.alert({ title: 'Delete failed', message: reason || 'The member could not be deleted.' });
    }
  }

  function renderBeneficiaries(rows) {
    if (!beneficiariesGridBody) {
      return;
    }

    if (!rows.length) {
      beneficiariesGridBody.innerHTML = renderEmptyRow(5, 'No beneficiary history available for this member.');
      if (beneficiariesQuickGridBody) {
        beneficiariesQuickGridBody.innerHTML = renderEmptyRow(6, 'No beneficiaries linked to this member.');
      }
      return;
    }

    beneficiariesGridBody.innerHTML = rows
      .map((row, index) => `
        <tr>
          <td>${index + 1}</td>
          <td>${joinName([row.cben_fname, row.cben_mname, row.cben_clname, row.cben_suffix])}</td>
          <td>${row.cben_relationship || 'N/A'}</td>
          <td>${row.cben_age ?? 'N/A'}${row.cben_ageindicator ? ` ${row.cben_ageindicator}` : ''}</td>
          <td>${row.cben_contact || 'N/A'}</td>
        </tr>
      `)
      .join('');

    if (beneficiariesQuickGridBody) {
      beneficiariesQuickGridBody.innerHTML = rows
        .map((row, index) => `
          <tr>
            <td>${index + 1}</td>
            <td>${joinName([row.cben_fname, row.cben_mname, row.cben_clname, row.cben_suffix])}</td>
            <td>${row.cben_relationship || 'N/A'}</td>
            <td>${row.cben_age ?? 'N/A'}${row.cben_ageindicator ? ` ${row.cben_ageindicator}` : ''}</td>
            <td>${row.cben_contact || 'N/A'}</td>
            <td><a class="table-link" href="beneficiaries.html?member_id=${encodeURIComponent(activeMemberId || row.nmem_id || '')}">Open</a></td>
          </tr>
        `)
        .join('');
    }
  }

  function renderCollections(rows) {
    if (!memberCollectionsGridBody) {
      return;
    }

    if (!rows.length) {
      memberCollectionsGridBody.innerHTML = renderEmptyRow(9, 'No collection history available for this member.');
      return;
    }

    // The member's signature captured at the point of payment, shown as the
    // image itself so the record is visible proof they handed the money over --
    // the same evidence the printed SOA carries.
    const signature = (row) => {
      const sig = String(row.member_signature || '');
      if (!sig.startsWith('data:image/')) {
        return '<span class="sig-none">Not signed</span>';
      }
      const when = row.signed_at ? formatDate(row.signed_at) : '';
      return `<div class="sig-wrap">
                <img class="sig-img" src="${escHtml(sig)}" alt="Signed by the member" />
                <span class="sig-note">Paid${when ? ` &mdash; ${escHtml(when)}` : ''}</span>
              </div>`;
    };

    memberCollectionsGridBody.innerHTML = rows
      .map((row) => `
        <tr>
          <td>${row.ccol_or_number || 'N/A'}</td>
          <td>${row.package_name || 'N/A'}</td>
          <td>${row.payment_type || 'Contribution'}</td>
          <td>${formatMoney(row.ncol_amount)}</td>
          <td>${formatDate(row.dcol_or_date)}</td>
          <td>${row.isrecieved || row.c_comstatus || 'N/A'}</td>
          <td>${row.collector_label || joinName([row.first_name, row.middle_name, row.last_name, row.suffix]) || 'N/A'}</td>
          <td class="sig">${signature(row)}</td>
          <td><button class="ghost-btn" type="button" data-remove-payment="${row.ccol_or_number}" data-amount="${row.ncol_amount}" data-requires-permission="Delete Payment">Remove</button></td>
        </tr>
      `)
      .join('');
    if (window.Marmata.applyPermissionGuards) window.Marmata.applyPermissionGuards();
  }

  // Remove a single contribution from the member's record.
  async function removeMemberPayment(orNumber, amount) {
    const confirmed = await modal.confirm({
      title: `Remove payment OR ${orNumber}`,
      message: `Permanently remove this contribution of PHP ${formatMoney(amount)} `
        + `from this member's record? This cannot be undone.`,
      confirmText: 'Remove payment',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/collections/${encodeURIComponent(orNumber)}`, { method: 'DELETE' });
      toast(`Payment OR ${orNumber} removed.`, { type: 'success' });
      if (activeMemberId) await loadMemberProfile(activeMemberId, false);
    } catch (error) {
      console.error(error);
      const reason = (error && error.detail) || '';
      toast(reason || 'The payment could not be removed.', { type: 'error' });
      await modal.alert({ title: 'Remove failed', message: reason || 'The payment could not be removed.' });
    }
  }

  if (memberCollectionsGridBody) {
    memberCollectionsGridBody.addEventListener('click', async (event) => {
      const btn = event.target.closest('[data-remove-payment]');
      if (!btn) return;
      event.stopPropagation();
      await removeMemberPayment(btn.getAttribute('data-remove-payment'), btn.getAttribute('data-amount'));
    });
  }

  // A package's status colour: green = active/ongoing, red = rendered (service
  // used / deceased), blue = fully paid / completed, grey = cancelled.
  function packageStatusStyle(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'rendered') return 'background:#fee2e2;color:#b91c1c;';
    if (s === 'fully paid' || s === 'completed') return 'background:#dbeafe;color:#1e40af;';
    if (s === 'cancelled' || s === 'transferred') return 'background:#e5e7eb;color:#374151;';
    return 'background:#dcfce7;color:#166534;'; // active / unrendered
  }

  function renderMemberPackages(rows) {
    const body = document.getElementById('member-packages-grid-body');
    if (!body) {
      return;
    }
    window.__memberPackages = rows || [];
    if (!rows || !rows.length) {
      body.innerHTML = renderEmptyRow(6, 'No packages owned by this member yet.');
      return;
    }
    body.innerHTML = rows
      .map((row) => {
        const rendered = String(row.cmem_status || '').trim().toLowerCase() === 'rendered';
        return `
        <tr>
          <td>${row.package_name || 'N/A'}</td>
          <td><span class="assign-status-tag" style="${packageStatusStyle(row.cmem_status)}">${row.cmem_status || 'Active'}</span></td>
          <td>${formatMoney(row.package_price)}</td>
          <td>${formatMoney(row.total_paid)}</td>
          <td>${formatMoney(row.balance)}</td>
          <td><div class="member-row-actions">
            ${rendered ? '' : `<button class="ghost-btn" type="button" data-pkg-render="${row.nmp_id}">Mark Rendered</button>`}
            <button class="ghost-btn" type="button" data-pkg-delete="${row.nmp_id}">Remove</button>
          </div></td>
        </tr>`;
      })
      .join('');
  }

  function renderMemberClaims(rows) {
    const body = document.getElementById('member-claims-grid-body');
    if (!body) {
      return;
    }
    if (!rows || !rows.length) {
      body.innerHTML = renderEmptyRow(5, 'No PhilHealth claims linked to this member.');
      return;
    }
    body.innerHTML = rows
      .map((row) => `
        <tr>
          <td>${row.cseries_number || 'N/A'}</td>
          <td>${row.patient_name || 'N/A'}</td>
          <td>${row.hospital_name || 'N/A'}</td>
          <td>${row.cstatus || 'N/A'}</td>
          <td>${row.endorsed_by_name || 'N/A'}</td>
        </tr>
      `)
      .join('');
  }

  function totalPaid() {
    return Array.isArray(window.__memberCollectionsRows)
      ? window.__memberCollectionsRows.reduce((sum, row) => sum + Number(row.ncol_amount || 0), 0)
      : 0;
  }

  function renderMemberDetail(profile) {
    if (!profile) {
      return;
    }

    const fullName = joinName([profile.cmem_fname, profile.cmem_mname, profile.cmem_lname, profile.cmem_suffix]);

    if (memberDetailName) {
      memberDetailName.textContent = fullName || 'N/A';
    }

    if (memberDetailRole) {
      memberDetailRole.textContent = `${profile.cmem_status || 'N/A'} | ${profile.cpackage_name || 'N/A'}`;
    }

    // Account-status tag next to the member header. Rendered (deceased/plan used)
    // gets the highlighted style so it reads at a glance.
    if (memberAccountStatus) {
      const status = profile.cmem_status || 'N/A';
      memberAccountStatus.textContent = `Account status: ${status}`;
      const rendered = String(status).trim().toLowerCase() === 'rendered';
      memberAccountStatus.className = `assign-status-tag ${rendered ? 'assign-status-assigned' : 'assign-status-transferrable'}`;
    }

    if (memberDetailAvatar) {
      memberDetailAvatar.textContent = initialsFromName(fullName || `Member ${profile.nmem_id}`);
    }

    setFieldValue('member-birthdate', formatDate(profile.dmem_birhdate));
    setFieldValue('member-contact1', profile.cmem_contactnumber1 || 'N/A');
    setFieldValue('member-contact2', profile.cmem_contactnumber2 || 'N/A');
    setFieldValue('member-package', profile.cpackage_name || 'N/A');
    const officePct = fractionToPercent(profile.ncommission);
    setFieldValue('member-commission', officePct !== '' ? `${officePct}%` : 'N/A');
    setFieldValue('member-series-no', clean(profile.cmem_series_no) || 'N/A');
    setFieldValue('member-agent', agentLabel(profile));
    // dstatus_date only means "rendered on" when the member is actually
    // Rendered; for anyone else it is just when their status last changed.
    const isRendered = String(profile.cmem_status || '').trim().toLowerCase().startsWith('rendered');
    setFieldValue('member-rendered-date',
      isRendered && profile.dstatus_date ? formatDate(profile.dstatus_date) : 'N/A');
    setFieldValue('member-membership-date', formatDate(profile.dmem_dateofmembership));
    setFieldValue('member-status', profile.cmem_status || 'N/A');
    setFieldValue('member-membership-type', (profile.cmem_membership_type || 'old') === 'new' ? 'New Member' : 'Old Member');
    setFieldValue('member-first-name', profile.cmem_fname || 'N/A');
    setFieldValue('member-middle-name', profile.cmem_mname || 'N/A');
    setFieldValue('member-last-name', profile.cmem_lname || 'N/A');
    setFieldValue('member-suffix', profile.cmem_suffix || 'N/A');
    setFieldValue('member-gender', profile.cmem_gender || 'N/A');
    setFieldValue('member-age', calculateAge(profile.dmem_birhdate));
    setFieldValue('member-civil-status', profile.cmem_civilstatus || 'N/A');
    setFieldValue('member-place-of-birth', profile.cmem_placeofbirth || 'N/A');
    setFieldValue('member-height', profile.cmem_height || 'N/A');
    setFieldValue('member-weight', profile.cmem_weight || 'N/A');
    setFieldValue('member-house-block', clean(profile.cmem_houseblocknumber) || 'N/A');
    setFieldValue('member-street', clean(profile.cmem_street) || 'N/A');
    setFieldValue('member-sub-village', clean(profile.cmem_sub_village) || 'N/A');
    setFieldValue('member-brgy', clean(profile.cmem_brgy) || 'N/A');
    setFieldValue('member-city', clean(profile.cmem_city) || 'N/A');
    setFieldValue('member-province', clean(profile.cmem_province) || 'N/A');

    const packagePrice = Number(profile.npackage_price || 0);
    setFieldValue('member-total-balance', formatMoney(Math.max(packagePrice - totalPaid(), 0)));
  }

  function fillFormFromProfile(profile) {
    if (!memberForm || !profile) {
      return;
    }

    if (memberFormId) {
      memberFormId.value = profile.nmem_id ?? '';
    }

    // The database member ID is fixed; this separate reference ID remains editable.
    if (memberFormSerial) {
      memberFormSerial.value = profile.cmem_series_no ?? '';
      memberFormSerial.disabled = false;
    }

    Object.entries(FORM_FIELDS).forEach(([fieldId, column]) => {
      const node = el(fieldId);
      if (node) {
        node.value = clean(profile[column]);
      }
    });

    // Show the office commission as a percentage (0.10 -> 10).
    const commissionNode = el('memberFormCommission');
    if (commissionNode) {
      commissionNode.value = fractionToPercent(profile.ncommission);
    }

    if (memberFormPackage) {
      memberFormPackage.value = profile.npackage_id != null ? String(profile.npackage_id) : '';
    }
    const renderedDate = el('memberFormRenderedDate');
    if (renderedDate) {
      renderedDate.value = clean(profile.dstatus_date);
    }

    if (memberFormTitle) {
      const name = joinName([profile.cmem_fname, profile.cmem_lname]);
      memberFormTitle.textContent = `Update Member #${profile.nmem_id}${name ? ` — ${name}` : ''}`;
    }
    if (memberFormAgentId) {
      memberFormAgentId.value = profile.agent_user_id != null ? String(profile.agent_user_id) : '';
    }
    showAgentHint();
    refreshAge();
    setFeedback(`Editing member #${profile.nmem_id}. Save to write changes, or Clear / New to start over.`, false);
    updateSerialHint();
  }

  function collectPayload() {
    const payload = {};
    Object.entries(FORM_FIELDS).forEach(([fieldId, column]) => {
      const node = el(fieldId);
      payload[column] = node ? clean(node.value) || null : null;
    });

    // Convert the entered percentage (10) back to the stored fraction (0.10).
    payload.ncommission = percentToFraction(el('memberFormCommission')?.value);

    const packageValue = memberFormPackage ? clean(memberFormPackage.value) : '';
    payload.npackage_id = packageValue ? Number(packageValue) : null;
    payload.dstatus_date = clean(el('memberFormRenderedDate')?.value) || null;

    // Reference ID: blank means "next free in this series". Sent as a STRING
    // so leading zeros survive — 000001 must stay 000001, not become 1. It is
    // unique only within the old/new series, so both may hold 000001.
    const serial = memberFormSerial ? clean(memberFormSerial.value) : '';
    const editing = memberFormId ? clean(memberFormId.value) : '';
    payload.cmem_series_no = serial || null;

    // Who the member is booked under. Blank means the signed-in user, which the
    // server applies, so a blank box can never land on an unrelated account.
    const agentValue = memberFormAgentId ? clean(memberFormAgentId.value) : '';
    payload.agent_user_id = agentValue ? Number(agentValue) : null;
    return payload;
  }

  // Preview of the id a blank Member ID field would produce. Cached so the
  // hint can render without a round trip every keystroke.
  let nextAutoMemberId = null;

  async function refreshNextMemberId() {
    try {
      const result = await fetchJson('/api/members/next-id');
      nextAutoMemberId = result?.next_id ?? null;
    } catch (error) {
      console.error('Unable to read the next member id', error);
      nextAutoMemberId = null;
    }
    updateSerialHint();
  }

  function updateSerialHint() {
    if (!memberFormSerialHint) {
      return;
    }
    const editing = memberFormId ? clean(memberFormId.value) : '';
    if (editing) {
      memberFormSerialHint.textContent = `Member #${editing}. This reference ID can be updated; the member ID stays the same.`;
      return;
    }
    // The series is per membership type, so the same number can exist once in
    // the old series and once in the new one.
    const series = memberFormMembershipType && clean(memberFormMembershipType.value) === 'new' ? 'new' : 'old';
    const typed = memberFormSerial ? clean(memberFormSerial.value) : '';
    if (typed) {
      memberFormSerialHint.textContent =
        `Saved as series ${typed} in the ${series} series. Numbers are separate for old and new members.`;
      return;
    }
    memberFormSerialHint.textContent =
      `Leave blank for the next free number in the ${series} series, or type one (e.g. 000001).`;
  }

  // Mirrors the collections screen's collector hint: a blank box books the
  // member under the signed-in user, a chosen agent credits them instead.
  function showAgentHint() {
    if (!memberFormAgentHint) return;
    const session = (typeof getSession === 'function' ? getSession() : null) || {};
    const me = session.name || 'the signed-in user';
    const chosen = memberFormAgentId ? clean(memberFormAgentId.value) : '';
    memberFormAgentHint.textContent = chosen
      ? 'Booked under the agent selected above.'
      : `Leave blank to book this member under ${me}. Choose an agent to credit them instead.`;
  }

  function resetForm() {
    if (memberForm) {
      memberForm.reset();
    }
    if (memberFormId) {
      memberFormId.value = '';
    }
    if (memberFormSerial) {
      memberFormSerial.value = '';
      memberFormSerial.disabled = false;
    }
    if (memberFormTitle) {
      memberFormTitle.textContent = 'Add Member';
    }
    if (memberFormAgentId) {
      memberFormAgentId.value = '';
    }
    const renderedDate = el('memberFormRenderedDate');
    if (renderedDate) {
      renderedDate.value = '';
    }
    showAgentHint();
    refreshAge();
    // A blank form has no member, so nothing qualifies for a certificate yet.
    updateFullPaymentButtons(null, []);
    refreshNextMemberId();
    setFeedback('New member. Fill the required (*) fields and click Save Member.', false);
  }

  async function loadPackages() {
    if (!memberFormPackage) {
      return;
    }

    try {
      const packages = await fetchJson('/api/packages/recent?limit=100');
      const options = ['<option value="">Select package...</option>'].concat(
        (packages || []).map(
          (pkg) => `<option value="${pkg.npackage_id}">${pkg.cpackage_name} (${formatMoney(pkg.npackage_price)})</option>`
        )
      );
      memberFormPackage.innerHTML = options.join('');
    } catch (error) {
      console.error('Unable to load packages for dropdown', error);
    }
  }

  async function loadMemberProfile(memberId, populateForm) {
    activeMemberId = String(memberId);
    selectedProfile = null;
    setPanelState('members-list', 'loading', `Loading member ${memberId}...`);

    try {
      const [profile, beneficiaries, collections, claims, packages] = await Promise.all([
        fetchJson(`/api/member-profile/${encodeURIComponent(memberId)}`),
        fetchJson(`/api/member-beneficiaries/${encodeURIComponent(memberId)}`),
        fetchJson(`/api/member-collections/${encodeURIComponent(memberId)}`),
        fetchJson(`/api/member-claims/${encodeURIComponent(memberId)}`).catch(() => []),
        fetchJson(`/api/member-packages/${encodeURIComponent(memberId)}`).catch(() => []),
      ]);

      window.__memberCollectionsRows = collections || [];
      selectedProfile = profile;
      renderMemberDetail(profile);
      renderBeneficiaries(beneficiaries);
      renderCollections(collections);
      renderMemberClaims(claims);
      renderMemberPackages(packages);
      updateFullPaymentButtons(profile, collections);
      if (populateForm) {
        fillFormFromProfile(profile);
      }
      setPanelState('members-list', 'ready', `Loaded member ${memberId}`);
    } catch (error) {
      console.error(error);
      setPanelState('members-list', 'error', 'Member detail unavailable');
      if (beneficiariesGridBody) {
        beneficiariesGridBody.innerHTML = renderEmptyRow(5, 'Unable to load beneficiary history.');
      }
      if (memberCollectionsGridBody) {
        memberCollectionsGridBody.innerHTML = renderEmptyRow(8, 'Unable to load collection history.');
      }
    }
  }

  // ---- Certificate of Full Payment -----------------------------------------

  // Whether this member's contract is settled. Deliberately computed from the
  // SAME two figures the server's guard uses -- the package price on the member
  // record, against every payment recorded for them -- so the button and the
  // API can never disagree about who qualifies.
  function memberIsFullyPaid(profile, collections) {
    if (!profile) return false;
    const price = Number(profile.npackage_price || 0);
    if (!(price > 0)) return false;   // no contract price means nothing to settle
    const paid = (collections || []).reduce((sum, row) => sum + Number(row.ncol_amount || 0), 0);
    return paid + 0.005 >= price;
  }

  let fullPaymentEligible = false;

  function updateFullPaymentButtons(profile, collections) {
    fullPaymentEligible = memberIsFullyPaid(profile, collections);
    // Shown on the member record and on the edit form, and only once the
    // contract is actually paid off.
    [memberDetailFullPaymentButton, memberFullPaymentButton].forEach((button) => {
      if (button) button.hidden = !fullPaymentEligible;
    });
  }

  // Issue the certificate and open the printable document. Uses the shared
  // renderer so this prints exactly what the collections screen prints.
  async function issueFullPaymentCertificate() {
    if (!activeMemberId) {
      setFeedback('Select a member first to print a certificate.', true);
      return;
    }
    if (!fullPaymentEligible) {
      toast('This member has not fully paid their contract yet.', { type: 'error' });
      return;
    }
    try {
      const cert = await fetchJson('/api/certificates', {
        method: 'POST',
        body: JSON.stringify({ member_id: Number(activeMemberId), ctype: 'fullpayment' }),
      });
      const win = await window.Marmata.openFullPaymentCertificate(cert);
      if (win) {
        toast(`Issued certificate ${cert.cert_no}.`, { type: 'success' });
        setFeedback(`Issued certificate ${cert.cert_no}. Review the preview, then Print.`, false);
      } else {
        setFeedback(`Certificate ${cert.cert_no} issued, but pop-ups are blocked — allow pop-ups to print.`, true);
      }
    } catch (error) {
      const message = error.message || 'Could not issue the certificate';
      // The server states the outstanding amount when it refuses; pass it on.
      toast(message.includes('403')
        ? 'Employee login required to issue certificates.'
        : message.replace(/^.*?\b\d{3}\b[^A-Za-z]*/, ''), { type: 'error' });
    }
  }

  async function loadMembers(query = '') {
    const pageParams = membersPager ? membersPager.params() : 'limit=50&offset=0';
    // Old / New filter. Applies to both the search and the plain listing so the
    // selection survives typing in the search box.
    const typeParam = membershipFilter ? `&membership_type=${encodeURIComponent(membershipFilter)}` : '';
    // Plan status (Rendered / Unrendered). Applies to the search too, so the
    // selection survives typing in the search box.
    const statusParam = statusFilter ? `&status=${encodeURIComponent(statusFilter)}` : '';
    const approvalParam = approvalFilter ? `&approval=${encodeURIComponent(approvalFilter)}` : '';
    const paymentParam = paymentFilter ? `&payment_status=${encodeURIComponent(paymentFilter)}` : '';
    const endpoint = query
      ? `/api/members/search?q=${encodeURIComponent(query)}&${pageParams}${typeParam}${statusParam}${approvalParam}${paymentParam}`
      : `/api/members/recent?${pageParams}${typeParam}${statusParam}${approvalParam}${paymentParam}`;

    setPanelState('members-list', 'loading', query ? 'Searching members...' : 'Loading members...');

    try {
      const members = await fetchJson(endpoint);
      renderMembers(members);
      if (membersPager) membersPager.setCount(members.length);

      const params = new URLSearchParams(window.location.search);
      const memberId = params.get('memberId');
      if (memberId) {
        await loadMemberProfile(memberId, false);
      } else if (!activeMemberId && members.length) {
        await loadMemberProfile(members[0].nmem_id, false);
      }

      if (!memberId && members.length === 0) {
        setPanelState('members-list', 'ready', 'No matches found');
      }
    } catch (error) {
      console.error(error);
      setPanelState('members-list', 'error', 'Members failed');
      renderMembers([]);
    }
  }

  async function saveMember(event) {
    event.preventDefault();

    if (memberForm && typeof memberForm.reportValidity === 'function' && !memberForm.reportValidity()) {
      return;
    }

    const payload = collectPayload();
    const editingId = memberFormId ? clean(memberFormId.value) : '';
    const isUpdate = Boolean(editingId);

    const name = [payload.cmem_fname, payload.cmem_lname].filter(Boolean).join(' ') || 'this member';
    const confirmed = await modal.confirm({
      title: isUpdate ? `Update member #${editingId}` : 'Create new member',
      message: isUpdate
        ? `Save changes to ${name} (member #${editingId})?`
        : `Create a new member record for ${name}?`,
      confirmText: isUpdate ? 'Save changes' : 'Create member',
    });
    if (!confirmed) {
      return;
    }

    setPanelState('members-list', 'loading', isUpdate ? 'Updating member...' : 'Creating member...');
    setFeedback(isUpdate ? 'Saving changes...' : 'Creating member...', false);

    try {
      const result = await fetchJson(
        isUpdate ? `/api/members/${encodeURIComponent(editingId)}` : '/api/members',
        {
          method: isUpdate ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
        }
      );

      const savedId = result.nmem_id ?? editingId;
      setPanelState('members-list', 'ready', `Member #${savedId} ${isUpdate ? 'updated' : 'created'}`);
      setFeedback(`Member #${savedId} ${isUpdate ? 'updated' : 'created'} successfully.`, false);
      toast(`Member #${savedId} ${isUpdate ? 'updated' : 'created'}.`, { type: 'success' });

      closeMemberForm();
      await loadMembers(memberSearchInput?.value.trim() || '');
      await loadMemberProfile(savedId, false);
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      // Show what the server objected to (e.g. "Member ID 500 is already
      // taken") rather than a generic failure the user cannot act on.
      const reason = error && error.detail ? error.detail : '';
      setPanelState('members-list', 'error', denied ? 'Not permitted' : 'Save failed');
      setFeedback(
        denied
          ? 'Your account lacks permission to save members.'
          : reason || 'Unable to save member. Check the required fields and that the backend is running.',
        true
      );
      toast(denied ? 'Not permitted to save members.' : reason || 'Member could not be saved.', { type: 'error' });
      if (denied) {
        await modal.alert({ title: 'Not permitted', message: 'Your account lacks the permission required to add or update members.' });
      }
    }
  }

  async function updateStatusOnly() {
    const editingId = memberFormId ? clean(memberFormId.value) : '';
    if (!editingId) {
      await modal.alert({ title: 'No member selected', message: 'Click Edit on a member row before updating status only.' });
      return;
    }

    const statusNode = el('memberFormStatus');
    const status = statusNode ? clean(statusNode.value) : '';
    if (!status) {
      await modal.alert({ title: 'Choose a status', message: 'Select a status value in the form first.' });
      return;
    }

    const confirmed = await modal.confirm({
      title: `Update status for member #${editingId}`,
      message: `Set the membership status to "${status}"? This also stamps today's status date.`,
      confirmText: 'Update status',
    });
    if (!confirmed) {
      return;
    }

    setPanelState('members-list', 'loading', 'Updating status...');
    try {
      await fetchJson(`/api/members/${encodeURIComponent(editingId)}/status`, {
        method: 'PUT',
        body: JSON.stringify({ cmem_status: status }),
      });
      setPanelState('members-list', 'ready', `Status set to ${status}`);
      setFeedback(`Status updated to "${status}".`, false);
      toast(`Member #${editingId} status set to "${status}".`, { type: 'success' });
      await loadMembers(memberSearchInput?.value.trim() || '');
      await loadMemberProfile(editingId, true);
    } catch (error) {
      console.error(error);
      setPanelState('members-list', 'error', 'Status update failed');
      setFeedback('Unable to update status.', true);
      toast('Status update failed.', { type: 'error' });
    }
  }

  // Marking the member deceased sets their account status to "Rendered" (the plan
  // has been used / service rendered). This drives the status shown everywhere —
  // the member record, the grid, the SOA modal, and the print preview.
  async function markDeceased() {
    if (!activeMemberId) {
      await modal.alert({ title: 'No member selected', message: 'Open a member record first.' });
      return;
    }
    const name = selectedProfile
      ? joinName([selectedProfile.cmem_fname, selectedProfile.cmem_lname]) || `#${activeMemberId}`
      : `#${activeMemberId}`;
    const confirmed = await modal.confirm({
      title: `Mark member ${name} as deceased`,
      message: 'This sets the account status to "Rendered" (the plan is used for them / service rendered) and stamps today’s status date. Continue?',
      confirmText: 'Mark as Deceased',
      danger: true,
    });
    if (!confirmed) {
      return;
    }
    setPanelState('members-list', 'loading', 'Updating status...');
    try {
      await fetchJson(`/api/members/${encodeURIComponent(activeMemberId)}/status`, {
        method: 'PUT',
        body: JSON.stringify({ cmem_status: 'Rendered' }),
      });
      toast(`Member ${name} marked as deceased — account status set to "Rendered".`, { type: 'success' });
      await loadMembers(memberSearchInput?.value.trim() || '');
      await loadMemberProfile(activeMemberId, false);
    } catch (error) {
      console.error(error);
      setPanelState('members-list', 'error', 'Status update failed');
      const denied = String(error && error.message).includes('403');
      toast(denied ? 'You lack permission to update this member.' : 'Could not mark as deceased.', { type: 'error' });
    }
  }

  async function openCertificate(kind) {
    if (!activeMemberId) {
      setFeedback('Select a member first to print a certificate.', true);
      return;
    }

    // Issue an official, auto-numbered certificate from the backend.
    let cert;
    try {
      cert = await fetchJson('/api/certificates', {
        method: 'POST',
        body: JSON.stringify({ member_id: Number(activeMemberId), ctype: kind }),
      });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      setFeedback(denied ? 'Employee login required to issue certificates.' : 'Could not issue the certificate.', true);
      return;
    }

    const isCoverage = kind === 'coverage';
    const title = isCoverage ? 'CERTIFICATE OF COVERAGE' : 'CERTIFICATE OF FULL PAYMENT';
    const name = cert.member_name || `Member ${cert.member_id}`;
    const body = isCoverage
      ? `This certifies that <strong>${name}</strong> (Member ID ${cert.member_id}) is a covered member of the
         <strong>${cert.package_name || 'N/A'}</strong> package, effective ${formatDate(cert.membership_date)}.`
      : `This certifies that <strong>${name}</strong> (Member ID ${cert.member_id}) has settled payments totalling
         <strong>PHP ${formatMoney(cert.total_paid)}</strong> for the <strong>${cert.package_name || 'N/A'}</strong> package
         (contract price PHP ${formatMoney(cert.package_price)}, remaining balance PHP ${formatMoney(cert.balance)}).`;

    const styles = `
        .cert { border: 3px double #0f4c81; padding: 48px; text-align: center; position: relative; }
        .certno { position: absolute; top: 16px; right: 20px; font-size: 13px; color: #475569; }
        .cert h1 { color: #0f4c81; letter-spacing: 2px; }
        .cert h2 { margin: 4px 0 24px; font-weight: 600; }
        .cert p { font-size: 15px; line-height: 1.8; }
        .cert .meta { margin-top: 10px; font-size: 13px; color: #475569; }
        .cert .sign { margin-top: 80px; display: inline-block; border-top: 1px solid #0f172a; padding-top: 6px; }`;

    const certBody = `
      <div class="cert">
        <div class="certno">Certificate No. ${cert.cert_no}</div>
        <h1>MATA MEMORIAL CHAPEL</h1>
        <h2>${title}</h2>
        <p>${body}</p>
        <p>Issued this day as a record of the member's standing in the Mata Memorial Chapel system.</p>
        <div class="meta">Date Issued: ${formatDate(cert.dissued)}</div>
        <div class="sign">Authorized Signature</div>
      </div>`;

    const win = window.Marmata.openPrintPreview({
      title: `${title} — ${name}`,
      brandHeader: false,
      styles,
      html: certBody,
    });
    if (win) {
      setFeedback(`Issued ${title.toLowerCase()} ${cert.cert_no}. Review the preview, then Print.`, false);
      toast(`Issued ${title.toLowerCase()} ${cert.cert_no}.`, { type: 'success' });
    } else {
      setFeedback(`Certificate ${cert.cert_no} issued, but pop-ups are blocked — allow pop-ups to print.`, true);
    }
  }

  // Open a printable Statement of Account for the member currently on screen.
  // Uses the already-loaded profile + collection rows so it works offline of the
  // certificate endpoint and reflects exactly what the SOA table shows.
  function printSoa() {
    if (!selectedProfile || !activeMemberId) {
      setFeedback('Select a member first to preview the statement of account.', true);
      return;
    }

    const profile = selectedProfile;
    const rows = Array.isArray(window.__memberCollectionsRows) ? window.__memberCollectionsRows : [];
    const fullName = joinName([profile.cmem_fname, profile.cmem_mname, profile.cmem_lname, profile.cmem_suffix]) || `Member ${profile.nmem_id}`;
    const packageName = profile.cpackage_name || 'N/A';
    const packagePrice = Number(profile.npackage_price || 0);
    const paid = rows.reduce((sum, row) => sum + Number(row.ncol_amount || 0), 0);
    const balance = Math.max(packagePrice - paid, 0);

    const accountStatus = profile.cmem_status || 'N/A';
    const isRendered = String(accountStatus).trim().toLowerCase() === 'rendered';

    const escapeHtml = (value) => String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // Last column: the member's own signature, captured when they handed the
    // money over. Where one exists it IS the proof of payment, so it is shown
    // as the image plus the date it was signed; otherwise the cell says so
    // plainly rather than implying a signature was collected.
    const signatureCell = (row) => {
      const sig = String(row.member_signature || '');
      if (sig.startsWith('data:image/')) {
        const when = row.signed_at ? formatDate(row.signed_at) : '';
        return `<div class="sig-wrap">
                  <img class="sig-img" src="${escapeHtml(sig)}" alt="Signed by the member" />
                  <span class="sig-note">Paid by the member${when ? ` &mdash; ${escapeHtml(when)}` : ''}</span>
                </div>`;
      }
      return '<span class="sig-none">No signature on file</span>';
    };

    const bodyRows = rows.length
      ? rows.map((row, index) => `
          <tr>
            <td>${index + 1}</td>
            <td>${escapeHtml(row.ccol_or_number || 'N/A')}</td>
            <td>${escapeHtml(row.package_name || 'N/A')}</td>
            <td>${escapeHtml(row.payment_type || 'Contribution')}</td>
            <td class="num">${formatMoney(row.ncol_amount)}</td>
            <td>${formatDate(row.dcol_or_date)}</td>
            <td>${escapeHtml(row.isrecieved || row.c_comstatus || 'N/A')}</td>
            <td>${escapeHtml(row.collector_label || joinName([row.first_name, row.middle_name, row.last_name, row.suffix]) || 'N/A')}</td>
            <td class="sig">${signatureCell(row)}</td>
          </tr>`).join('')
      : '<tr><td colspan="9" style="text-align:center;">No payment transactions recorded.</td></tr>';

    const styles = `
        .head { border-bottom: 3px double #0f4c81; padding-bottom: 12px; margin-bottom: 18px; position: relative; }
        .head h1 { color: #0f4c81; letter-spacing: 1px; margin: 0; font-size: 20px; }
        .head h2 { margin: 2px 0 0; font-weight: 600; font-size: 15px; color: #334155; }
        .status-stamp { position: absolute; top: 2px; right: 0; border: 2.5px solid #0f766e; color: #0f766e;
          background: rgba(15, 118, 110, 0.06); font-weight: 800; letter-spacing: 2px; text-transform: uppercase;
          padding: 6px 16px; border-radius: 8px; transform: rotate(-4deg); font-size: 16px; }
        .status-stamp.rendered { border-color: #0f766e; color: #0f766e; }
        .status-stamp.active { border-color: #64748b; color: #475569; background: rgba(100, 116, 139, 0.06);
          transform: none; font-size: 13px; letter-spacing: 1px; }
        .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; font-size: 13px; margin: 14px 0 18px; }
        .meta span { color: #475569; }
        td.num, th.num { text-align: right; }
        .totals { margin-top: 16px; font-size: 14px; text-align: right; }
        .totals div { margin: 2px 0; }
        .sign { margin-top: 70px; display: inline-block; border-top: 1px solid #0f172a; padding-top: 6px; font-size: 13px; }
        /* Signature column. Kept small so a long statement still prints tidily,
           and print-colour-adjust so the ink is not dropped by the printer. */
        td.sig { width: 150px; text-align: center; }
        .sig-wrap { display: flex; flex-direction: column; align-items: center; gap: 2px; }
        .sig-img { max-width: 140px; max-height: 44px; object-fit: contain;
          -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .sig-note { font-size: 9px; color: #0f766e; font-weight: 600; letter-spacing: 0.2px; }
        .sig-none { font-size: 9px; color: #94a3b8; font-style: italic; }`;

    const body = `
      <div class="head">
        <div class="status-stamp ${isRendered ? 'rendered' : 'active'}">${escapeHtml(isRendered ? 'Rendered' : accountStatus)}</div>
        <h1>MATA MEMORIAL CHAPEL</h1>
        <h2>STATEMENT OF ACCOUNT</h2>
      </div>
      <div class="meta">
        <div><span>Member:</span> <strong>${escapeHtml(fullName)}</strong></div>
        <div><span>Serial No.:</span> <strong>${escapeHtml(profile.cmem_series_no || 'N/A')}</strong></div>
        <div><span>Membership Type:</span> <strong>${(profile.cmem_membership_type || 'old') === 'new' ? 'New Member' : 'Old Member'}</strong></div>
        <div><span>Ref ID:</span> <strong>${escapeHtml(profile.nmem_id)}</strong></div>
        <div><span>Package:</span> <strong>${escapeHtml(packageName)}</strong></div>
        <div><span>Contract Price:</span> <strong>PHP ${formatMoney(packagePrice)}</strong></div>
        <div><span>Membership Date:</span> <strong>${formatDate(profile.dmem_dateofmembership)}</strong></div>
        <div><span>Account Status:</span> <strong>${escapeHtml(accountStatus)}</strong></div>
        <div><span>Agent:</span> <strong>${escapeHtml(agentLabel(profile))}</strong></div>
        <div><span>Commission Rate:</span> <strong>${escapeHtml(commissionLabel(profile.ncommission))}</strong></div>
      </div>
      <table>
        <thead>
          <tr><th>#</th><th>OR No.</th><th>Package</th><th>Payment Type</th><th class="num">Amount</th><th>Date</th><th>Status</th><th>Collector</th><th>Member's Signature</th></tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
      <div class="totals">
        <div>Total Paid: <strong>PHP ${formatMoney(paid)}</strong></div>
        <div>Remaining Balance: <strong>PHP ${formatMoney(balance)}</strong></div>
      </div>
      <div class="sign">Authorized Signature</div>`;

    const win = window.Marmata.openPrintPreview({
      title: `Statement of Account — ${fullName}`,
      brandHeader: false,
      styles,
      html: body,
    });
    setFeedback(win ? 'Opened statement of account print preview.' : 'Allow pop-ups to open the statement of account.', !win);
  }

  // A full "Account Statement & Details" printout: the member's personal details,
  // address, contact, every package owned, and the whole payment history.
  function printAccountStatement() {
    if (!selectedProfile || !activeMemberId) {
      setFeedback('Select a member first to print the account statement.', true);
      return;
    }
    const p = selectedProfile;
    const packages = Array.isArray(window.__memberPackages) ? window.__memberPackages : [];
    const payments = Array.isArray(window.__memberCollectionsRows) ? window.__memberCollectionsRows : [];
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
            <td>${esc(r.collector_label || joinName([r.first_name, r.middle_name, r.last_name, r.suffix]) || 'N/A')}</td>
          </tr>`).join('')
      : '<tr><td colspan="8" style="text-align:center;">No payment transactions recorded.</td></tr>';

    const styles = `
      .head { border-bottom: 3px double #0f4c81; padding-bottom: 12px; margin-bottom: 16px; position: relative; }
      .head h1 { color: #0f4c81; letter-spacing: 1px; margin: 0; font-size: 20px; }
      .head h2 { margin: 2px 0 0; font-weight: 600; font-size: 15px; color: #334155; }
      .status-stamp { position: absolute; top: 2px; right: 0; border: 2.5px solid #0f766e; color: #0f766e;
        background: rgba(15, 118, 110, 0.06); font-weight: 800; letter-spacing: 2px; text-transform: uppercase;
        padding: 6px 16px; border-radius: 8px; transform: rotate(-4deg); font-size: 15px; }
      .sec-title { margin: 18px 0 6px; font-size: 13px; font-weight: 700; color: #0f4c81; text-transform: uppercase; letter-spacing: 1px; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 24px; font-size: 12.5px; }
      .grid span, .meta span { color: #475569; }
      .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 24px; font-size: 13px; margin: 8px 0; }
      td.num, th.num { text-align: right; }
      .totals { margin-top: 12px; font-size: 14px; text-align: right; }`;

    const body = `
      <div class="head">
        ${isRendered ? '<div class="status-stamp">Rendered</div>' : ''}
        <h1>MATA MEMORIAL CHAPEL</h1>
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
      <div class="totals">Total Paid (all packages): <strong>PHP ${formatMoney(totalPaidAll)}</strong></div>
      <div style="margin-top:60px;display:inline-block;border-top:1px solid #0f172a;padding-top:6px;font-size:13px;">Authorized Signature</div>`;

    const win = window.Marmata.openPrintPreview({
      title: `Account Statement & Details — ${fullName}`,
      brandHeader: false,
      styles,
      html: body,
    });
    setFeedback(win ? 'Opened Account Statement & Details.' : 'Allow pop-ups to open the account statement.', !win);
  }

  // Member detail and the add/update form are shown as modals so the grid is full-width.
  let detailEntry = null;
  let formEntry = null;
  function openMemberDetail(title) {
    detailEntry = modal.panel(document.getElementById('memberDetailPanel'), { title: title || 'Member record', size: 'lg' });
  }
  function openMemberForm(title) {
    formEntry = modal.panel(document.getElementById('memberFormPanel'), { title: title || 'Member', size: 'lg' });
  }
  function closeMemberForm() {
    if (formEntry) { formEntry.close(true); formEntry = null; }
  }

  // Dashboard-style summary cards at the top of the Members page. Best-effort:
  // if the summary endpoint is unavailable, hide the row rather than show "--".
  async function loadMembersSummary() {
    const section = document.getElementById('members-summary');
    if (!section) return;
    try {
      const summary = await fetchJson('/api/dashboard-summary');
      setSummaryValue('total_members', summary.total_members ?? 0);
      setSummaryValue('rendered_members', summary.rendered_members ?? 0);
      setSummaryValue('unrendered_members', summary.unrendered_members ?? 0);
      setSummaryValue('new_members_month', summary.new_members_month ?? 0);
    } catch (error) {
      console.error(error);
      section.hidden = true;
    }
  }

  highlightActiveView();
  wireMenuToggle();
  loadMembersSummary();
  loadPackages();

  if (membersGridBody) {
    membersGridBody.addEventListener('click', async (event) => {
      const selectButton = event.target.closest('[data-member-select]');
      const editButton = event.target.closest('[data-member-edit]');
      const beneficiaryButton = event.target.closest('[data-member-beneficiaries]');
      const deleteButton = event.target.closest('[data-member-delete]');

      // Checked before the others so the row's own click handler cannot open
      // the record underneath the confirmation.
      if (deleteButton) {
        event.stopPropagation();
        await deleteMember(deleteButton.dataset.memberDelete, deleteButton.dataset.memberName);
        return;
      }

      const approveButton = event.target.closest('[data-member-approve]');
      if (approveButton) {
        event.stopPropagation();
        await decideMember(approveButton.dataset.memberApprove, approveButton.dataset.memberName, 'Approved');
        return;
      }

      const declineButton = event.target.closest('[data-member-decline]');
      if (declineButton) {
        event.stopPropagation();
        await decideMember(declineButton.dataset.memberDecline, declineButton.dataset.memberName, 'Declined');
        return;
      }

      if (selectButton) {
        await loadMemberProfile(selectButton.dataset.memberSelect, false);
        openMemberDetail('Member record');
        return;
      }

      if (editButton) {
        await loadMemberProfile(editButton.dataset.memberEdit, true);
        openMemberForm(`Update member #${editButton.dataset.memberEdit}`);
        return;
      }

      if (beneficiaryButton) {
        const memberId = beneficiaryButton.dataset.memberBeneficiaries;
        window.location.href = `beneficiaries.html?member_id=${encodeURIComponent(memberId)}`;
        return;
      }

      const row = event.target.closest('tr[data-member-id]');
      if (row) {
        await loadMemberProfile(row.dataset.memberId, false);
        openMemberDetail('Member record');
      }
    });
  }

  if (memberRefreshButton) {
    memberRefreshButton.addEventListener('click', () => loadMembers(memberSearchInput?.value.trim() || ''));
  }

  if (memberSearchInput) {
    memberSearchInput.addEventListener('input', () => {
      if (membersPager) membersPager.reset();
      loadMembers(memberSearchInput.value.trim());
    });
  }

  membersPager = createPager('members-grid-body', () => loadMembers(memberSearchInput?.value.trim() || ''), { initialSize: 50 });

  document.querySelectorAll('[data-membership-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-membership-filter]').forEach((b) => b.classList.remove('is-active'));
      button.classList.add('is-active');
      membershipFilter = button.getAttribute('data-membership-filter') || '';
      if (membersPager) membersPager.reset();
      loadMembers(memberSearchInput?.value.trim() || '');
    });
  });

  document.querySelectorAll('[data-status-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-status-filter]').forEach((b) => b.classList.remove('is-active'));
      button.classList.add('is-active');
      statusFilter = button.getAttribute('data-status-filter') || '';
      if (membersPager) membersPager.reset();
      loadMembers(memberSearchInput?.value.trim() || '');
    });
  });

  document.querySelectorAll('[data-approval-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-approval-filter]').forEach((b) => b.classList.remove('is-active'));
      button.classList.add('is-active');
      approvalFilter = button.getAttribute('data-approval-filter') || '';
      if (membersPager) membersPager.reset();
      loadMembers(memberSearchInput?.value.trim() || '');
    });
  });

  document.querySelectorAll('[data-payment-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-payment-filter]').forEach((b) => b.classList.remove('is-active'));
      button.classList.add('is-active');
      paymentFilter = button.getAttribute('data-payment-filter') || '';
      if (membersPager) membersPager.reset();
      loadMembers(memberSearchInput?.value.trim() || '');
    });
  });

  if (memberAddButton) {
    memberAddButton.addEventListener('click', () => {
      resetForm();
      openMemberForm('Add member');
      el('memberFormFirstName')?.focus();
    });
  }

  if (memberUpdateButton) {
    memberUpdateButton.addEventListener('click', () => {
      if (selectedProfile) {
        fillFormFromProfile(selectedProfile);
        openMemberForm(`Update member #${selectedProfile.nmem_id}`);
      } else {
        modal.alert({ title: 'No member selected', message: 'Click a member row first, then Update Selected.' });
      }
    });
  }

  if (memberClearButton) {
    memberClearButton.addEventListener('click', resetForm);
  }

  if (memberForm) {
    memberForm.addEventListener('submit', saveMember);
    // Click-to-select the agent instead of typing a user id. Leaving it blank
    // books the member under the signed-in user, which the server enforces.
    if (memberFormAgentId) {
      wirePicker({
        input: memberFormAgentId,
        pick: () => window.Marmata.pickEmployee({ title: 'Select Agent', limit: 10 }),
        getId: (r) => r.id,
        getLabel: (r) => r.full_name,
      });
      memberFormAgentId.addEventListener('input', showAgentHint);
      memberFormAgentId.addEventListener('change', showAgentHint);
    }
    el('memberFormBirthdate')?.addEventListener('input', refreshAge);
    el('memberFormBirthdate')?.addEventListener('change', refreshAge);
    if (memberFormSerial) {
      memberFormSerial.addEventListener('input', updateSerialHint);
    }
    if (memberFormMembershipType) {
      memberFormMembershipType.addEventListener('change', updateSerialHint);
    }
    refreshNextMemberId();
  }

  if (memberUpdateStatusButton) {
    memberUpdateStatusButton.addEventListener('click', updateStatusOnly);
  }

  if (memberCoverageButton) {
    memberCoverageButton.addEventListener('click', () => openCertificate('coverage'));
  }

  if (memberFullPaymentButton) {
    memberFullPaymentButton.addEventListener('click', issueFullPaymentCertificate);
  }

  if (memberDetailFullPaymentButton) {
    memberDetailFullPaymentButton.addEventListener('click', issueFullPaymentCertificate);
  }

  if (memberPrintButton) {
    memberPrintButton.addEventListener('click', () => {
      if (!activeMemberId) {
        setFeedback('Select a member first to print the record.', true);
        return;
      }
      const name = selectedProfile
        ? joinName([selectedProfile.cmem_fname, selectedProfile.cmem_mname, selectedProfile.cmem_lname, selectedProfile.cmem_suffix])
        : '';
      window.Marmata.openPrintPreview({
        title: 'Member Record',
        subtitle: name,
        sourceEl: document.getElementById('memberDetailPanel'),
      });
    });
  }

  if (memberAccountStatementButton) {
    memberAccountStatementButton.addEventListener('click', printAccountStatement);
  }

  if (soaPrintButton) {
    soaPrintButton.addEventListener('click', printSoa);
  }

  if (memberMarkDeceasedButton) {
    memberMarkDeceasedButton.addEventListener('click', markDeceased);
  }

  // ---- Multiple packages per member ----
  async function openAddPackage() {
    if (!activeMemberId) {
      await modal.alert({ title: 'No member selected', message: 'Open a member record first.' });
      return;
    }
    let packages = [];
    try { packages = await fetchJson('/api/packages/recent?limit=200'); } catch (error) { /* ignore */ }
    const options = (packages || [])
      .map((p) => `<option value="${p.npackage_id}">${p.cpackage_name} (${formatMoney(p.npackage_price)})</option>`)
      .join('');
    const entry = modal.open({
      title: 'Add a package to this member',
      bodyHTML: `
        <p class="modal-message">This adds a NEW package to the existing member — it does not create a new member.</p>
        <div class="auth-field"><label for="apPackage">Package</label><select class="auth-input" id="apPackage">${options}</select></div>
        <div class="auth-field"><label for="apStatus">Status</label><select class="auth-input" id="apStatus"><option value="Active">Active</option><option value="Unrendered">Unrendered</option></select></div>`,
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        {
          label: 'Add package', variant: 'primary', closeOnClick: false,
          onClick: async () => {
            const npackageId = Number(document.getElementById('apPackage')?.value || 0);
            const status = document.getElementById('apStatus')?.value || 'Active';
            if (!npackageId) { return; }
            try {
              await fetchJson('/api/member-packages', { method: 'POST', body: JSON.stringify({ nmem_id: Number(activeMemberId), npackage_id: npackageId, cmem_status: status }) });
              entry.close(true);
              toast('Package added to the member.', { type: 'success' });
              await loadMemberProfile(activeMemberId, false);
            } catch (error) {
              toast('Could not add the package.', { type: 'error' });
            }
          },
        },
      ],
    });
  }

  document.getElementById('memberAddPackageButton')?.addEventListener('click', openAddPackage);

  document.getElementById('member-packages-grid-body')?.addEventListener('click', async (event) => {
    const renderBtn = event.target.closest('[data-pkg-render]');
    const delBtn = event.target.closest('[data-pkg-delete]');
    if (renderBtn) {
      const ok = await modal.confirm({ title: 'Mark package as Rendered', message: 'Mark this package as Rendered (service used / completed)?', confirmText: 'Mark Rendered', danger: true });
      if (!ok) return;
      try {
        await fetchJson(`/api/member-packages/${encodeURIComponent(renderBtn.dataset.pkgRender)}/status`, { method: 'PUT', body: JSON.stringify({ cmem_status: 'Rendered' }) });
        toast('Package marked as Rendered.', { type: 'success' });
        await loadMemberProfile(activeMemberId, false);
      } catch (error) { toast('Could not update the package.', { type: 'error' }); }
    } else if (delBtn) {
      const ok = await modal.confirm({ title: 'Remove package', message: 'Remove this package from the member? Its payments will be detached.', confirmText: 'Remove', danger: true });
      if (!ok) return;
      try {
        await fetchJson(`/api/member-packages/${encodeURIComponent(delBtn.dataset.pkgDelete)}`, { method: 'DELETE' });
        toast('Package removed.', { type: 'success' });
        await loadMemberProfile(activeMemberId, false);
      } catch (error) { toast('Could not remove the package.', { type: 'error' }); }
    }
  });

  loadMembers().catch((error) => {
    console.error(error);
    setPanelState('members-list', 'error', 'Members failed');
  });
})();
