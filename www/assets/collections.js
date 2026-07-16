(function () {
  const {
    fetchJson,
    formatDate,
    formatMoney,
    joinName,
    setPanelState,
    setSummaryValue,
    highlightActiveView,
    wireMenuToggle,
    renderEmptyRow,
    modal,
    exportCsv,
    tableToRows,
    wirePicker,
    createPager,
    toast,
    getSession,
  } = window.Marmata;

  let collectionsPager = null;
  // Only regular employees / admin may confirm a Pending payment as Received.
  const sessionRole = (getSession() || {}).role;
  const canReceive = sessionRole === 'employee' || sessionRole === 'admin';

  const collectionForm = document.getElementById('collectionForm');
  const collectionOrNumber = document.getElementById('collectionOrNumber');
  const collectionMemberId = document.getElementById('collectionMemberId');
  const collectionAmount = document.getElementById('collectionAmount');
  const collectionDate = document.getElementById('collectionDate');
  const collectionPaymentType = document.getElementById('collectionPaymentType');
  const collectionPackage = document.getElementById('collectionPackage');

  // Load the member's packages into the package dropdown so a payment is recorded
  // against a specific package (members can own several).
  async function populatePackages(memberId, selectedNmp) {
    if (!collectionPackage) return;
    if (!memberId) { collectionPackage.innerHTML = ''; return; }
    try {
      const packages = await fetchJson(`/api/member-packages/${encodeURIComponent(memberId)}`);
      collectionPackage.innerHTML = (packages || [])
        .map((p) => `<option value="${p.nmp_id}">${p.package_name} — ${p.cmem_status} (bal ${formatMoney(p.balance)})</option>`)
        .join('') || '<option value="">No packages</option>';
      if (selectedNmp != null) collectionPackage.value = String(selectedNmp);
    } catch (error) {
      collectionPackage.innerHTML = '<option value="">No packages</option>';
    }
  }
  const collectionCollectorId = document.getElementById('collectionCollectorId');
  const collectionAgentCommission = document.getElementById('collectionAgentCommission');
  const markReceivedButton = document.getElementById('markReceivedButton');
  const collectionCommission = document.getElementById('collectionCommission');
  const collectionStatus = document.getElementById('collectionStatus');
  const collectionSearch = document.getElementById('collectionSearch');
  const collectionFilterMemberId = document.getElementById('collectionFilterMemberId');
  const collectionFilterStatus = document.getElementById('collectionFilterStatus');
  const collectionFilterCommission = document.getElementById('collectionFilterCommission');
  const collectionDateFrom = document.getElementById('collectionDateFrom');
  const collectionDateTo = document.getElementById('collectionDateTo');
  const collectionsGridBody = document.getElementById('collections-grid-body');
  const reloadCollectionsButton = document.getElementById('reloadCollectionsButton');
  const resetCollectionsButton = document.getElementById('resetCollectionsButton');
  const saveCollectionButton = document.getElementById('saveCollectionButton');
  const updateCollectionButton = document.getElementById('updateCollectionButton');
  const clearCollectionButton = document.getElementById('clearCollectionButton');
  const printCollectionsButton = document.getElementById('printCollectionsButton');

  const collectionMemberInfo = document.getElementById('collectionMemberInfo');
  let selectedOrNumber = null;

  // #3/#4: on entering a Member ID, show the member/package context and suggest
  // the next payment amount from the package rate.
  async function loadMemberContext() {
    const id = collectionMemberId?.value.trim();
    if (!id) {
      if (collectionMemberInfo) collectionMemberInfo.style.display = 'none';
      if (collectionPackage) collectionPackage.innerHTML = '';
      return;
    }
    populatePackages(id);
    try {
      const ctx = await fetchJson(`/api/collections/member-context/${encodeURIComponent(id)}`);
      if (collectionMemberInfo) {
        collectionMemberInfo.style.display = 'block';
        collectionMemberInfo.innerHTML =
          `<strong>${ctx.member_name || 'Member'}</strong> — ${ctx.package_name || 'No package'}<br>` +
          `Balance: PHP ${formatMoney(ctx.balance)} · Suggested (${(ctx.mode_payment || 'monthly').trim()}): PHP ${formatMoney(ctx.suggested_amount)}`;
      }
      if (collectionAmount && !collectionAmount.value.trim() && Number(ctx.suggested_amount) > 0) {
        collectionAmount.value = ctx.suggested_amount;
      }
    } catch (error) {
      if (collectionMemberInfo) {
        collectionMemberInfo.style.display = 'block';
        collectionMemberInfo.innerHTML = '<span style="color:var(--shell-danger)">Member not found.</span>';
      }
    }
  }

  function getFilters() {
    return {
      q: collectionSearch?.value.trim() || '',
      member_id: collectionFilterMemberId?.value.trim() || '',
      c_comstatus: collectionFilterCommission?.value.trim() || '',
      isrecieved: collectionFilterStatus?.value.trim() || '',
      date_from: collectionDateFrom?.value || '',
      date_to: collectionDateTo?.value || '',
    };
  }

  function buildReportUrl() {
    const filters = getFilters();
    const params = new URLSearchParams();

    Object.entries(filters).forEach(([key, value]) => {
      if (value) {
        params.set(key, value);
      }
    });

    const pageParams = collectionsPager ? collectionsPager.params() : 'limit=50&offset=0';
    return `/api/collections/report?${params.toString()}&${pageParams}`;
  }

  function populateForm(row) {
    if (!row) {
      return;
    }

    // Rows come from two shapes: the report grid (amount/or_date/status) and the
    // collection detail endpoint (ncol_amount/dcol_or_date/isrecieved). Accept both.
    const orNo = row.or_no || row.ccol_or_number || '';
    const amount = row.amount ?? row.ncol_amount ?? '';
    const orDate = row.or_date || row.dcol_or_date || '';
    const commissionStatus = row.commission_status || row.c_comstatus || '';
    const receiptStatus = row.status || row.isrecieved || '';
    const agentComm = row.agent_commission ?? row.agent_commission_rate;
    const paymentType = row.payment_type || 'Contribution';

    selectedOrNumber = orNo || null;

    if (collectionOrNumber) {
      collectionOrNumber.value = orNo;
    }
    if (collectionMemberId) {
      collectionMemberId.value = row.nmem_id ?? '';
    }
    // Load this member's packages and preselect the one this payment is for.
    if (row.nmem_id) {
      populatePackages(row.nmem_id, row.nmp_id);
    }
    if (collectionAmount) {
      collectionAmount.value = amount === '' || amount == null ? '' : amount;
    }
    if (collectionDate) {
      collectionDate.value = String(orDate).replaceAll('/', '-');
    }
    if (collectionCollectorId && row.collector_id) {
      collectionCollectorId.value = row.collector_id;
    }
    if (collectionAgentCommission) {
      // Stored as a fraction (0.10) -> show as a percentage (10).
      collectionAgentCommission.value = agentComm != null
        ? Number((Number(agentComm) * 100).toFixed(4))
        : '';
    }
    if (collectionPaymentType) {
      collectionPaymentType.value = paymentType;
    }
    if (collectionCommission) {
      collectionCommission.value = commissionStatus;
    }
    if (collectionStatus) {
      collectionStatus.value = receiptStatus;
    }

    updateReceiveButton(receiptStatus);

    setPanelState('collections-report', 'ready', `Selected OR ${selectedOrNumber}`);
  }

  // Show "Mark as Received" only for a Pending payment, and only to staff who
  // are allowed to confirm it (regular employee / admin).
  function updateReceiveButton(status) {
    if (!markReceivedButton) {
      return;
    }
    const isPending = String(status).trim().toLowerCase() === 'pending';
    markReceivedButton.hidden = !(isPending && canReceive && selectedOrNumber);
  }

  async function markSelectedReceived() {
    if (!selectedOrNumber) {
      return;
    }
    const confirmed = await modal.confirm({
      title: `Confirm payment OR ${selectedOrNumber}`,
      message: 'Mark this pending payment as Received?',
      confirmText: 'Mark Received',
    });
    if (!confirmed) {
      return;
    }
    try {
      await fetchJson(`/api/collections/${encodeURIComponent(selectedOrNumber)}/receive`, { method: 'POST' });
      toast(`Payment OR ${selectedOrNumber} marked as Received.`, { type: 'success' });
      if (collectionStatus) collectionStatus.value = 'Received';
      markReceivedButton.hidden = true;
      await loadCollections();
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      toast(denied ? 'Only a regular employee or admin can confirm payments.' : 'Could not mark as received.', { type: 'error' });
    }
  }

  function clearForm() {
    selectedOrNumber = null;
    collectionForm?.reset();
    if (collectionAgentCommission) {
      collectionAgentCommission.value = '';
    }
    if (collectionCommission) {
      collectionCommission.value = '';
    }
    if (collectionStatus) {
      collectionStatus.value = '';
    }
    if (markReceivedButton) {
      markReceivedButton.hidden = true;
    }
    if (collectionDate) {
      collectionDate.valueAsDate = new Date();
    }
  }

  function renderReport(rows) {
    if (!collectionsGridBody) {
      return;
    }

    if (!rows.length) {
      collectionsGridBody.innerHTML = renderEmptyRow(9, 'No collection records found.');
      return;
    }

    collectionsGridBody.innerHTML = rows
      .map((row) => `
        <tr data-collection-or-number="${row.or_no}">
          <td>${row.row_no ?? ''}</td>
          <td>${row.member_name ?? 'N/A'}</td>
          <td>${row.package_name ?? 'N/A'}</td>
          <td>${formatDate(row.or_date)}</td>
          <td>${row.or_no ?? 'N/A'}</td>
          <td>${formatMoney(row.amount)}</td>
          <td>${row.commission_status ?? 'N/A'}</td>
          <td>${row.status ?? 'N/A'}</td>
          <td>${row.collector_name || 'N/A'}</td>
        </tr>
      `)
      .join('');
  }

  async function loadCollections() {
    highlightActiveView();
    wireMenuToggle();

    setPanelState('collections-report', 'loading', 'Loading collections...');

    const [summaryResult, reportResult] = await Promise.allSettled([
      fetchJson('/api/dashboard-summary'),
      fetchJson(buildReportUrl()),
    ]);

    const summary = summaryResult.status === 'fulfilled' ? summaryResult.value : null;
    const report = reportResult.status === 'fulfilled' ? reportResult.value : null;

    if (summary) {
      setSummaryValue('total_collections', summary.total_collections ?? 0);
      setSummaryValue('total_collection_amount', formatMoney(summary.total_collection_amount));
      setSummaryValue('received_payments', summary.received_payments ?? 0);
      setSummaryValue('pending_payments', summary.pending_payments ?? 0);
    }

    if (report) {
      renderReport(report.rows || []);
      if (collectionsPager) collectionsPager.setCount((report.rows || []).length);
      setSummaryValue('report_total_amount', formatMoney(report.summary?.total_amount ?? 0));
      setSummaryValue('report_total_commission', formatMoney(report.summary?.total_commission ?? 0));
      setSummaryValue('report_total_agent_commission', formatMoney(report.summary?.total_agent_commission ?? 0));
      setSummaryValue('report_total_rows', report.summary?.total_rows ?? 0);
      setPanelState('collections-report', 'ready', 'Collections loaded');
    } else {
      setPanelState('collections-report', 'error', 'Report unavailable');
      renderReport([]);
    }
  }

  async function loadCollectionDetail(orNumber) {
    try {
      const detail = await fetchJson(`/api/collections/${encodeURIComponent(orNumber)}`);
      populateForm(detail);
    } catch (error) {
      console.error(error);
      setPanelState('collections-report', 'error', 'Collection detail unavailable');
    }
  }

  async function submitCollection(event) {
    event.preventDefault();

    const orInput = collectionOrNumber?.value.trim() || '';
    const payload = {
      nmem_id: Number(collectionMemberId?.value || 0),
      nmp_id: collectionPackage?.value ? Number(collectionPackage.value) : undefined,
      ncol_amount: Number(collectionAmount?.value || 0),
      ccol_or_number: orInput || null,
      dcol_or_date: collectionDate?.value || undefined,
      collector_id: collectionCollectorId?.value ? Number(collectionCollectorId.value) : undefined,
      // Entered as a percentage (10), stored as a fraction (0.10).
      agent_commission: collectionAgentCommission?.value.trim() ? Number(collectionAgentCommission.value) / 100 : null,
      payment_type: collectionPaymentType?.value || 'Contribution',
    };

    if (!payload.nmem_id || !payload.ncol_amount) {
      setPanelState('collections-report', 'error', 'Member and amount are required');
      await modal.alert({ title: 'Missing details', message: 'Member ID and amount are required. The OR number can be left blank to auto-generate.' });
      return;
    }

    const isUpdate = Boolean(selectedOrNumber);

    const confirmed = await modal.confirm({
      title: isUpdate ? `Update payment OR ${selectedOrNumber}` : 'Record new payment',
      message: `${isUpdate ? 'Update' : 'Record'} a payment of PHP ${formatMoney(payload.ncol_amount)} for member #${payload.nmem_id} (OR ${payload.ccol_or_number || 'auto-generated'})?`,
      confirmText: isUpdate ? 'Update payment' : 'Record payment',
    });
    if (!confirmed) {
      return;
    }

    try {
      const result = await fetchJson(
        isUpdate
          ? `/api/collections/${encodeURIComponent(selectedOrNumber)}`
          : '/api/collections',
        {
          method: isUpdate ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
        }
      );

      selectedOrNumber = result.ccol_or_number || payload.ccol_or_number;
      closeCollectionForm();
      await loadCollections();
      setPanelState('collections-report', 'ready', isUpdate ? `Updated OR ${selectedOrNumber}` : `Added OR ${selectedOrNumber}`);
      toast(`Payment ${isUpdate ? 'updated' : 'recorded'} — OR ${selectedOrNumber}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      setPanelState('collections-report', 'error', denied ? 'Not permitted' : (error.message || 'Save failed'));
      toast(denied ? 'Not permitted to save payments.' : 'The payment could not be saved.', { type: 'error' });
      await modal.alert({
        title: denied ? 'Not permitted' : 'Save failed',
        message: denied ? 'Your account lacks the payment permission.' : 'The payment could not be saved.',
      });
    }
  }

  function resetFilters() {
    collectionSearch.value = '';
    collectionFilterMemberId.value = '';
    collectionFilterStatus.value = '';
    collectionFilterCommission.value = '';
    collectionDateFrom.value = '';
    collectionDateTo.value = '';
    loadCollections();
  }

  // The Add/Update Payment form is shown as a modal so the report owns the full width.
  let collectionFormEntry = null;
  function openCollectionForm(title) {
    if (collectionFormEntry) { return; }
    collectionFormEntry = modal.panel(document.getElementById('collectionFormPanel'), {
      title: title || 'Payment', size: 'lg', onClose: () => { collectionFormEntry = null; },
    });
  }
  function closeCollectionForm() {
    if (collectionFormEntry) { collectionFormEntry.close(true); collectionFormEntry = null; }
  }

  if (collectionsGridBody) {
    collectionsGridBody.addEventListener('click', async (event) => {
      const row = event.target.closest('tr[data-collection-or-number]');
      if (row) {
        await loadCollectionDetail(row.dataset.collectionOrNumber);
        openCollectionForm(`Update OR ${row.dataset.collectionOrNumber}`);
      }
    });
  }

  // Agents don't set their own commission percentage — the regular employee/office
  // does. Their payments are auto-flagged as a commission (Yes); the field stays
  // visible but disabled with a note so the agent knows it's filled in later.
  if (sessionRole === 'agent' && collectionAgentCommission) {
    collectionAgentCommission.disabled = true;
    collectionAgentCommission.value = '';
    collectionAgentCommission.placeholder = 'To be set by admin / office';
    const label = collectionAgentCommission.closest('.auth-field')?.querySelector('label');
    if (label && !label.dataset.noted) {
      label.textContent = 'Agent Commission (%) — set by admin/office';
      label.dataset.noted = '1';
    }
  }

  document.getElementById('addCollectionButton')?.addEventListener('click', () => {
    clearForm();
    openCollectionForm('Add payment');
  });

  if (collectionForm) {
    collectionForm.addEventListener('submit', submitCollection);
  }

  if (collectionMemberId) {
    collectionMemberId.addEventListener('change', loadMemberContext);
  }

  // Click-to-select pickers instead of typing IDs.
  wirePicker({ input: collectionMemberId, kind: 'member', getId: (r) => r.nmem_id });
  // Collector field lists ALL employees; the modal shows up to 10 at a time
  // (search to narrow down further).
  wirePicker({
    input: collectionCollectorId,
    pick: () => window.Marmata.pickEmployee({ title: 'Select Collector', limit: 10 }),
    getId: (r) => r.id,
    getLabel: (r) => r.full_name,
  });
  wirePicker({ input: collectionFilterMemberId, kind: 'member', getId: (r) => r.nmem_id });

  if (reloadCollectionsButton) {
    reloadCollectionsButton.addEventListener('click', loadCollections);
  }

  if (resetCollectionsButton) {
    resetCollectionsButton.addEventListener('click', resetFilters);
  }

  if (clearCollectionButton) {
    clearCollectionButton.addEventListener('click', clearForm);
  }

  if (markReceivedButton) {
    markReceivedButton.addEventListener('click', markSelectedReceived);
  }

  if (printCollectionsButton) {
    printCollectionsButton.addEventListener('click', () => window.Marmata.openPrintPreview({
      title: 'Collections Report',
      sourceEl: document.getElementById('collectionsReportPrintable'),
    }));
  }

  const exportCollectionsButton = document.getElementById('exportCollectionsButton');
  if (exportCollectionsButton) {
    exportCollectionsButton.addEventListener('click', () => {
      const table = document.getElementById('collections-grid-body')?.closest('table');
      exportCsv('collections-report', tableToRows(table));
    });
  }

  if (updateCollectionButton) {
    updateCollectionButton.addEventListener('click', () => {
      if (collectionOrNumber?.value.trim()) {
        selectedOrNumber = collectionOrNumber.value.trim();
        setPanelState('collections-report', 'ready', `Ready to update OR ${selectedOrNumber}`);
      }
    });
  }

  [collectionSearch, collectionFilterMemberId, collectionFilterStatus, collectionFilterCommission, collectionDateFrom, collectionDateTo]
    .filter(Boolean)
    .forEach((input) => {
      input.addEventListener('change', () => {
        if (collectionsPager) collectionsPager.reset();
        loadCollections();
      });
    });

  collectionsPager = createPager('collections-grid-body', () => loadCollections(), { initialSize: 50 });

  loadCollections().catch((error) => {
    console.error(error);
    setPanelState('collections-report', 'error', 'Collections failed');
  });
})();
