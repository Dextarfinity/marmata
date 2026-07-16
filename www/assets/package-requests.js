(function () {
  const {
    fetchJson, formatDate, formatMoney, setPanelState, setSummaryValue,
    highlightActiveView, wireMenuToggle, renderEmptyRow, modal, toast,
  } = window.Marmata;

  highlightActiveView();
  wireMenuToggle();

  const bodyEl = document.getElementById('package-requests-body');
  const statusFilter = document.getElementById('requestStatusFilter');
  const searchInput = document.getElementById('requestSearchInput');

  function statusStyle(status) {
    const s = String(status || '').trim().toLowerCase();
    if (s === 'approved') return 'background:#dcfce7;color:#166534;';
    if (s === 'declined') return 'background:#fee2e2;color:#991b1b;';
    if (s === 'contacted') return 'background:#dbeafe;color:#1e40af;';
    return 'background:#fef9c3;color:#854d0e;'; // Pending
  }

  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Which actions a request offers depends on where it is in the flow.
  function actionsFor(row) {
    const status = String(row.cstatus || 'Pending').trim().toLowerCase();
    const id = row.nreq_id;
    const btn = (action, label, cls) => `<button class="${cls}" type="button" data-req-action="${action}" data-req-id="${id}">${label}</button>`;
    if (status === 'pending') {
      return btn('Contacted', 'Mark Contacted', 'ghost-btn') + btn('Approved', 'Approve', 'primary-btn') + btn('Declined', 'Decline', 'ghost-btn');
    }
    if (status === 'contacted') {
      return btn('Approved', 'Approve', 'primary-btn') + btn('Declined', 'Decline', 'ghost-btn');
    }
    if (status === 'declined') {
      return btn('Pending', 'Re-open', 'ghost-btn');
    }
    return '<span class="auth-help">Linked ✓</span>'; // approved
  }

  async function loadSummary() {
    try {
      const s = await fetchJson('/api/package-requests/summary');
      setSummaryValue('pr_pending', s.pending ?? 0);
      setSummaryValue('pr_contacted', s.contacted ?? 0);
      setSummaryValue('pr_approved', s.approved ?? 0);
      setSummaryValue('pr_declined', s.declined ?? 0);
    } catch (error) {
      console.error(error);
    }
  }

  async function loadRequests() {
    setPanelState('package-requests', 'loading', 'Loading requests...');
    const params = new URLSearchParams();
    if (statusFilter && statusFilter.value) params.set('status', statusFilter.value);
    if (searchInput && searchInput.value.trim()) params.set('q', searchInput.value.trim());
    try {
      const rows = await fetchJson(`/api/package-requests${params.toString() ? `?${params}` : ''}`);
      window.__packageRequests = rows;
      if (!rows.length) {
        bodyEl.innerHTML = renderEmptyRow(10, 'No requests match this view.');
      } else {
        bodyEl.innerHTML = rows.map((r, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${esc(r.member_name || 'N/A')}<br /><span class="auth-help">Member #${esc(r.nmem_id)}</span></td>
            <td>${esc(r.member_contact || 'N/A')}</td>
            <td>${esc(r.package_name || 'N/A')}<br /><span class="auth-help">${formatMoney(r.package_price)}</span></td>
            <td>${esc(r.cmode_payment || 'Any')}</td>
            <td>${esc(r.cmessage || '—')}</td>
            <td>${formatDate(r.dcreated)}</td>
            <td><span class="assign-status-tag" style="${statusStyle(r.cstatus)}">${esc(r.cstatus || 'Pending')}</span></td>
            <td>${esc(r.reviewed_by_name || '—')}</td>
            <td><div class="member-row-actions">${actionsFor(r)}</div></td>
          </tr>`).join('');
      }
      setPanelState('package-requests', 'ready', `${rows.length} request${rows.length === 1 ? '' : 's'}`);
    } catch (error) {
      console.error(error);
      bodyEl.innerHTML = renderEmptyRow(10, 'Unable to load requests.');
      setPanelState('package-requests', 'error', 'Requests unavailable');
    }
  }

  // The actual PUT + refresh, shared by every status transition.
  async function doStatusUpdate(row, nextStatus, extra) {
    try {
      const res = await fetchJson(`/api/package-requests/${encodeURIComponent(row.nreq_id)}/status`, {
        method: 'PUT',
        body: JSON.stringify(Object.assign({ cstatus: nextStatus }, extra || {})),
      });
      if (toast) {
        let note = '';
        if (res.nmp_id) note += ' Package linked to the member.';
        if (res.down_payment_or) note += ` Down payment recorded (OR ${res.down_payment_or}).`;
        toast(`Request set to ${nextStatus}.${note}`, { type: 'success' });
      }
      await Promise.all([loadRequests(), loadSummary()]);
    } catch (error) {
      console.error(error);
      const msg = String(error && error.message);
      if (toast) toast(msg.includes('401') || msg.includes('403') ? 'You are not permitted to process requests.' : 'Could not update the request.', { type: 'error' });
    }
  }

  // Approving links the package AND lets the office record an optional down payment
  // the member paid on the spot — it flows straight into Collections/SOA.
  function openApproveModal(row) {
    const esc = modal.escapeHtml;
    const entry = modal.open({
      title: 'Approve request',
      bodyHTML: `
        <p class="modal-message">Approve the <strong>${esc(row.package_name || 'package')}</strong> inquiry for <strong>${esc(row.member_name || 'this member')}</strong>? This links the package to their account.</p>
        <div class="auth-field">
          <label for="approveDownPayment">Initial down payment (optional)</label>
          <input class="auth-input" id="approveDownPayment" type="number" min="0" step="0.01" placeholder="Leave blank if none paid yet" />
        </div>
        <p class="auth-help">If the member paid a down payment now, enter it — it will be recorded against the new package in Collections and appear on their Statement of Account.</p>`,
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        {
          label: 'Approve & link', variant: 'primary', closeOnClick: false,
          onClick: () => {
            const raw = document.getElementById('approveDownPayment')?.value;
            const amount = raw != null && String(raw).trim() !== '' ? Number(raw) : null;
            if (amount != null && (!Number.isFinite(amount) || amount < 0)) {
              if (toast) toast('Enter a valid down payment amount.', { type: 'error' });
              return;
            }
            entry.close(true);
            doStatusUpdate(row, 'Approved', amount ? { down_payment: amount } : {});
          },
        },
      ],
    });
  }

  async function updateStatus(row, nextStatus) {
    if (nextStatus === 'Approved') {
      openApproveModal(row);
      return;
    }
    if (nextStatus === 'Contacted') {
      const ok = await modal.confirm({
        title: 'Mark as Contacted',
        message: `Call ${row.member_name || 'the member'} at ${row.member_contact || 'their number'} to confirm this inquiry, then mark it Contacted?`,
        confirmText: 'Mark Contacted',
      });
      if (!ok) return;
    } else if (nextStatus === 'Declined') {
      const ok = await modal.confirm({
        title: 'Decline request',
        message: `Decline the ${row.package_name || 'package'} inquiry for ${row.member_name || 'this member'}?`,
        confirmText: 'Decline', danger: true,
      });
      if (!ok) return;
    }
    await doStatusUpdate(row, nextStatus);
  }

  bodyEl?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-req-action]');
    if (!btn) return;
    const rows = window.__packageRequests || [];
    const row = rows.find((r) => String(r.nreq_id) === btn.dataset.reqId);
    if (row) updateStatus(row, btn.dataset.reqAction);
  });

  statusFilter?.addEventListener('change', loadRequests);
  document.getElementById('requestRefreshButton')?.addEventListener('click', () => { loadRequests(); loadSummary(); });
  let searchTimer = null;
  searchInput?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadRequests, 300);
  });

  loadSummary();
  loadRequests();
})();
