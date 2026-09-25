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
    toast,
    createPager,
  } = window.Marmata;

  let packagesPager = null;

  const packagesGridBody = document.getElementById('packages-grid-body');
  const packageInclusionsGridBody = document.getElementById('package-inclusions-grid-body');
  const packageSearchInput = document.getElementById('packageSearchInput');
  const packageRefreshButton = document.getElementById('packageRefreshButton');
  const packageAddButton = document.getElementById('packageAddButton');
  const packageSaveButton = document.getElementById('packageSaveButton');
  const packagePrintButton = document.getElementById('packagePrintButton');
  const packageForm = document.getElementById('packageForm');
  const inclusionForm = document.getElementById('inclusionForm');
  const inclusionClearButton = document.getElementById('inclusionClearButton');
  const packageFormId = document.getElementById('packageFormId');
  const packageFormName = document.getElementById('packageFormName');
  const packageFormPrice = document.getElementById('packageFormPrice');
  const packageFormMonthly = document.getElementById('packageFormMonthly');
  const packageFormQuarterly = document.getElementById('packageFormQuarterly');
  const packageFormAnnual = document.getElementById('packageFormAnnual');
  const packageFormPic = document.getElementById('packageFormPic');
  const packageFormFree = document.getElementById('packageFormFree');
  const packageFormDescription = document.getElementById('packageFormDescription');
  const packageFormInclusions = document.getElementById('packageFormInclusions');
  const inclusionFormId = document.getElementById('inclusionFormId');
  const inclusionFormCategory = document.getElementById('inclusionFormCategory');
  const inclusionFormBenefits = document.getElementById('inclusionFormBenefits');
  const packageDetailName = document.getElementById('package-detail-name');
  const packageDetailMeta = document.getElementById('package-detail-meta');
  const packageDetailAvatar = document.getElementById('package-detail-avatar');
  const packageSelectedNote = document.getElementById('package-selected-note');
  const inclusionSelectedNote = document.getElementById('inclusion-selected-note');

  let activePackageId = null;
  let selectedInclusionId = null;
  // The top 3 best-selling packages (by member count), used to rank cards from
  // real sales data rather than a proxy.
  let topRanked = [];    // [{ name, value, rank }] for ranks 1..3
  let topRankRows = [];  // their full records, cached for pinning (rank order)

  function normalizePackage(row) {
    return {
      npackage_id: row.npackage_id,
      cpackage_name: row.cpackage_name,
      npackage_price: row.npackage_price,
      cpackage_monthly_amount: row.cpackage_monthly_amount,
      cpackage_quarterly_amount: row.cpackage_quarterly_amount,
      cpackage_annual_amount: row.cpackage_annual_amount,
      cpackage_other_description: row.cpackage_other_description || '',
      cpackage_inclusions: row.cpackage_inclusions || '',
      cpackage_pic: row.cpackage_pic || '',
      cpackage_free: row.cpackage_free || '',
      inclusion_count: row.inclusion_count || 0,
      categories: row.categories || '',
    };
  }

  function normalizeInclusion(row) {
    return {
      ninclusion_id: row.ninclusion_id,
      npackage_id: row.npackage_id,
      cinclusion_category: row.cinclusion_category,
      cinclusion_benefits: row.cinclusion_benefits,
    };
  }

  const escHtml = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // "18,500.00" -> "₱18,500" (drop the trailing .00 for whole-peso prices).
  function pesos(value) {
    return `₱${String(formatMoney(value)).replace(/\.00$/, '')}`;
  }

  // Turn the free-text inclusions/description into a short checklist for the card.
  function deriveFeatures(pkg) {
    const raw = (pkg.cpackage_inclusions || pkg.cpackage_other_description || '').trim();
    let items = raw
      ? raw.split(/\r?\n|;|,|·|•|\|/).map((s) => s.trim()).filter(Boolean)
      : [];
    if (!items.length && pkg.cpackage_free) {
      items = String(pkg.cpackage_free).split(/\r?\n|;|,/).map((s) => s.trim()).filter(Boolean);
    }
    return items.slice(0, 5);
  }

  const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

  function renderPackages(rows) {
    if (!packagesGridBody) {
      return;
    }

    if (!rows.length) {
      packagesGridBody.innerHTML = '<div class="pkg-empty">No packages found.</div>';
      return;
    }

    // Ranks are reserved for the genuinely most-enrolled packages (by member
    // count). They're pinned to the front of page one, so the placards are always
    // accurate and never claimed by a stand-in card.
    const rankByName = new Map(topRanked.map((t) => [t.name, t]));
    const RIBBON = { 1: 'Most Popular', 2: '#2 Best Seller', 3: '#3 Best Seller' };
    const EYEBROW = { 1: 'Featured Package', 2: 'Top Seller', 3: 'Top Seller' };

    packagesGridBody.innerHTML = rows.map((row) => {
      const rankInfo = rankByName.get(String(row.cpackage_name || '').trim());
      const rank = rankInfo ? rankInfo.rank : 0;
      const name = escHtml(row.cpackage_name || 'N/A');
      const desc = String(row.cpackage_other_description || '').trim();
      // Prefer real inclusion/description text; when the record has none, fall
      // back to the concrete data we do have — the payment-plan options and the
      // inclusion count — so every card still has a meaningful checklist.
      let features = deriveFeatures(row);
      if (!features.length) {
        const terms = [];
        const m = Number(row.cpackage_monthly_amount || 0);
        const q = Number(row.cpackage_quarterly_amount || 0);
        const a = Number(row.cpackage_annual_amount || 0);
        if (m > 0) terms.push(`Monthly plan — ${pesos(m)}`);
        if (q > 0) terms.push(`Quarterly plan — ${pesos(q)}`);
        if (a > 0) terms.push(`Annual plan — ${pesos(a)}`);
        const inc = Number(row.inclusion_count || 0);
        terms.push(`${inc} inclusion${inc === 1 ? '' : 's'} included`);
        features = terms;
      }
      const featureItems = features
        .map((f) => `<li><span class="pkg-check">${CHECK_SVG}</span><span>${escHtml(f)}</span></li>`)
        .join('');
      const rankClass = rank === 1 ? ' is-featured' : (rank >= 2 ? ` is-ranked rank-${rank}` : '');
      const ribbon = rank >= 1 && rank <= 3 ? `<div class="pkg-ribbon rank-${rank}">${RIBBON[rank]}</div>` : '';
      const eyebrow = EYEBROW[rank] || 'Package';
      const badge = (rank >= 1 && rank <= 3 && rankInfo.value > 0)
        ? `<div class="pkg-popular-note rank-${rank}">★ ${Number(rankInfo.value).toLocaleString('en-US')} members enrolled</div>`
        : '';
      return `
        <article class="pkg-card${rankClass}" data-package-id="${row.npackage_id}" role="button" tabindex="0" aria-label="${name}">
          ${ribbon}
          <div class="pkg-eyebrow">${eyebrow}</div>
          <h3 class="pkg-name">${name}</h3>
          ${badge}
          <div class="pkg-price">${pesos(row.npackage_price)}</div>
          ${desc ? `<p class="pkg-desc">${escHtml(desc)}</p>` : ''}
          <ul class="pkg-features">${featureItems}</ul>
          <button class="pkg-cta" type="button" data-package-select="${row.npackage_id}">View Package</button>
        </article>`;
    }).join('');
  }

  function renderInclusions(rows) {
    if (!packageInclusionsGridBody) {
      return;
    }

    if (!rows.length) {
      packageInclusionsGridBody.innerHTML = renderEmptyRow(4, 'No inclusion rows found for this package.');
      return;
    }

    packageInclusionsGridBody.innerHTML = rows.map((row, index) => `
      <tr data-inclusion-id="${row.ninclusion_id}">
        <td>${index + 1}</td>
        <td>${row.cinclusion_category || 'N/A'}</td>
        <td>${row.cinclusion_benefits || 'N/A'}</td>
        <td>
          <div class="member-row-actions">
            <button class="ghost-btn" type="button" data-inclusion-edit="${row.ninclusion_id}">Edit</button>
          </div>
        </td>
      </tr>
    `).join('');
  }

  function setPackageDetail(packageRecord) {
    if (!packageRecord) {
      return;
    }

    const avatarText = initialsFromName(packageRecord.cpackage_name || 'PK');
    if (packageDetailName) {
      packageDetailName.textContent = packageRecord.cpackage_name || 'N/A';
    }
    if (packageDetailMeta) {
      packageDetailMeta.textContent = `ID ${packageRecord.npackage_id} | ${packageRecord.inclusion_count || 0} inclusions`;
    }
    if (packageDetailAvatar) {
      packageDetailAvatar.textContent = avatarText;
    }

    setFieldValue('package-price', formatMoney(packageRecord.npackage_price));
    setFieldValue('package-monthly', formatMoney(packageRecord.cpackage_monthly_amount));
    setFieldValue('package-quarterly', formatMoney(packageRecord.cpackage_quarterly_amount));
    setFieldValue('package-annual', formatMoney(packageRecord.cpackage_annual_amount));
    setFieldValue('package-free', packageRecord.cpackage_free || 'N/A');
    setFieldValue('package-other-description', packageRecord.cpackage_other_description || 'N/A');
    setFieldValue('package-inclusions', packageRecord.cpackage_inclusions || 'N/A');
    setFieldValue('package-categories', packageRecord.categories || 'N/A');

    if (packageSelectedNote) {
      packageSelectedNote.textContent = packageRecord.cpackage_name || 'None';
    }

    if (packageFormId) packageFormId.value = packageRecord.npackage_id ?? '';
    if (packageFormName) packageFormName.value = packageRecord.cpackage_name || '';
    if (packageFormPrice) packageFormPrice.value = packageRecord.npackage_price ?? '';
    if (packageFormMonthly) packageFormMonthly.value = packageRecord.cpackage_monthly_amount ?? '';
    if (packageFormQuarterly) packageFormQuarterly.value = packageRecord.cpackage_quarterly_amount ?? '';
    if (packageFormAnnual) packageFormAnnual.value = packageRecord.cpackage_annual_amount ?? '';
    if (packageFormPic) packageFormPic.value = packageRecord.cpackage_pic || '';
    if (packageFormFree) packageFormFree.value = packageRecord.cpackage_free || '';
    if (packageFormDescription) packageFormDescription.value = packageRecord.cpackage_other_description || '';
    if (packageFormInclusions) packageFormInclusions.value = packageRecord.cpackage_inclusions || '';
  }

  function setInclusionDetail(row) {
    if (!row) {
      return;
    }

    if (inclusionSelectedNote) {
      inclusionSelectedNote.textContent = `${row.cinclusion_category || 'N/A'} | ${row.cinclusion_benefits || 'N/A'}`;
    }

    if (inclusionFormId) inclusionFormId.value = row.ninclusion_id ?? '';
    if (inclusionFormCategory) inclusionFormCategory.value = row.cinclusion_category || 'Program Feature';
    if (inclusionFormBenefits) inclusionFormBenefits.value = row.cinclusion_benefits || '';
  }

  async function loadPackages(query = '') {
    const pageParams = packagesPager ? packagesPager.params() : 'limit=50&offset=0';
    const endpoint = query ? `/api/packages/recent?${pageParams}&q=${encodeURIComponent(query)}` : `/api/packages/recent?${pageParams}`;
    setPanelState('packages-list', 'loading', query ? 'Searching packages...' : 'Loading packages...');

    try {
      const [summary, rows, topRows] = await Promise.all([
        fetchJson('/api/packages/summary'),
        fetchJson(endpoint),
        fetchJson('/api/dashboard/top-packages?limit=3').catch(() => null),
      ]);
      if (Array.isArray(topRows) && topRows.length) {
        topRanked = topRows.slice(0, 3).map((r, i) => ({
          name: String(r.label || '').trim(),
          value: Number(r.value || 0),
          rank: i + 1,
        }));
      }
      // Cache each top-seller's full record once, so the top 3 can be pinned to
      // the front even when they live on later pages by recency.
      if (topRanked.length && !topRankRows.length) {
        const fetched = [];
        for (const t of topRanked) {
          try {
            const found = await fetchJson(`/api/packages/recent?limit=8&q=${encodeURIComponent(t.name)}`);
            const match = (found || []).map(normalizePackage)
              .find((r) => String(r.cpackage_name || '').trim() === t.name);
            if (match) fetched.push(match);
          } catch (_) { /* skip this one */ }
        }
        topRankRows = fetched;
      }
      if (packagesPager) packagesPager.setCount((rows || []).length);

      setSummaryValue('total_packages', summary.total_packages ?? 0);
      setSummaryValue('total_inclusions', summary.total_inclusions ?? 0);
      setSummaryValue('total_categories', summary.total_categories ?? 0);

      let normalizedRows = (rows || []).map(normalizePackage);
      // Pin the top 3 best-sellers to the front of the first unfiltered page (in
      // rank order) so their placards are always visible, removing any natural
      // duplicate further down the list.
      const onFirstPage = !query && (!packagesPager || packagesPager.offset === 0);
      if (onFirstPage && topRankRows.length) {
        const topIds = new Set(topRankRows.map((r) => r.npackage_id));
        normalizedRows = [...topRankRows, ...normalizedRows.filter((r) => !topIds.has(r.npackage_id))];
      }
      renderPackages(normalizedRows);

      const params = new URLSearchParams(window.location.search);
      const packageId = params.get('packageId');
      if (packageId) {
        await loadPackageDetail(packageId);
      } else if (!activePackageId && normalizedRows.length) {
        await loadPackageDetail(normalizedRows[0].npackage_id);
      }

      setPanelState('packages-list', 'ready', normalizedRows.length ? 'Packages loaded' : 'No matches found');
    } catch (error) {
      console.error(error);
      setPanelState('packages-list', 'error', 'Packages failed');
      renderPackages([]);
    }
  }

  async function loadPackageDetail(packageId) {
    activePackageId = String(packageId);
    selectedInclusionId = null;
    setPanelState('packages-detail', 'loading', `Loading package ${packageId}...`);

    try {
      const result = await fetchJson(`/api/packages/${encodeURIComponent(packageId)}`);
      const packageRecord = normalizePackage(result.package);
      const inclusions = (result.inclusions || []).map(normalizeInclusion);

      setPackageDetail(packageRecord);
      renderInclusions(inclusions);
      setPanelState('packages-detail', 'ready', `Loaded package ${packageId}`);
    } catch (error) {
      console.error(error);
      setPanelState('packages-detail', 'error', 'Package detail unavailable');
      renderInclusions([]);
    }
  }

  function clearPackageForm() {
    activePackageId = null;
    packageForm?.reset();
    if (packageFormId) packageFormId.value = '';
    if (packageSelectedNote) packageSelectedNote.textContent = 'None';
    setFieldValue('package-price', 'N/A');
    setFieldValue('package-monthly', 'N/A');
    setFieldValue('package-quarterly', 'N/A');
    setFieldValue('package-annual', 'N/A');
    setFieldValue('package-free', 'N/A');
    setFieldValue('package-other-description', 'N/A');
    setFieldValue('package-inclusions', 'N/A');
    setFieldValue('package-categories', 'N/A');

    // Blank the shared detail header + inclusion history so the "Add" flow does
    // not show the last selected package.
    if (packageDetailName) packageDetailName.textContent = 'New package';
    if (packageDetailMeta) packageDetailMeta.textContent = 'Fill in the form below to create a package.';
    if (packageDetailAvatar) packageDetailAvatar.textContent = '+';
    renderInclusions([]);
    clearInclusionForm();
  }

  function clearInclusionForm() {
    selectedInclusionId = null;
    inclusionForm?.reset();
    if (inclusionFormCategory) inclusionFormCategory.value = 'Program Feature';
    if (inclusionFormId) inclusionFormId.value = '';
    if (inclusionSelectedNote) inclusionSelectedNote.textContent = 'None';
  }

  async function submitPackage(event) {
    event.preventDefault();

    const payload = {
      cpackage_name: packageFormName?.value.trim() || '',
      npackage_price: packageFormPrice?.value ? Number(packageFormPrice.value) : 0,
      cpackage_monthly_amount: packageFormMonthly?.value ? Number(packageFormMonthly.value) : 0,
      cpackage_quarterly_amount: packageFormQuarterly?.value ? Number(packageFormQuarterly.value) : 0,
      cpackage_annual_amount: packageFormAnnual?.value ? Number(packageFormAnnual.value) : 0,
      cpackage_other_description: packageFormDescription?.value.trim() || '',
      cpackage_inclusions: packageFormInclusions?.value.trim() || '',
      cpackage_pic: packageFormPic?.value.trim() || '',
      cpackage_free: packageFormFree?.value.trim() || '',
    };

    if (!payload.cpackage_name) {
      setPanelState('packages-detail', 'error', 'Package name is required');
      await modal.alert({ title: 'Package name required', message: 'Enter a package name before saving.' });
      return;
    }

    const isUpdate = Boolean(activePackageId);
    const confirmed = await modal.confirm({
      title: isUpdate ? `Update package #${activePackageId}` : 'Create new package',
      message: `${isUpdate ? 'Save changes to' : 'Create'} package "${payload.cpackage_name}" priced at PHP ${formatMoney(payload.npackage_price)}?`,
      confirmText: isUpdate ? 'Save package' : 'Create package',
    });
    if (!confirmed) {
      return;
    }

    try {
      const method = activePackageId ? 'PUT' : 'POST';
      const endpoint = activePackageId ? `/api/packages/${encodeURIComponent(activePackageId)}` : '/api/packages';
      const result = await fetchJson(endpoint, {
        method,
        body: JSON.stringify(payload),
      });

      const packageId = result.npackage_id || activePackageId;
      await loadPackages(packageSearchInput?.value.trim() || '');
      await loadPackageDetail(packageId);
      setPanelState('packages-detail', 'ready', `${method === 'POST' ? 'Created' : 'Updated'} package ${packageId}`);
      toast(`Package #${packageId} ${method === 'POST' ? 'created' : 'updated'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      setPanelState('packages-detail', 'error', denied ? 'Not permitted' : (error.message || 'Package save failed'));
      toast(denied ? 'Not permitted to save packages.' : 'The package could not be saved.', { type: 'error' });
      await modal.alert({
        title: denied ? 'Not permitted' : 'Save failed',
        message: denied ? 'Your account lacks the package permission.' : 'The package could not be saved.',
      });
    }
  }

  async function submitInclusion(event) {
    event.preventDefault();

    if (!activePackageId) {
      await modal.alert({ title: 'Select a package', message: 'Choose a package from the grid before adding inclusions.' });
      return;
    }

    const payload = {
      cinclusion_category: inclusionFormCategory?.value || 'Program Feature',
      cinclusion_benefits: inclusionFormBenefits?.value.trim() || '',
    };

    if (!payload.cinclusion_benefits) {
      setPanelState('packages-detail', 'error', 'Inclusion benefit text is required');
      await modal.alert({ title: 'Benefit text required', message: 'Enter the inclusion benefit text before saving.' });
      return;
    }

    const confirmed = await modal.confirm({
      title: selectedInclusionId ? 'Update inclusion' : 'Add inclusion',
      message: `${selectedInclusionId ? 'Update' : 'Add'} a "${payload.cinclusion_category}" inclusion to package #${activePackageId}?`,
      confirmText: selectedInclusionId ? 'Update inclusion' : 'Add inclusion',
    });
    if (!confirmed) {
      return;
    }

    try {
      const method = selectedInclusionId ? 'PUT' : 'POST';
      const endpoint = selectedInclusionId
        ? `/api/inclusions/${encodeURIComponent(selectedInclusionId)}`
        : `/api/packages/${encodeURIComponent(activePackageId)}/inclusions`;
      await fetchJson(endpoint, {
        method,
        body: JSON.stringify(payload),
      });

      const wasUpdate = method === 'PUT';
      // Reset the inclusion form so the refreshed list is clearly the record of
      // what's saved, and the next save is a fresh add (not an accidental update).
      clearInclusionForm();
      loadInclusionCategories(); // a newly-typed category should now be offered
      await loadPackageDetail(activePackageId);
      setPanelState('packages-detail', 'ready', `${wasUpdate ? 'Updated' : 'Added'} inclusion`);
      toast(`Inclusion ${wasUpdate ? 'updated' : 'added to the list'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      setPanelState('packages-detail', 'error', error.message || 'Inclusion save failed');
      toast(error.message || 'Inclusion could not be saved.', { type: 'error' });
    }
  }

  highlightActiveView();
  wireMenuToggle();

  // The package detail + forms are shown as a modal so the grid owns the full width.
  let pkgPanelEntry = null;
  function openPackagePanel(title) {
    if (pkgPanelEntry) { return; }
    pkgPanelEntry = modal.panel(document.getElementById('packagePanel'), {
      title: title || 'Package',
      size: 'lg',
      actions: [
        { label: 'Close', variant: 'ghost', value: true },
        { label: 'Save Package', variant: 'primary', closeOnClick: false, onClick: () => packageForm?.requestSubmit() },
      ],
      onClose: () => { pkgPanelEntry = null; },
    });
  }

  if (packagesGridBody) {
    packagesGridBody.addEventListener('click', async (event) => {
      const selectButton = event.target.closest('[data-package-select]');
      const editButton = event.target.closest('[data-package-edit]');

      if (selectButton) {
        await loadPackageDetail(selectButton.dataset.packageSelect);
        openPackagePanel('Package');
        return;
      }

      if (editButton) {
        await loadPackageDetail(editButton.dataset.packageEdit);
        openPackagePanel('Edit package');
        return;
      }

      const card = event.target.closest('[data-package-id]');
      if (card) {
        await loadPackageDetail(card.dataset.packageId);
        openPackagePanel('Package');
      }
    });

    // Keyboard access: the cards are role="button" so Enter/Space open them.
    packagesGridBody.addEventListener('keydown', async (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const card = event.target.closest('[data-package-id]');
      if (card) {
        event.preventDefault();
        await loadPackageDetail(card.dataset.packageId);
        openPackagePanel('Package');
      }
    });
  }

  if (packageInclusionsGridBody) {
    packageInclusionsGridBody.addEventListener('click', (event) => {
      const editButton = event.target.closest('[data-inclusion-edit]');
      if (!editButton) {
        const row = event.target.closest('tr[data-inclusion-id]');
        if (row && row.dataset.inclusionId) {
          selectedInclusionId = row.dataset.inclusionId;
        }
        return;
      }

      selectedInclusionId = editButton.dataset.inclusionEdit;
      const row = editButton.closest('tr[data-inclusion-id]');
      if (row) {
        setInclusionDetail({
          ninclusion_id: row.dataset.inclusionId,
          cinclusion_category: row.children[1]?.textContent || 'Program Feature',
          cinclusion_benefits: row.children[2]?.textContent || '',
          npackage_id: activePackageId,
        });
      }
    });
  }

  packageSearchInput?.addEventListener('input', () => {
    if (packagesPager) packagesPager.reset();
    loadPackages(packageSearchInput.value.trim());
  });
  packageRefreshButton?.addEventListener('click', () => loadPackages(packageSearchInput?.value.trim() || ''));
  packagesPager = createPager('packages-grid-body', () => loadPackages(packageSearchInput?.value.trim() || ''), { initialSize: 50 });
  packageAddButton?.addEventListener('click', () => {
    clearPackageForm();
    openPackagePanel('Add package');
  });
  packageSaveButton?.addEventListener('click', () => {
    if (pkgPanelEntry) { packageForm?.requestSubmit(); } else { openPackagePanel('Edit package'); }
  });
  packagePrintButton?.addEventListener('click', () => {
    if (!activePackageId) {
      toast('Select a package first to print its details.', { type: 'error' });
      return;
    }
    window.Marmata.openPrintPreview({
      title: 'Package Details',
      subtitle: packageDetailName?.textContent || '',
      sourceEl: document.getElementById('packagePanel'),
    });
  });
  inclusionClearButton?.addEventListener('click', clearInclusionForm);

  packageForm?.addEventListener('submit', submitPackage);
  inclusionForm?.addEventListener('submit', submitInclusion);

  // Populate the inclusion-category picker from live data so it reflects whatever
  // categories exist in tbl_inclusion (and stays extensible via the datalist input).
  async function loadInclusionCategories() {
    const listEl = document.getElementById('inclusionCategoryOptions');
    if (!listEl) {
      return;
    }
    try {
      const result = await fetchJson('/api/inclusion-categories');
      const categories = (result && result.categories) || [];
      listEl.innerHTML = categories.map((c) => `<option value="${String(c).replace(/"/g, '&quot;')}"></option>`).join('');
    } catch (error) {
      console.error('Unable to load inclusion categories', error);
    }
  }

  loadInclusionCategories();

  loadPackages().catch((error) => {
    console.error(error);
    setPanelState('packages-list', 'error', 'Packages failed');
  });
})();