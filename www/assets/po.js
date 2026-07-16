(function () {
  const {
    fetchJson, setSummaryValue, setPanelState, highlightActiveView,
    wireMenuToggle, renderEmptyRow, modal, exportCsv, createPager, toast,
  } = window.Marmata;

  let poPager = null;

  const gridBody = document.getElementById('po-grid-body');
  const itemsBody = document.getElementById('po-items-body');
  const searchInput = document.getElementById('poSearchInput');
  const detailTitle = document.getElementById('po-detail-title');
  const addItemButton = document.getElementById('poItemAddButton');

  let poRows = [];
  let activePo = null;
  const esc = modal.escapeHtml;
  function el(id) { return document.getElementById(id); }

  // Active date filter for tracking purchases by period.
  let dateFrom = '';
  let dateTo = '';

  function pad(n) { return String(n).padStart(2, '0'); }
  function iso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

  // Compute [from, to] for a named period relative to today.
  function periodRange(period) {
    const now = new Date();
    if (period === 'week') {
      const day = (now.getDay() + 6) % 7; // Monday = 0
      const monday = new Date(now); monday.setDate(now.getDate() - day);
      const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
      return [iso(monday), iso(sunday)];
    }
    if (period === 'month') {
      return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), iso(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    }
    if (period === 'year') {
      return [iso(new Date(now.getFullYear(), 0, 1)), iso(new Date(now.getFullYear(), 11, 31))];
    }
    return ['', '']; // all time
  }

  function periodLabel() {
    if (!dateFrom && !dateTo) return 'All time';
    if (dateFrom && dateTo) return `${dateFrom} → ${dateTo}`;
    return dateFrom ? `from ${dateFrom}` : `until ${dateTo}`;
  }

  function dateQuery() {
    const parts = [];
    if (dateFrom) parts.push(`date_from=${encodeURIComponent(dateFrom)}`);
    if (dateTo) parts.push(`date_to=${encodeURIComponent(dateTo)}`);
    return parts.length ? `&${parts.join('&')}` : '';
  }

  // Units of measurement for PO line items (value = abbreviation, label = full name).
  const PO_UNITS = [
    ['pcs', 'Piece (pcs)'], ['unit', 'Unit (unit)'], ['ea', 'Each (ea)'], ['set', 'Set (set)'],
    ['pr', 'Pair (pr)'], ['pack', 'Pack (pack)'], ['box', 'Box (box)'], ['ctn', 'Carton (ctn)'],
    ['cs', 'Case (cs)'], ['bdl', 'Bundle (bdl)'], ['roll', 'Roll (roll)'], ['rm', 'Ream (rm)'],
    ['sht', 'Sheet (sht)'], ['bk', 'Book (bk)'], ['btl', 'Bottle (btl)'], ['can', 'Can (can)'],
    ['tube', 'Tube (tube)'], ['jar', 'Jar (jar)'], ['sachet', 'Sachet (sachet)'], ['bag', 'Bag (bag)'],
    ['sack', 'Sack (sack)'], ['drum', 'Drum (drum)'], ['bbl', 'Barrel (bbl)'], ['pail', 'Pail (pail)'],
    ['tin', 'Tin (tin)'], ['gal', 'Gallon (gal)'], ['L', 'Liter (L)'], ['mL', 'Milliliter (mL)'],
    ['m³', 'Cubic Meter (m³)'], ['ft³', 'Cubic Foot (ft³)'], ['m', 'Meter (m)'], ['cm', 'Centimeter (cm)'],
    ['mm', 'Millimeter (mm)'], ['km', 'Kilometer (km)'], ['in', 'Inch (in)'], ['ft', 'Foot (ft)'],
    ['yd', 'Yard (yd)'], ['m²', 'Square Meter (m²)'], ['ft²', 'Square Foot (ft²)'], ['yd²', 'Square Yard (yd²)'],
    ['kg', 'Kilogram (kg)'], ['g', 'Gram (g)'], ['mg', 'Milligram (mg)'], ['MT', 'Metric Ton (MT)'],
    ['lb', 'Pound (lb)'], ['oz', 'Ounce (oz)'], ['doz', 'Dozen (doz)'], ['gr', 'Gross (gr)'],
    ['tray', 'Tray (tray)'], ['pallet', 'Pallet (pallet)'], ['container', 'Container (container)'],
    ['lot', 'Lot (lot)'], ['project', 'Project (project)'], ['job', 'Job (job)'], ['svc', 'Service (svc)'],
  ];

  function unitOptions(selected) {
    return ['<option value="">Unit…</option>']
      .concat(PO_UNITS.map(([v, l]) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(l)}</option>`))
      .join('');
  }

  function poFeedback(message, isError) {
    const node = el('poFeedback');
    if (node) { node.textContent = message; node.style.color = isError ? 'var(--shell-danger)' : ''; }
  }

  async function loadSummary() {
    try {
      const s = await fetchJson(`/api/po/summary?${dateQuery().slice(1)}`);
      setSummaryValue('total_po', s.total_po ?? '--');
      setSummaryValue('total_items', s.total_items ?? '--');
      setSummaryValue('total_quantity', s.total_quantity ?? '--');
    } catch (error) { console.error(error); }
    const label = el('poPeriodLabel');
    if (label) label.textContent = periodLabel();
  }

  function renderPos(rows) {
    poRows = rows;
    if (!rows.length) {
      gridBody.innerHTML = renderEmptyRow(7, 'No purchase orders in this period.');
      return;
    }
    gridBody.innerHTML = rows.map((r) => `
      <tr data-po-id="${r.po_id}">
        <td>${r.po_id}</td>
        <td>${esc(r.po_no)}</td>
        <td>${esc(r.po_date || 'N/A')}</td>
        <td>${esc(r.description || 'N/A')}</td>
        <td>${r.item_count ?? 0}</td>
        <td>${r.total_quantity ?? 0}</td>
        <td><div class="member-row-actions">
          <button class="ghost-btn" type="button" data-po-open="${r.po_id}">Open</button>
          <button class="ghost-btn" type="button" data-po-edit="${r.po_id}">Edit</button>
          <button class="ghost-btn" type="button" data-po-delete="${r.po_id}">Delete</button>
        </div></td>
      </tr>`).join('');
  }

  async function loadPos(query = '') {
    setPanelState('po', 'loading', 'Loading purchase orders...');
    try {
      const pageParams = poPager ? poPager.params() : 'limit=50&offset=0';
      const rows = await fetchJson(`/api/po/recent?${pageParams}${query ? `&q=${encodeURIComponent(query)}` : ''}${dateQuery()}`);
      renderPos(rows);
      if (poPager) poPager.setCount(rows.length);
      setPanelState('po', 'ready', `${rows.length} purchase orders`);
    } catch (error) {
      console.error(error);
      setPanelState('po', 'error', 'Failed to load purchase orders');
      gridBody.innerHTML = renderEmptyRow(7, 'Unable to load purchase orders.');
    }
  }

  function renderItems(po) {
    detailTitle.textContent = `PO ${po.po_no} — ${po.description || 'No description'}`;
    if (addItemButton) addItemButton.disabled = false;
    if (!po.items || !po.items.length) {
      itemsBody.innerHTML = renderEmptyRow(5, 'No line items yet.');
      return;
    }
    itemsBody.innerHTML = po.items.map((i) => `
      <tr>
        <td>${i.item_id}</td>
        <td>${esc(i.item_no)}</td>
        <td>${esc(i.unit || '—')}</td>
        <td>${i.quantity}</td>
        <td><button class="ghost-btn" type="button" data-item-delete="${i.item_id}">Delete</button></td>
      </tr>`).join('');
  }

  async function loadPoDetail(poId) {
    try {
      activePo = await fetchJson(`/api/po/${encodeURIComponent(poId)}`);
      renderItems(activePo);
      poFeedback(`Loaded PO ${activePo.po_no}.`, false);
    } catch (error) {
      console.error(error);
      poFeedback('Unable to load PO detail.', true);
    }
  }

  function itemRowHTML() {
    return `
      <div class="grid-2 po-item-row" style="align-items:flex-end;">
        <div class="auth-field"><label>Item No.</label><input class="auth-input" name="item_no" maxlength="10" placeholder="Auto: 001, 002…" /></div>
        <div class="auth-field"><label>Unit &amp; Quantity</label>
          <div style="display:flex; gap:0.5rem;">
            <select class="auth-input" name="unit" style="flex:1.4 1 0;">${unitOptions('')}</select>
            <input class="auth-input" name="quantity" type="number" min="1" step="1" placeholder="Qty" style="flex:1 1 0;" />
            <button class="ghost-btn po-remove-row" type="button" title="Remove item" aria-label="Remove item">✕</button>
          </div>
        </div>
      </div>`;
  }

  function openPoForm(detail) {
    const isUpdate = Boolean(detail && detail.po_id);
    const d = detail || {};
    // On CREATE, build the PO together with its list of items (like the legacy
    // dynamic form). On EDIT, only the header is changed here — items are managed
    // in the detail panel.
    const itemsSection = isUpdate ? '' : `
        <div class="member-history-divider" style="margin:0;">PO Items</div>
        <div id="poItemsContainer">${itemRowHTML()}</div>
        <div class="auth-actions"><button class="ghost-btn" type="button" id="poAddRow">+ Add another item</button></div>`;

    const bodyHTML = `
      <form class="member-form" id="poForm">
        <div class="grid-2">
          <div class="auth-field"><label>PO Number</label><input class="auth-input" name="po_no" maxlength="20" value="${esc(d.po_no || '')}" placeholder="Auto: PO-${new Date().getFullYear()}-00001" /></div>
          <div class="auth-field"><label>PO Date</label><input class="auth-input" name="po_date" type="date" value="${esc(d.po_date || (isUpdate ? '' : iso(new Date())))}" /></div>
          <div class="auth-field" style="grid-column: 1 / -1;"><label>Description</label><input class="auth-input" name="description" maxlength="100" value="${esc(d.description || '')}" /></div>
        </div>
        ${itemsSection}
        <p class="auth-help">Leave the PO Number or an Item No. blank to auto-generate. ${isUpdate ? '' : 'Add every item this purchase order covers.'}</p>
      </form>`;

    const entry = modal.open({
      title: isUpdate ? `Edit PO #${d.po_id}` : 'Add purchase order',
      bodyHTML,
      size: 'md',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: isUpdate ? 'Save changes' : 'Create PO', variant: 'primary', closeOnClick: false, onClick: () => submitPo(d.po_id, entry) },
      ],
    });

    if (!isUpdate) {
      const container = document.getElementById('poItemsContainer');
      document.getElementById('poAddRow')?.addEventListener('click', () => {
        container.insertAdjacentHTML('beforeend', itemRowHTML());
      });
      container?.addEventListener('click', (event) => {
        if (event.target.closest('.po-remove-row')) {
          const rows = container.querySelectorAll('.po-item-row');
          if (rows.length > 1) {
            event.target.closest('.po-item-row').remove();
          }
        }
      });
    }
  }

  function collectItems() {
    return Array.from(document.querySelectorAll('#poItemsContainer .po-item-row'))
      .map((row) => ({
        item_no: row.querySelector('[name="item_no"]').value.trim() || null,
        quantity: Number(row.querySelector('[name="quantity"]').value || 0),
        unit: row.querySelector('[name="unit"]').value || null,
      }))
      .filter((it) => it.quantity > 0);
  }

  async function submitPo(poId, entry) {
    const form = document.getElementById('poForm');
    if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
    const payload = { po_no: form.elements.po_no.value.trim() || null, description: form.elements.description.value.trim() || null, po_date: form.elements.po_date.value || null };
    if (!poId) {
      const items = collectItems();
      if (!items.length) {
        await modal.alert({ title: 'Add at least one item', message: 'A purchase order needs at least one item with a quantity.' });
        return;
      }
      payload.items = items;
    }
    try {
      const result = await fetchJson(poId ? `/api/po/${poId}` : '/api/po', { method: poId ? 'PUT' : 'POST', body: JSON.stringify(payload) });
      entry.close(true);
      await Promise.all([loadPos(searchInput?.value.trim() || ''), loadSummary()]);
      toast(`Purchase order ${poId ? 'updated' : `${result.po_no} created`}.`, { type: 'success' });
      if (!poId) {
        if (result.po_id) { await loadPoDetail(result.po_id); openPoPanel(); }
      }
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      toast(denied ? 'Not permitted to manage purchase orders.' : 'The PO could not be saved.', { type: 'error' });
      await modal.alert({ title: denied ? 'Not permitted' : 'Save failed', message: denied ? 'You lack permission to manage purchase orders.' : 'The PO could not be saved.' });
    }
  }

  function openItemForm() {
    if (!activePo) return;
    const bodyHTML = `
      <form class="member-form" id="poItemForm">
        <div class="grid-2">
          <div class="auth-field"><label>Item No.</label><input class="auth-input" name="item_no" maxlength="10" placeholder="Auto: 001, 002, ..." /></div>
          <div class="auth-field"><label>Unit</label><select class="auth-input" name="unit">${unitOptions('')}</select></div>
          <div class="auth-field"><label>Quantity *</label><input class="auth-input" name="quantity" type="number" min="1" step="1" required /></div>
        </div>
        <p class="auth-help">Leave Item No. blank to auto-number the next line item in this PO.</p>
      </form>`;
    const entry = modal.open({
      title: `Add item to PO ${activePo.po_no}`,
      bodyHTML,
      size: 'md',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: 'Add item', variant: 'primary', closeOnClick: false, onClick: () => submitItem(entry) },
      ],
    });
  }

  async function submitItem(entry) {
    const form = document.getElementById('poItemForm');
    if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) return;
    const payload = {
      po_id: activePo.po_id,
      item_no: form.elements.item_no.value.trim() || null,
      quantity: Number(form.elements.quantity.value || 0),
      unit: form.elements.unit.value || null,
    };
    try {
      await fetchJson(`/api/po/${activePo.po_id}/items`, { method: 'POST', body: JSON.stringify(payload) });
      entry.close(true);
      await loadPoDetail(activePo.po_id);
      await Promise.all([loadPos(searchInput?.value.trim() || ''), loadSummary()]);
      toast('Line item added to the PO.', { type: 'success' });
    } catch (error) {
      console.error(error);
      toast('The item could not be added.', { type: 'error' });
      await modal.alert({ title: 'Save failed', message: 'The item could not be added.' });
    }
  }

  async function deletePo(poId) {
    const confirmed = await modal.confirm({
      title: `Delete PO #${poId}`,
      message: 'This permanently deletes the purchase order and all of its line items. Continue?',
      confirmText: 'Delete PO', danger: true,
    });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/po/${poId}`, { method: 'DELETE' });
      if (activePo && activePo.po_id === Number(poId)) {
        activePo = null; itemsBody.innerHTML = ''; detailTitle.textContent = 'Select a PO';
        if (addItemButton) addItemButton.disabled = true;
      }
      await Promise.all([loadPos(searchInput?.value.trim() || ''), loadSummary()]);
      toast(`Purchase order #${poId} deleted.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      toast('The PO could not be deleted.', { type: 'error' });
      await modal.alert({ title: 'Delete failed', message: 'The PO could not be deleted.' });
    }
  }

  async function deleteItem(itemId) {
    const confirmed = await modal.confirm({ title: 'Delete line item', message: `Delete item #${itemId}?`, confirmText: 'Delete item', danger: true });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/po/items/${itemId}`, { method: 'DELETE' });
      await loadPoDetail(activePo.po_id);
      await Promise.all([loadPos(searchInput?.value.trim() || ''), loadSummary()]);
      toast('Line item deleted.', { type: 'success' });
    } catch (error) {
      console.error(error);
      toast('The item could not be deleted.', { type: 'error' });
      await modal.alert({ title: 'Delete failed', message: 'The item could not be deleted.' });
    }
  }

  // The line-items detail is shown as a modal so the PO list owns the full width.
  let poPanelEntry = null;
  function openPoPanel() {
    if (poPanelEntry) { return; }
    poPanelEntry = modal.panel(document.getElementById('poDetailPanel'), {
      title: 'Purchase order items', size: 'lg', onClose: () => { poPanelEntry = null; },
    });
  }

  highlightActiveView();
  wireMenuToggle();

  gridBody.addEventListener('click', async (event) => {
    const open = event.target.closest('[data-po-open]');
    const edit = event.target.closest('[data-po-edit]');
    const del = event.target.closest('[data-po-delete]');
    if (open) { await loadPoDetail(open.dataset.poOpen); openPoPanel(); return; }
    if (edit) { const r = poRows.find((p) => String(p.po_id) === edit.dataset.poEdit); openPoForm(r || null); return; }
    if (del) { deletePo(del.dataset.poDelete); return; }
    const row = event.target.closest('tr[data-po-id]');
    if (row) { await loadPoDetail(row.dataset.poId); openPoPanel(); }
  });

  itemsBody.addEventListener('click', (event) => {
    const del = event.target.closest('[data-item-delete]');
    if (del) deleteItem(del.dataset.itemDelete);
  });

  el('poAddButton')?.addEventListener('click', () => openPoForm(null));
  el('poRefreshButton')?.addEventListener('click', () => reload());
  searchInput?.addEventListener('input', () => {
    if (poPager) poPager.reset();
    loadPos(searchInput.value.trim());
  });
  poPager = createPager('po-grid-body', () => loadPos(searchInput?.value.trim() || ''), { initialSize: 50 });
  addItemButton?.addEventListener('click', openItemForm);
  el('poPrintButton')?.addEventListener('click', () => {
    const holder = document.getElementById('poDetailHolder');
    if (!holder || holder.hidden) {
      toast('Select a purchase order first to print it.', { type: 'error' });
      return;
    }
    window.Marmata.openPrintPreview({
      title: 'Purchase Order',
      subtitle: document.getElementById('po-detail-title')?.textContent || '',
      sourceEl: document.getElementById('poDetailPanel'),
    });
  });
  el('poExportButton')?.addEventListener('click', () => {
    const header = ['PO ID', 'PO No', 'Date', 'Description', 'Items', 'Quantity'];
    const rows = poRows.map((r) => [r.po_id, r.po_no, r.po_date, r.description, r.item_count, r.total_quantity]);
    exportCsv('purchase-orders', [header, ...rows]);
  });

  // ---- Period filtering (week / month / year / custom range) ----
  function reload() {
    if (poPager) poPager.reset();
    Promise.all([loadSummary(), loadPos(searchInput?.value.trim() || '')]);
  }
  function highlightPeriod(active) {
    document.querySelectorAll('#poPeriodButtons [data-po-period]').forEach((b) => {
      b.classList.toggle('primary-btn', b.dataset.poPeriod === active);
      b.classList.toggle('ghost-btn', b.dataset.poPeriod !== active);
    });
  }
  document.querySelectorAll('#poPeriodButtons [data-po-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [f, t] = periodRange(btn.dataset.poPeriod);
      dateFrom = f; dateTo = t;
      if (el('poDateFrom')) el('poDateFrom').value = f;
      if (el('poDateTo')) el('poDateTo').value = t;
      highlightPeriod(btn.dataset.poPeriod);
      reload();
    });
  });
  el('poApplyDates')?.addEventListener('click', () => {
    dateFrom = el('poDateFrom')?.value || '';
    dateTo = el('poDateTo')?.value || '';
    highlightPeriod(null);
    reload();
  });

  Promise.all([loadSummary(), loadPos()]).catch((error) => {
    console.error(error);
    setPanelState('po', 'error', 'Failed to load');
  });
})();
