(function () {
  const { fetchJson, renderEmptyRow, modal, toast } = window.Marmata;

  const bodyEl = document.getElementById('legality-body');
  const searchInput = document.getElementById('legalitySearch');
  const feedbackEl = document.getElementById('legalityFeedback');
  if (!bodyEl) return; // panel not on this page

  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function feedback(msg, isError) {
    if (feedbackEl) { feedbackEl.textContent = msg; feedbackEl.style.color = isError ? 'var(--shell-danger)' : ''; }
  }

  // A document is "expired" purely from its own expiry date, so the table tells
  // the truth even when the free-text validity line says something friendlier.
  function expiryTag(row) {
    if (!row.dexpiry) return '<span class="assign-status-tag">no expiry</span>';
    const due = new Date(row.dexpiry + 'T00:00:00');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = Math.round((due - today) / 86400000);
    if (days < 0) {
      return `<span class="assign-status-tag" style="background:#fee2e2;color:#991b1b;">expired ${Math.abs(days)}d</span>`;
    }
    if (days <= 60) {
      return `<span class="assign-status-tag" style="background:#fef3c7;color:#92400e;">${days}d left</span>`;
    }
    return `<span class="assign-status-tag" style="background:#dcfce7;color:#166534;">valid</span>`;
  }

  async function load() {
    feedback('Loading documents...', false);
    try {
      const rows = await fetchJson('/api/legalities');
      const q = (searchInput && searchInput.value.trim().toLowerCase()) || '';
      const shown = q
        ? rows.filter((r) => [r.ctitle, r.cbadge, r.creference, r.centity]
            .some((v) => String(v || '').toLowerCase().includes(q)))
        : rows;
      window.__legalityRows = rows;

      if (!shown.length) {
        bodyEl.innerHTML = renderEmptyRow(8, q ? 'No documents match this search.' : 'No documents yet.');
      } else {
        bodyEl.innerHTML = shown.map((r) => `
          <tr>
            <td>${r.nsort}</td>
            <td>${esc(r.centity)}</td>
            <td>${esc(r.cbadge || '')}</td>
            <td>${esc(r.ctitle)}</td>
            <td>${esc(r.creference || '')}</td>
            <td>${expiryTag(r)}</td>
            <td>${r.is_active ? 'Yes' : '<span class="auth-help">Hidden</span>'}</td>
            <td><div class="member-row-actions">
              <button class="ghost-btn" type="button" data-legal-edit="${r.nlegal_id}">Edit</button>
              <button class="ghost-btn is-danger" type="button" data-legal-delete="${r.nlegal_id}">Delete</button>
            </div></td>
          </tr>`).join('');
      }
      const expired = rows.filter((r) => r.dexpiry && new Date(r.dexpiry) < new Date()).length;
      feedback(`${rows.length} document${rows.length === 1 ? '' : 's'}`
        + (expired ? ` — ${expired} expired.` : '.'), expired > 0);
    } catch (error) {
      const denied = String(error && error.message).includes('403');
      bodyEl.innerHTML = renderEmptyRow(8, denied ? 'Admin access required.' : 'Unable to load documents.');
      feedback(denied ? 'Admin access required to manage legal documents.' : 'Failed to load documents.', true);
    }
  }

  function formHTML(row) {
    const r = row || {};
    return `
      <div class="field-list">
        <div class="field-row">
          <label class="auth-field"><span>Business *</span>
            <input class="auth-input" id="lgEntity" type="text" value="${esc(r.centity || 'Mata Memorial Chapel')}" /></label>
          <label class="auth-field"><span>Business subtitle</span>
            <input class="auth-input" id="lgEntityNote" type="text" value="${esc(r.centity_note || '')}" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Authority badge *</span>
            <input class="auth-input" id="lgBadge" type="text" maxlength="8" value="${esc(r.cbadge || '')}" placeholder="LGU, BIR, DTI" /></label>
          <label class="auth-field"><span>Document title *</span>
            <input class="auth-input" id="lgTitle" type="text" value="${esc(r.ctitle || '')}" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Description</span>
            <input class="auth-input" id="lgDesc" type="text" value="${esc(r.cdescription || '')}" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Reference number</span>
            <input class="auth-input" id="lgRef" type="text" value="${esc(r.creference || '')}" /></label>
          <label class="auth-field"><span>Validity line (shown on the card)</span>
            <input class="auth-input" id="lgValidity" type="text" value="${esc(r.cvalidity || '')}" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Expiry date (drives the expired warning)</span>
            <input class="auth-input" id="lgExpiry" type="date" value="${esc(r.dexpiry || '')}" /></label>
          <label class="auth-field"><span>Order</span>
            <input class="auth-input" id="lgSort" type="number" min="0" value="${r.nsort != null ? r.nsort : 99}" /></label>
        </div>
        <div class="field-row">
          <label class="auth-field"><span>Show on landing page</span>
            <select class="auth-input" id="lgActive">
              <option value="1"${r.is_active === false ? '' : ' selected'}>Yes</option>
              <option value="0"${r.is_active === false ? ' selected' : ''}>No — hide it</option>
            </select></label>
          <label class="auth-field"><span>Scan / photo${r.has_image ? ' (leave empty to keep current)' : ''}</span>
            <input class="auth-input" id="lgImage" type="file" accept="image/*" /></label>
        </div>
        <p class="auth-help" id="lgFeedback"></p>
      </div>`;
  }

  function readFileAsDataUrl(input) {
    return new Promise((resolve, reject) => {
      const file = input && input.files && input.files[0];
      if (!file) return resolve(null);
      if (file.size > 4 * 1024 * 1024) return reject(new Error('Image is larger than 4 MB.'));
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.readAsDataURL(file);
    });
  }

  function openForm(row) {
    const entry = modal.open({
      title: row ? `Edit ${row.ctitle}` : 'Add legal document',
      bodyHTML: formHTML(row),
      size: 'lg',
      actions: [
        { label: 'Cancel', variant: 'ghost', value: false },
        { label: row ? 'Save changes' : 'Add document', variant: 'primary', closeOnClick: false,
          onClick: () => submit(row, entry) },
      ],
    });
  }

  async function submit(row, entry) {
    const val = (id) => (document.getElementById(id).value || '').trim();
    const fb = document.getElementById('lgFeedback');
    const fail = (m) => { fb.textContent = m; fb.style.color = 'var(--shell-danger)'; };

    if (!val('lgEntity') || !val('lgTitle')) return fail('Business and document title are required.');

    let image = null;
    try {
      image = await readFileAsDataUrl(document.getElementById('lgImage'));
    } catch (error) {
      return fail(error.message);
    }

    const payload = {
      centity: val('lgEntity'),
      centity_note: val('lgEntityNote') || null,
      cbadge: val('lgBadge') || null,
      ctitle: val('lgTitle'),
      cdescription: val('lgDesc') || null,
      creference: val('lgRef') || null,
      cvalidity: val('lgValidity') || null,
      dexpiry: val('lgExpiry') || null,
      nsort: Number(val('lgSort')) || 0,
      is_active: val('lgActive') === '1',
    };
    if (image) payload.image_base64 = image;

    fb.textContent = 'Saving…';
    fb.style.color = '';
    try {
      if (row) {
        await fetchJson(`/api/legalities/${row.nlegal_id}`, { method: 'PUT', body: JSON.stringify(payload) });
      } else {
        await fetchJson('/api/legalities', { method: 'POST', body: JSON.stringify(payload) });
      }
      entry.close(true);
      if (toast) toast(row ? 'Document updated.' : 'Document added.', { type: 'success' });
      load();
    } catch (error) {
      const msg = String(error && error.message);
      fail(msg.includes('403') ? 'Admin access required.'
        : msg.includes('400') ? 'The image could not be read, or is too large.'
        : 'Could not save the document.');
    }
  }

  async function remove(row) {
    const confirmed = await modal.confirm({
      title: 'Remove document',
      message: `Remove "${row.ctitle}" from the landing page? The scan is deleted with it. `
        + 'If you only want it off the page for now, edit it and set "Show on landing page" to No.',
      confirmText: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await fetchJson(`/api/legalities/${row.nlegal_id}`, { method: 'DELETE' });
      if (toast) toast('Document removed.', { type: 'success' });
      load();
    } catch (error) {
      if (toast) toast('Could not remove the document.', { type: 'error' });
    }
  }

  bodyEl.addEventListener('click', (event) => {
    const rows = window.__legalityRows || [];
    const edit = event.target.closest('[data-legal-edit]');
    if (edit) {
      const row = rows.find((r) => String(r.nlegal_id) === edit.dataset.legalEdit);
      if (row) openForm(row);
      return;
    }
    const del = event.target.closest('[data-legal-delete]');
    if (del) {
      const row = rows.find((r) => String(r.nlegal_id) === del.dataset.legalDelete);
      if (row) remove(row);
    }
  });

  document.getElementById('legalityCreate')?.addEventListener('click', () => openForm(null));
  document.getElementById('legalityRefresh')?.addEventListener('click', load);
  let timer = null;
  searchInput?.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 300); });

  load();
})();
