(function () {
  const {
    fetchJson, setSummaryValue, setPanelState, highlightActiveView,
    wireMenuToggle, renderEmptyRow, modal, toast, createPager, wirePicker,
  } = window.Marmata;

  const esc = modal.escapeHtml;
  const gridBody = document.getElementById('assignments-grid-body');
  const form = document.getElementById('assignmentForm');
  const sourceId = document.getElementById('assignSourceId');
  const targetId = document.getElementById('assignTargetId');
  const targetStatus = document.getElementById('assignTargetStatus');
  const statusPreview = document.getElementById('assignStatusPreview');
  const remarks = document.getElementById('assignRemarks');
  const clearButton = document.getElementById('assignClearButton');
  const searchInput = document.getElementById('assignSearch');
  const sourceInfo = document.getElementById('assignSourceInfo');

  async function showSourcePlan() {
    if (!sourceInfo) return;
    const id = Number(sourceId.value || 0);
    if (!id) { sourceInfo.style.display = 'none'; return; }
    try {
      const ctx = await fetchJson(`/api/collections/member-context/${id}`);
      const money = (v) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2 });
      sourceInfo.innerHTML = ctx.package_name
        ? `Source plan: <strong>${modal.escapeHtml(ctx.package_name)}</strong> · paid PHP ${money(ctx.total_paid)} of ${money(ctx.package_price)} — this plan and its payments will move to the target.`
        : 'This member has no plan to transfer.';
      sourceInfo.style.display = '';
    } catch (error) {
      sourceInfo.style.display = 'none';
    }
  }

  let pager = null;

  function resultingStatus() {
    return targetStatus.value === 'deceased' ? 'assigned' : 'transferrable';
  }

  function refreshStatusPreview() {
    const status = resultingStatus();
    statusPreview.textContent = status;
    statusPreview.className = `assign-status-tag assign-status-${status}`;
  }

  async function loadSummary() {
    try {
      const s = await fetchJson('/api/plan-assignments/summary');
      setSummaryValue('total', s.total ?? 0);
      setSummaryValue('assigned', s.assigned ?? 0);
      setSummaryValue('transferrable', s.transferrable ?? 0);
    } catch (error) {
      console.error(error);
    }
  }

  function renderRows(rows) {
    if (!rows.length) {
      gridBody.innerHTML = renderEmptyRow(7, 'No plan transfers recorded yet.');
      return;
    }
    gridBody.innerHTML = rows.map((r) => `
      <tr>
        <td>${r.nassign_id}</td>
        <td>${esc(r.source_name || 'N/A')} <small>#${r.source_member_id}</small></td>
        <td>${esc(r.source_package || 'N/A')}</td>
        <td>${esc(r.target_name || 'N/A')} <small>#${r.target_member_id}</small></td>
        <td><span class="assign-status-tag assign-status-${r.status}">${esc(r.status)}</span></td>
        <td>${r.moved_payments ?? 0}</td>
        <td>${esc(r.created_at || '')}</td>
      </tr>`).join('');
  }

  async function loadList() {
    setPanelState('assignments', 'loading', 'Loading transfers...');
    try {
      const q = searchInput?.value.trim() || '';
      const pageParams = pager ? pager.params() : 'limit=50&offset=0';
      const rows = await fetchJson(`/api/plan-assignments?${pageParams}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
      renderRows(rows);
      if (pager) pager.setCount(rows.length);
      setPanelState('assignments', 'ready', `${rows.length} transfers`);
    } catch (error) {
      console.error(error);
      setPanelState('assignments', 'error', 'Failed to load transfers');
      gridBody.innerHTML = renderEmptyRow(7, 'Unable to load transfers.');
    }
  }

  async function submitAssignment(event) {
    event.preventDefault();
    const source = Number(sourceId.value || 0);
    const target = Number(targetId.value || 0);
    if (!source || !target) {
      await modal.alert({ title: 'Missing members', message: 'Pick both the source and target members.' });
      return;
    }
    if (source === target) {
      await modal.alert({ title: 'Same member', message: 'The source and target members must be different.' });
      return;
    }
    const deceased = targetStatus.value === 'deceased';
    const status = resultingStatus();
    const confirmed = await modal.confirm({
      title: 'Transfer this plan?',
      message: `This MOVES member #${source}'s plan and its payment history to member #${target} (status: "${status}"), and marks #${source} as Transferred. Continue?`,
      confirmText: 'Transfer plan',
      danger: true,
    });
    if (!confirmed) return;

    try {
      const result = await fetchJson('/api/plan-assignments', {
        method: 'POST',
        body: JSON.stringify({
          source_member_id: source,
          target_member_id: target,
          target_deceased: deceased,
          remarks: remarks.value.trim() || null,
        }),
      });
      const moved = result.moved_payments ?? 0;
      toast(`Plan transferred (${status}) — ${moved} payment${moved === 1 ? '' : 's'} moved to member #${target}.`, { type: 'success' });
      clearForm();
      await Promise.all([loadSummary(), loadList()]);
    } catch (error) {
      console.error(error);
      const msg = String(error && error.message);
      let text = 'Could not complete the transfer.';
      if (msg.includes('403')) text = 'Not permitted to transfer plans.';
      else if (msg.includes('400')) text = 'The source member has no plan to transfer (or source = target).';
      else if (msg.includes('404')) text = 'Check the member IDs and try again.';
      toast(text, { type: 'error' });
    }
  }

  function clearForm() {
    form.reset();
    refreshStatusPreview();
    if (sourceInfo) sourceInfo.style.display = 'none';
  }

  highlightActiveView();
  wireMenuToggle();

  wirePicker({ input: sourceId, kind: 'member', getId: (r) => r.nmem_id, onSelect: showSourcePlan });
  wirePicker({ input: targetId, kind: 'member', getId: (r) => r.nmem_id });
  sourceId.addEventListener('change', showSourcePlan);

  targetStatus.addEventListener('change', refreshStatusPreview);
  form.addEventListener('submit', submitAssignment);
  clearButton.addEventListener('click', clearForm);
  searchInput?.addEventListener('input', () => {
    if (pager) pager.reset();
    loadList();
  });

  pager = createPager('assignments-grid-body', () => loadList(), { initialSize: 50 });
  refreshStatusPreview();
  Promise.all([loadSummary(), loadList()]);
})();
