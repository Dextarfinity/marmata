(function () {
  const { fetchJson, formatDate, formatMoney, joinName, rowLink, setPanelState, setSummaryValue, highlightActiveView, wireMenuToggle, renderEmptyRow, chart, getSession } = window.Marmata;

  const isAgent = (() => { const s = getSession(); return s && s.role === 'agent'; })();

  function applyAgentView() {
    if (!isAgent) return;
    // The dashboard numbers are already scoped to the agent server-side; relabel
    // them so it's clear they are personal, and reveal the commission tile.
    const relabel = {
      total_members: 'My Members',
      total_collections: 'My Collections',
      old_members: 'My Old Members',
      new_members: 'My New Members',
    };
    Object.entries(relabel).forEach(([key, label]) => {
      const el = document.querySelector(`[data-summary-value="${key}"]`);
      const span = el && el.parentElement && el.parentElement.querySelector('span');
      if (span) span.textContent = label;
    });
    const growthLabel = document.getElementById('growth-total-label');
    if (growthLabel) growthLabel.textContent = 'My Members';
    const card = document.getElementById('agent-commission-card');
    if (card) card.hidden = false;
    const intro = document.querySelector('.topbar-title p');
    if (intro) intro.textContent = 'Your personal overview — members you recruited and payments you collected.';
  }

  async function renderCharts(claims) {
    const packagesBox = document.getElementById('chart-packages');
    const claimsBox = document.getElementById('chart-claims');

    if (packagesBox) {
      try {
        const rows = await fetchJson('/api/dashboard/top-packages?limit=6');
        packagesBox.innerHTML = chart.bar(rows.map((r) => ({ label: r.label, value: Number(r.value) })));
      } catch (error) {
        console.error(error);
        packagesBox.innerHTML = '<p class="chart-empty">Chart unavailable.</p>';
      }
    }

    if (claimsBox) {
      if (claims) {
        const data = [
          { label: 'Endorsed', value: Number(claims.endorsed_claims || 0) },
          { label: 'Approved', value: Number(claims.approved_claims || 0) },
          { label: 'Denied', value: Number(claims.denied_claims || 0) },
        ];
        claimsBox.innerHTML = chart.donut(data, { caption: 'Claims' });
      } else {
        claimsBox.innerHTML = '<p class="chart-empty">Claims data is not available in this database.</p>';
      }
    }
  }

  async function loadDashboard() {
    highlightActiveView();
    wireMenuToggle();

    setPanelState('dashboard-summary', 'loading', 'Loading summary...');

    const [summaryResult, claimsResult, collectionsResult, membersResult] = await Promise.allSettled([
      fetchJson('/api/dashboard-summary'),
      fetchJson('/api/claims/summary'),
      fetchJson('/api/collections/recent?limit=8'),
      fetchJson('/api/members/recent?limit=8'),
    ]);

    const summary = summaryResult.status === 'fulfilled' ? summaryResult.value : null;
    const claims = claimsResult.status === 'fulfilled' ? claimsResult.value : null;
    const collections = collectionsResult.status === 'fulfilled' ? collectionsResult.value : [];
    const members = membersResult.status === 'fulfilled' ? membersResult.value : [];

    if (summary) {
      setSummaryValue('total_members', summary.total_members ?? 0);
      setSummaryValue('total_members_growth', summary.total_members ?? 0);
      setSummaryValue('new_members_week', summary.new_members_week ?? 0);
      setSummaryValue('new_members_month', summary.new_members_month ?? 0);
      setSummaryValue('new_members_year', summary.new_members_year ?? 0);
      setSummaryValue('total_packages', summary.total_packages ?? 0);
      setSummaryValue('total_collections', summary.total_collections ?? 0);
      setSummaryValue('old_members', summary.old_members ?? 0);
      setSummaryValue('new_members', summary.new_members ?? 0);
      setSummaryValue('received_payments', summary.received_payments ?? 0);
      setSummaryValue('pending_payments', summary.pending_payments ?? 0);
      setSummaryValue('rendered_members', summary.rendered_members ?? 0);
      setSummaryValue('unrendered_members', summary.unrendered_members ?? 0);
      if (isAgent) {
        setSummaryValue('my_commission', `PHP ${formatMoney(summary.my_commission)}`);
      }
      setPanelState('dashboard-summary', 'ready', 'Summary loaded');
    } else {
      setPanelState('dashboard-summary', 'error', 'Summary unavailable');
    }

    applyAgentView();

    if (claims) {
      setSummaryValue('total_claims', claims.total_claims ?? 0);
      setSummaryValue('endorsed_claims', claims.endorsed_claims ?? 0);
      setSummaryValue('approved_claims', claims.approved_claims ?? 0);
      setSummaryValue('denied_claims', claims.denied_claims ?? 0);
    }

    renderCharts(claims);

    const collectionBody = document.getElementById('dashboard-collections-body');
    if (collectionBody) {
      if (!collections.length) {
        collectionBody.innerHTML = renderEmptyRow(6, 'No recent collection records found.');
      } else {
        collectionBody.innerHTML = collections
          .map((row) => `
            <tr>
              <td>${row.row_no ?? ''}</td>
              <td>${row.member_name ?? 'N/A'}</td>
              <td>${row.package_name ?? 'N/A'}</td>
              <td>${formatDate(row.or_date)}</td>
              <td>${row.or_no ?? 'N/A'}</td>
              <td>${formatMoney(row.amount)}</td>
            </tr>
          `)
          .join('');
      }
    }

    const memberRows = document.getElementById('dashboard-members-body');
    if (memberRows) {
      if (!members.length) {
        memberRows.innerHTML = renderEmptyRow(5, 'No recent member records found.');
      } else {
        memberRows.innerHTML = members
          .map((row) => `
            <tr>
              <td>${row.nmem_id ?? ''}</td>
              <td>${row.member_name ?? 'N/A'}</td>
              <td>${row.package_name ?? 'N/A'}</td>
              <td>${formatDate(row.membership_date)}</td>
              <td><a class="table-link" href="members.html?memberId=${encodeURIComponent(row.nmem_id)}">Open</a></td>
            </tr>
          `)
          .join('');
      }
    }
  }

  function openClaimsBucket(mode) {
    window.location.href = `claims.html?mode=${encodeURIComponent(mode)}`;
  }

  document.querySelectorAll('[data-claims-mode]').forEach((card) => {
    card.addEventListener('click', () => openClaimsBucket(card.dataset.claimsMode || 'endorsed'));
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openClaimsBucket(card.dataset.claimsMode || 'endorsed');
      }
    });
  });

  loadDashboard().catch((error) => {
    console.error(error);
    setPanelState('dashboard-summary', 'error', 'Dashboard failed');
  });
})();
