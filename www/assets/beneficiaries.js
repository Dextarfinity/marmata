(function () {
  const {
    fetchJson,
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
    wirePicker,
    createPager,
    toast,
  } = window.Marmata;

  let beneficiariesPager = null;

  const beneficiariesGridBody = document.getElementById('beneficiaries-grid-body');
  const beneficiaryDetailTitle = document.getElementById('beneficiary-detail-title');
  const beneficiaryDetailMeta = document.getElementById('beneficiary-detail-meta');
  const beneficiaryDetailAvatar = document.getElementById('beneficiary-detail-avatar');
  const beneficiarySearchInput = document.getElementById('beneficiarySearchInput');
  const beneficiaryMemberInput = document.getElementById('beneficiaryMemberInput');
  const beneficiaryRefreshButton = document.getElementById('beneficiaryRefreshButton');
  const beneficiaryAddButton = document.getElementById('beneficiaryAddButton');
  const beneficiaryUpdateButton = document.getElementById('beneficiaryUpdateButton');
  const beneficiaryClearButton = document.getElementById('beneficiaryClearButton');
  const printBeneficiariesButton = document.getElementById('printBeneficiariesButton');
  const beneficiaryForm = document.getElementById('beneficiaryForm');
  const beneficiaryFormId = document.getElementById('beneficiaryFormId');
  const beneficiaryFormMemberId = document.getElementById('beneficiaryFormMemberId');
  const beneficiaryFormFirstName = document.getElementById('beneficiaryFormFirstName');
  const beneficiaryFormMiddleName = document.getElementById('beneficiaryFormMiddleName');
  const beneficiaryFormLastName = document.getElementById('beneficiaryFormLastName');
  const beneficiaryFormSuffix = document.getElementById('beneficiaryFormSuffix');
  const beneficiaryFormAge = document.getElementById('beneficiaryFormAge');
  const beneficiaryFormRelationship = document.getElementById('beneficiaryFormRelationship');
  const beneficiaryFormContact = document.getElementById('beneficiaryFormContact');
  const beneficiaryFormAgeIndicator = document.getElementById('beneficiaryFormAgeIndicator');

  const fieldNodes = {
    nbeneficiaries_id: document.querySelector('[data-beneficiary-field="nbeneficiaries_id"]'),
    member_name: document.querySelector('[data-beneficiary-field="member_name"]'),
    cben_ageindicator: document.querySelector('[data-beneficiary-field="cben_ageindicator"]'),
    cben_relationship: document.querySelector('[data-beneficiary-field="cben_relationship"]'),
    cben_contact: document.querySelector('[data-beneficiary-field="cben_contact"]'),
  };

  let selectedBeneficiaryId = null;
  let activeFilter = { q: '', member_id: '' };

  function normalizeRow(row) {
    return {
      nbeneficiaries_id: row.nbeneficiaries_id,
      nmem_id: row.nmem_id,
      member_name: row.member_name,
      member_gender: row.member_gender,
      member_status: row.member_status,
      cben_fname: row.cben_fname,
      cben_mname: row.cben_mname,
      cben_clname: row.cben_clname,
      cben_suffix: row.cben_suffix,
      cben_age: row.cben_age,
      cben_ageindicator: row.cben_ageindicator,
      cben_relationship: row.cben_relationship,
      cben_contact: row.cben_contact,
    };
  }

  function renderGrid(rows) {
    if (!beneficiariesGridBody) {
      return;
    }

    if (!rows.length) {
      beneficiariesGridBody.innerHTML = renderEmptyRow(9, 'No beneficiary records found.');
      return;
    }

    beneficiariesGridBody.innerHTML = rows
      .map((row, index) => `
        <tr data-beneficiary-id="${row.nbeneficiaries_id}">
          <td>${index + 1}</td>
          <td>${row.member_name || 'N/A'}</td>
          <td>${row.cben_fname || 'N/A'}</td>
          <td>${row.cben_mname || 'N/A'}</td>
          <td>${row.cben_clname || 'N/A'}</td>
          <td>${row.cben_suffix || 'N/A'}</td>
          <td>${row.cben_age ?? 'N/A'}</td>
          <td>${row.cben_relationship || 'N/A'}</td>
          <td>${row.cben_contact || 'N/A'}</td>
        </tr>
      `)
      .join('');
  }

  function renderDetail(row) {
    if (!row) {
      return;
    }

    const fullName = joinName([row.cben_fname, row.cben_mname, row.cben_clname, row.cben_suffix]);

    if (beneficiaryDetailTitle) {
      beneficiaryDetailTitle.textContent = fullName || `Beneficiary ${row.nbeneficiaries_id}`;
    }
    if (beneficiaryDetailMeta) {
      beneficiaryDetailMeta.textContent = `${row.member_name || 'N/A'} | ${row.cben_relationship || 'N/A'} | ${row.member_status || 'N/A'}`;
    }
    if (beneficiaryDetailAvatar) {
      beneficiaryDetailAvatar.textContent = initialsFromName(fullName || `B ${row.nbeneficiaries_id}`);
    }

    setFieldValue(fieldNodes.nbeneficiaries_id, row.nbeneficiaries_id ?? 'N/A');
    setFieldValue(fieldNodes.member_name, row.member_name || 'N/A');
    setFieldValue(fieldNodes.cben_ageindicator, row.cben_ageindicator || 'N/A');
    setFieldValue(fieldNodes.cben_relationship, row.cben_relationship || 'N/A');
    setFieldValue(fieldNodes.cben_contact, row.cben_contact || 'N/A');

    if (beneficiaryFormId) beneficiaryFormId.value = row.nbeneficiaries_id ?? '';
    if (beneficiaryFormMemberId) beneficiaryFormMemberId.value = row.nmem_id ?? '';
    if (beneficiaryFormFirstName) beneficiaryFormFirstName.value = row.cben_fname || '';
    if (beneficiaryFormMiddleName) beneficiaryFormMiddleName.value = row.cben_mname || '';
    if (beneficiaryFormLastName) beneficiaryFormLastName.value = row.cben_clname || '';
    if (beneficiaryFormSuffix) beneficiaryFormSuffix.value = row.cben_suffix || '';
    if (beneficiaryFormAge) beneficiaryFormAge.value = row.cben_age ?? '';
    if (beneficiaryFormRelationship) beneficiaryFormRelationship.value = row.cben_relationship || '';
    if (beneficiaryFormContact) beneficiaryFormContact.value = row.cben_contact || '';
    if (beneficiaryFormAgeIndicator) beneficiaryFormAgeIndicator.value = row.cben_ageindicator || '';
  }

  async function loadBeneficiaryDetail(beneficiaryId) {
    selectedBeneficiaryId = String(beneficiaryId);
    setPanelState('beneficiaries-status', 'loading', `Loading beneficiary ${beneficiaryId}...`);

    try {
      const row = normalizeRow(await fetchJson(`/api/beneficiaries/${encodeURIComponent(beneficiaryId)}`));
      renderDetail(row);
      setPanelState('beneficiaries-status', 'ready', `Loaded beneficiary ${beneficiaryId}`);
    } catch (error) {
      console.error(error);
      setPanelState('beneficiaries-status', 'error', 'Beneficiary detail unavailable');
    }
  }

  async function loadBeneficiaries() {
    const q = beneficiarySearchInput?.value.trim() || '';
    const member_id = beneficiaryMemberInput?.value.trim() || '';
    activeFilter = { q, member_id };

    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (member_id) params.set('member_id', member_id);
    const pageParams = beneficiariesPager ? beneficiariesPager.params() : 'limit=50&offset=0';
    params.set('limit', pageParams.split('&')[0].split('=')[1]);
    params.set('offset', pageParams.split('&')[1].split('=')[1]);

    // The /search endpoint filters by q; /recent ignores it, so pick based on the query.
    const listEndpoint = q ? '/api/beneficiaries/search' : '/api/beneficiaries/recent';

    setPanelState('beneficiaries-status', 'loading', q || member_id ? 'Searching beneficiaries...' : 'Loading beneficiaries...');

    try {
      const [summary, rows] = await Promise.all([
        fetchJson('/api/beneficiaries/summary'),
        fetchJson(`${listEndpoint}?${params.toString()}`),
      ]);

      setSummaryValue('total_beneficiaries', summary.total_beneficiaries ?? 0);
      setSummaryValue('member_count', summary.member_count ?? 0);
      setSummaryValue('categorized_beneficiaries', summary.categorized_beneficiaries ?? 0);

      const normalizedRows = (rows || []).map(normalizeRow);
      if (beneficiariesPager) beneficiariesPager.setCount(normalizedRows.length);
      renderGrid(normalizedRows);

      const paramsFromUrl = new URLSearchParams(window.location.search);
      const beneficiaryId = paramsFromUrl.get('beneficiaryId');
      if (beneficiaryId) {
        await loadBeneficiaryDetail(beneficiaryId);
      } else if (!selectedBeneficiaryId && normalizedRows.length) {
        await loadBeneficiaryDetail(normalizedRows[0].nbeneficiaries_id);
      }

      if (!normalizedRows.length) {
        setPanelState('beneficiaries-status', 'ready', 'No matches found');
      } else {
        setPanelState('beneficiaries-status', 'ready', 'Beneficiaries loaded');
      }
    } catch (error) {
      console.error(error);
      setPanelState('beneficiaries-status', 'error', 'Beneficiaries failed');
      renderGrid([]);
    }
  }

  // Blank the shared detail header so the "Add" flow doesn't show the last
  // selected beneficiary at the top of the panel.
  function resetDetailDisplay() {
    if (beneficiaryDetailTitle) beneficiaryDetailTitle.textContent = 'New beneficiary';
    if (beneficiaryDetailMeta) beneficiaryDetailMeta.textContent = 'Fill in the form below to add a new beneficiary.';
    if (beneficiaryDetailAvatar) beneficiaryDetailAvatar.textContent = '+';
    setFieldValue(fieldNodes.nbeneficiaries_id, '--');
    setFieldValue(fieldNodes.member_name, '--');
    setFieldValue(fieldNodes.cben_ageindicator, '--');
    setFieldValue(fieldNodes.cben_relationship, '--');
    setFieldValue(fieldNodes.cben_contact, '--');
  }

  function clearForm() {
    selectedBeneficiaryId = null;
    beneficiaryForm?.reset();
    if (beneficiaryFormId) beneficiaryFormId.value = '';
    if (beneficiaryFormMemberId) beneficiaryFormMemberId.value = '';
    resetDetailDisplay();
  }

  async function submitBeneficiary(event) {
    event.preventDefault();

    const payload = {
      nmem_id: Number(beneficiaryFormMemberId?.value || 0),
      cben_fname: beneficiaryFormFirstName?.value.trim() || '',
      cben_mname: beneficiaryFormMiddleName?.value.trim() || '',
      cben_clname: beneficiaryFormLastName?.value.trim() || '',
      cben_suffix: beneficiaryFormSuffix?.value.trim() || '',
      cben_age: beneficiaryFormAge?.value ? Number(beneficiaryFormAge.value) : null,
      cben_ageindicator: beneficiaryFormAgeIndicator?.value.trim() || '',
      cben_relationship: beneficiaryFormRelationship?.value.trim() || '',
      cben_contact: beneficiaryFormContact?.value.trim() || '',
    };

    if (!payload.nmem_id || !payload.cben_fname || !payload.cben_clname) {
      setPanelState('beneficiaries-status', 'error', 'Member, first name, and last name are required');
      await modal.alert({ title: 'Missing details', message: 'Member ID, first name, and last name are required to save a beneficiary.' });
      return;
    }

    const isUpdate = Boolean(selectedBeneficiaryId);
    const benName = [payload.cben_fname, payload.cben_clname].filter(Boolean).join(' ');
    const confirmed = await modal.confirm({
      title: isUpdate ? `Update beneficiary #${selectedBeneficiaryId}` : 'Add new beneficiary',
      message: `${isUpdate ? 'Save changes to' : 'Add'} ${benName} for member #${payload.nmem_id}?`,
      confirmText: isUpdate ? 'Save beneficiary' : 'Add beneficiary',
    });
    if (!confirmed) {
      return;
    }

    try {
      const method = selectedBeneficiaryId ? 'PUT' : 'POST';
      const endpoint = selectedBeneficiaryId ? `/api/beneficiaries/${encodeURIComponent(selectedBeneficiaryId)}` : '/api/beneficiaries';
      const result = await fetchJson(endpoint, {
        method,
        body: JSON.stringify(payload),
      });

      selectedBeneficiaryId = String(result.nbeneficiaries_id);
      closeBeneficiaryPanel();
      await loadBeneficiaries();
      setPanelState('beneficiaries-status', 'ready', `${method === 'POST' ? 'Created' : 'Updated'} beneficiary ${result.nbeneficiaries_id}`);
      toast(`Beneficiary #${result.nbeneficiaries_id} ${method === 'POST' ? 'added' : 'updated'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      setPanelState('beneficiaries-status', 'error', denied ? 'Not permitted' : (error.message || 'Save failed'));
      toast(denied ? 'Not permitted to save beneficiaries.' : 'The beneficiary could not be saved.', { type: 'error' });
      await modal.alert({
        title: denied ? 'Not permitted' : 'Save failed',
        message: denied ? 'Your account lacks permission to save beneficiaries.' : 'The beneficiary could not be saved.',
      });
    }
  }

  // The detail + add/update form lives in a modal so the grid owns the full width.
  let panelEntry = null;
  function openBeneficiaryPanel(title) {
    const node = document.getElementById('beneficiaryDetailPanel');
    panelEntry = modal.panel(node, { title: title || 'Beneficiary' });
  }
  function closeBeneficiaryPanel() {
    if (panelEntry) {
      panelEntry.close(true);
      panelEntry = null;
    }
  }

  highlightActiveView();
  wireMenuToggle();

  if (beneficiariesGridBody) {
    beneficiariesGridBody.addEventListener('click', async (event) => {
      const row = event.target.closest('tr[data-beneficiary-id]');
      if (row) {
        await loadBeneficiaryDetail(row.dataset.beneficiaryId);
        openBeneficiaryPanel(`Beneficiary #${row.dataset.beneficiaryId}`);
      }
    });
  }

  if (beneficiaryRefreshButton) {
    beneficiaryRefreshButton.addEventListener('click', () => loadBeneficiaries());
  }

  if (beneficiarySearchInput) {
    beneficiarySearchInput.addEventListener('input', () => {
      if (beneficiariesPager) beneficiariesPager.reset();
      loadBeneficiaries();
    });
  }

  if (beneficiaryMemberInput) {
    beneficiaryMemberInput.addEventListener('input', () => {
      if (beneficiariesPager) beneficiariesPager.reset();
      loadBeneficiaries();
    });
  }

  beneficiariesPager = createPager('beneficiaries-grid-body', () => loadBeneficiaries(), { initialSize: 50 });

  // Click-to-select member pickers instead of typing the member ID.
  wirePicker({ input: beneficiaryFormMemberId, kind: 'member', getId: (r) => r.nmem_id });
  wirePicker({ input: beneficiaryMemberInput, kind: 'member', getId: (r) => r.nmem_id, onSelect: () => loadBeneficiaries() });

  if (beneficiaryAddButton) {
    beneficiaryAddButton.addEventListener('click', () => {
      clearForm();
      openBeneficiaryPanel('Add beneficiary');
    });
  }

  if (beneficiaryUpdateButton) {
    beneficiaryUpdateButton.addEventListener('click', () => {
      if (!selectedBeneficiaryId) {
        modal.alert({ title: 'No beneficiary selected', message: 'Click a beneficiary row first, then Update Selected.' });
        return;
      }
      if (beneficiaryFormId) {
        beneficiaryFormId.value = selectedBeneficiaryId;
      }
      openBeneficiaryPanel(`Update beneficiary #${selectedBeneficiaryId}`);
    });
  }

  if (beneficiaryClearButton) {
    beneficiaryClearButton.addEventListener('click', clearForm);
  }

  if (beneficiaryForm) {
    beneficiaryForm.addEventListener('submit', submitBeneficiary);
  }

  if (printBeneficiariesButton) {
    printBeneficiariesButton.addEventListener('click', () => window.Marmata.openPrintPreview({
      title: 'Beneficiaries Report',
      sourceEl: document.getElementById('beneficiaries-grid-body')?.closest('.table-wrap'),
    }));
  }

  loadBeneficiaries().catch((error) => {
    console.error(error);
    setPanelState('beneficiaries-status', 'error', 'Beneficiaries failed');
  });
})();
