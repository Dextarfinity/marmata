(function () {
  const {
    fetchJson,
    initialsFromName,
    setPanelState,
    highlightActiveView,
    wireMenuToggle,
    renderEmptyRow,
    modal,
    createPager,
    toast,
  } = window.Marmata;

  let masterDataPager = null;

  const entityGrid = document.getElementById('master-data-entity-grid');
  const masterDataTitle = document.getElementById('master-data-title');
  const masterDataDescription = document.getElementById('master-data-description');
  const masterDataGridTitle = document.getElementById('master-data-grid-title');
  const masterDataGridMeta = document.getElementById('master-data-grid-meta');
  const masterDataDetailTitle = document.getElementById('master-data-detail-title');
  const masterDataDetailMeta = document.getElementById('master-data-detail-meta');
  const masterDataDetailName = document.getElementById('master-data-detail-name');
  const masterDataDetailStatus = document.getElementById('master-data-detail-status');
  const masterDataDetailAvatar = document.getElementById('master-data-detail-avatar');
  const masterDataDetailFields = document.getElementById('master-data-detail-fields');
  const masterDataGridHead = document.getElementById('master-data-grid-head');
  const masterDataGridBody = document.getElementById('master-data-grid-body');
  const masterDataFormFields = document.getElementById('master-data-form-fields');
  const masterDataSearchInput = document.getElementById('masterDataSearchInput');
  const masterDataAddButton = document.getElementById('masterDataAddButton');
  const masterDataSaveButton = document.getElementById('masterDataSaveButton');
  const masterDataRefreshButton = document.getElementById('masterDataRefreshButton');
  const masterDataDeleteButton = document.getElementById('masterDataDeleteButton');
  const masterDataForm = document.getElementById('masterDataForm');

  const ENTITY_CONFIG = {
    'activity-logs': {
      title: 'Activity Logs',
      description: 'Live audit trail — who signed in and every transaction across the system.',
      endpoint: 'activity-log',
      readonly: true,
      pk: 'nlog_id',
      displayField: 'action',
      fields: [],
      columns: ['created_at', 'actor', 'actor_position', 'role', 'action', 'method'],
      headers: ['When', 'User', 'Position', 'Role', 'Activity', 'Type'],
      cardStat: 'Live',
    },
    sections: {
      title: 'Sections',
      description: 'Branch-based sections and contact information.',
      endpoint: 'sections',
      pk: 'nsection_id',
      displayField: 'cbranch_name',
      fields: [
        { name: 'cbranch_name', label: 'Branch Name', type: 'text' },
        { name: 'cbranch_address', label: 'Address', type: 'textarea' },
        { name: 'ctel_number', label: 'Contact Number', type: 'text' },
        { name: 'ctype', label: 'Type', type: 'text' },
        { name: 'cabrev', label: 'Abbreviation', type: 'text' },
      ],
      columns: ['nsection_id', 'cbranch_name', 'cbranch_address', 'ctel_number', 'ctype', 'cabrev'],
    },
    positions: {
      title: 'Positions',
      description: 'Employee position names and codes.',
      endpoint: 'positions',
      pk: 'npost_id',
      displayField: 'cpost_name',
      fields: [
        { name: 'cpost_name', label: 'Position Name', type: 'text' },
        { name: 'cpos_code', label: 'Code', type: 'text' },
      ],
      columns: ['npost_id', 'cpost_name', 'cpos_code'],
    },
    memory: {
      title: 'Memory',
      description: 'HDD allocation by user.',
      endpoint: 'memory',
      pk: 'nhdd_id',
      displayField: 'cmemory_allocated',
      fields: [
        { name: 'id', label: 'User ID', type: 'number' },
        { name: 'cmemory_allocated', label: 'HDD Memory', type: 'text' },
      ],
      columns: ['nhdd_id', 'id', 'cmemory_allocated'],
    },
    records: {
      title: 'Records',
      description: 'File manager metadata and document registry.',
      endpoint: 'records',
      pk: 'n_id',
      displayField: 'c_filename',
      fields: [
        { name: 'n_user_id', label: 'User ID', type: 'number' },
        { name: 'c_doctype', label: 'Document Type', type: 'text' },
        { name: 'c_filename', label: 'Filename', type: 'text' },
        { name: 'c_path', label: 'File Path', type: 'textarea' },
        { name: 'cunique_no', label: 'Document No', type: 'text' },
        { name: 'c_description', label: 'Description', type: 'textarea' },
        { name: 't_timeuploaded', label: 'Time Uploaded', type: 'text' },
        { name: 'c_filesize', label: 'File Size', type: 'text' },
        { name: 'c_filetype', label: 'File Type', type: 'text' },
        { name: 'd_dateuploaded', label: 'Date Uploaded', type: 'date' },
        { name: 'd_date_released', label: 'Date Released', type: 'date' },
        { name: 'c_accessibility', label: 'Accessibility', type: 'text' },
        { name: 'c_username', label: 'User', type: 'text' },
      ],
      columns: ['n_id', 'c_doctype', 'c_filename', 'n_user_id', 'cunique_no', 'c_description', 'd_dateuploaded', 'd_date_released', 'c_accessibility'],
    },
  };

  let activeEntityKey = null;
  let activeRecordId = null;

  function buildEntityCards() {
    if (!entityGrid) {
      return;
    }

    entityGrid.innerHTML = Object.entries(ENTITY_CONFIG).map(([key, config]) => `
      <article class="panel stat-card" style="cursor:pointer;" data-entity-card="${key}">
        <span>${config.title}</span>
        <strong>${config.cardStat != null ? config.cardStat : config.columns.length}</strong>
        <small>${config.description}</small>
      </article>
    `).join('');
  }

  function buildGridHead(config) {
    const labels = config.headers || config.columns;
    masterDataGridHead.innerHTML = `
      <tr>
        ${labels.map((label) => `<th>${label}</th>`).join('')}
        ${config.readonly ? '' : '<th>Actions</th>'}
      </tr>
    `;
  }

  // Read-only grid (Activity Logs) — no per-row View/Edit/Delete controls.
  function renderReadonlyRows(config, rows) {
    if (!rows.length) {
      masterDataGridBody.innerHTML = renderEmptyRow(config.columns.length, 'No activity recorded yet.');
      return;
    }
    masterDataGridBody.innerHTML = rows.map((row) => `
      <tr>
        ${config.columns.map((column) => `<td>${row[column] ?? 'N/A'}</td>`).join('')}
      </tr>
    `).join('');
  }

  // Hide the create/save/delete controls for read-only modules.
  function toggleCrudControls(config) {
    const readonly = !!config.readonly;
    [masterDataAddButton, masterDataSaveButton, masterDataDeleteButton].forEach((btn) => {
      if (btn) btn.style.display = readonly ? 'none' : '';
    });
  }

  async function loadActivityLogs(config) {
    setPanelState('master-data', 'loading', 'Loading activity logs...');
    try {
      const pageParams = masterDataPager ? masterDataPager.params() : 'limit=50&offset=0';
      const rows = await fetchJson(`/api/activity-log?${pageParams}`);
      buildGridHead(config);
      renderReadonlyRows(config, rows || []);
      if (masterDataPager) masterDataPager.setCount((rows || []).length);
      renderDetail(config, (rows || [])[0] || null);
      setPanelState('master-data', 'ready', `${(rows || []).length} recent entries`);
    } catch (error) {
      console.error(error);
      setPanelState('master-data', 'error', 'Activity logs failed');
      renderReadonlyRows(config, []);
    }
  }

  function renderGridRows(config, rows) {
    if (!rows.length) {
      masterDataGridBody.innerHTML = renderEmptyRow(config.columns.length + 1, 'No records found for this module.');
      return;
    }

    masterDataGridBody.innerHTML = rows.map((row) => `
      <tr data-record-id="${row[config.pk]}">
        ${config.columns.map((column) => `<td>${row[column] ?? 'N/A'}</td>`).join('')}
        <td>
          <div class="member-row-actions">
            <button class="ghost-btn" type="button" data-master-select="${row[config.pk]}">View</button>
            <button class="ghost-btn" type="button" data-master-edit="${row[config.pk]}">Edit</button>
          </div>
        </td>
      </tr>
    `).join('');
  }

  function renderDetail(config, row) {
    if (!row) {
      masterDataDetailFields.innerHTML = '<div class="table-empty">No record selected.</div>';
      return;
    }

    const displayName = row[config.displayField] || `${config.title} ${row[config.pk]}`;
    masterDataDetailName.textContent = displayName;
    masterDataDetailStatus.textContent = `${config.title} record ${row[config.pk]}`;
    masterDataDetailAvatar.textContent = initialsFromName(displayName || config.title);
    masterDataDetailTitle.textContent = `${config.title} Detail`;
    masterDataDetailMeta.textContent = `${Object.keys(row).length} fields`;

    masterDataDetailFields.innerHTML = Object.keys(row).map((key) => `
      <div class="field-row"><span>${key}</span><strong>${row[key] ?? 'N/A'}</strong></div>
    `).join('');
  }

  function buildForm(config, row = {}) {
    masterDataFormFields.innerHTML = config.fields.map((field) => {
      const value = row[field.name] ?? '';

      if (field.type === 'textarea') {
        return `
          <div class="auth-field" style="grid-column: 1 / -1;">
            <label for="master-${field.name}">${field.label}</label>
            <textarea class="auth-input" id="master-${field.name}" data-master-field="${field.name}" rows="3">${value}</textarea>
          </div>
        `;
      }

      return `
        <div class="auth-field">
          <label for="master-${field.name}">${field.label}</label>
          <input class="auth-input" id="master-${field.name}" data-master-field="${field.name}" type="${field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : 'text'}" value="${value}" />
        </div>
      `;
    }).join('');
  }

  function getCurrentFormPayload(config) {
    const payload = {};
    config.fields.forEach((field) => {
      const element = document.querySelector(`[data-master-field="${field.name}"]`);
      if (element) {
        payload[field.name] = element.value;
      }
    });
    return payload;
  }

  async function loadEntity(entityKey, recordId = null) {
    const config = ENTITY_CONFIG[entityKey];
    if (!config) {
      return;
    }

    activeEntityKey = entityKey;
    activeRecordId = recordId;
    masterDataTitle.textContent = config.title;
    masterDataDescription.textContent = config.description;
    masterDataGridTitle.textContent = `${config.title} Grid`;
    masterDataGridMeta.textContent = config.readonly ? 'Read-only audit view' : `Showing live rows from ${config.endpoint}`;
    masterDataForm.dataset.entity = entityKey;
    toggleCrudControls(config);

    // Read-only modules (Activity Logs) use their own endpoint and no CRUD.
    if (config.readonly) {
      await loadActivityLogs(config);
      return;
    }

    setPanelState('master-data', 'loading', `Loading ${config.title.toLowerCase()}...`);

    try {
      const pageParams = masterDataPager ? masterDataPager.params() : 'limit=50&offset=0';
      const [summary, rows] = await Promise.all([
        fetchJson(`/api/master-data/${encodeURIComponent(entityKey)}/summary`),
        fetchJson(`/api/master-data/${encodeURIComponent(entityKey)}/recent?${pageParams}${masterDataSearchInput?.value.trim() ? `&q=${encodeURIComponent(masterDataSearchInput.value.trim())}` : ''}`),
      ]);

      setPanelState('master-data', 'ready', `${summary.total_rows ?? 0} rows loaded`);
      buildGridHead(config);
      renderGridRows(config, rows || []);
      if (masterDataPager) masterDataPager.setCount((rows || []).length);

      const selectedRow = recordId
        ? (rows || []).find((row) => String(row[config.pk]) === String(recordId)) || await fetchJson(`/api/master-data/${encodeURIComponent(entityKey)}/${encodeURIComponent(recordId)}`)
        : (rows || [])[0];

      if (selectedRow) {
        renderDetail(config, selectedRow);
        buildForm(config, selectedRow);
        activeRecordId = selectedRow[config.pk];
      } else {
        renderDetail(config, null);
        buildForm(config, {});
      }
    } catch (error) {
      console.error(error);
      setPanelState('master-data', 'error', 'Master data failed');
      renderGridRows(config, []);
    }
  }

  function clearForm() {
    if (!activeEntityKey) {
      return;
    }

    buildForm(ENTITY_CONFIG[activeEntityKey], {});
    activeRecordId = null;
  }

  async function saveRecord() {
    if (!activeEntityKey) {
      return;
    }

    const config = ENTITY_CONFIG[activeEntityKey];
    const payload = getCurrentFormPayload(config);
    const method = activeRecordId ? 'PUT' : 'POST';
    const endpoint = activeRecordId
      ? `/api/master-data/${encodeURIComponent(activeEntityKey)}/${encodeURIComponent(activeRecordId)}`
      : `/api/master-data/${encodeURIComponent(activeEntityKey)}`;

    try {
      const result = await fetchJson(endpoint, {
        method,
        body: JSON.stringify(payload),
      });

      activeRecordId = result[config.pk] || activeRecordId;
      closeMasterPanel();
      await loadEntity(activeEntityKey);
      setPanelState('master-data', 'ready', `${method === 'POST' ? 'Created' : 'Updated'} ${config.title.toLowerCase()} record`);
      toast(`${config.title} record ${method === 'POST' ? 'created' : 'updated'}.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      setPanelState('master-data', 'error', denied ? 'Not permitted' : (error.message || 'Save failed'));
      toast(denied ? 'Not permitted to save this record.' : 'The record could not be saved.', { type: 'error' });
      if (denied) {
        await modal.alert({ title: 'Not permitted', message: 'Your account is not permitted to save this record.' });
      }
    }
  }

  async function deleteRecord() {
    if (!activeEntityKey || !activeRecordId) {
      await modal.alert({ title: 'No record selected', message: 'Select a record from the grid before deleting.' });
      return;
    }

    const config = ENTITY_CONFIG[activeEntityKey];

    const confirmed = await modal.confirm({
      title: `Delete ${config.title} record`,
      message: `This permanently deletes ${config.title.toLowerCase()} record #${activeRecordId}. This action cannot be undone. Continue?`,
      confirmText: 'Delete record',
      danger: true,
    });
    if (!confirmed) {
      return;
    }

    try {
      await fetchJson(`/api/master-data/${encodeURIComponent(activeEntityKey)}/${encodeURIComponent(activeRecordId)}`, { method: 'DELETE' });
      activeRecordId = null;
      closeMasterPanel();
      await loadEntity(activeEntityKey);
      setPanelState('master-data', 'ready', `${config.title} record deleted`);
      toast(`${config.title} record deleted.`, { type: 'success' });
    } catch (error) {
      console.error(error);
      const denied = String(error && error.message).includes('403');
      setPanelState('master-data', 'error', denied ? 'Not permitted' : (error.message || 'Delete failed'));
      toast(denied ? 'Not permitted to delete this record.' : 'The record could not be deleted.', { type: 'error' });
      await modal.alert({
        title: 'Delete failed',
        message: denied
          ? 'Your account is not permitted to delete this record.'
          : 'The record could not be deleted. It may be referenced by other data.',
      });
    }
  }

  // Detail + maintenance form shown as a modal so the grid owns the full width.
  let mdPanelEntry = null;
  function openMasterPanel(title) {
    mdPanelEntry = modal.panel(document.getElementById('masterDataPanel'), { title: title || 'Record', size: 'md' });
  }
  function closeMasterPanel() {
    if (mdPanelEntry) { mdPanelEntry.close(true); mdPanelEntry = null; }
  }

  highlightActiveView();
  wireMenuToggle();
  buildEntityCards();

  entityGrid.addEventListener('click', (event) => {
    const card = event.target.closest('[data-entity-card]');
    if (card) {
      if (masterDataPager) masterDataPager.reset();
      loadEntity(card.dataset.entityCard);
    }
  });

  masterDataGridBody.addEventListener('click', async (event) => {
    const selectButton = event.target.closest('[data-master-select]');
    const editButton = event.target.closest('[data-master-edit]');
    const row = event.target.closest('tr[data-record-id]');

    if (!activeEntityKey) {
      return;
    }

    const recordId = selectButton?.dataset.masterSelect || editButton?.dataset.masterEdit || row?.dataset.recordId;
    if (recordId) {
      if (row) {
        masterDataGridBody.querySelectorAll('tr.is-selected').forEach((tr) => tr.classList.remove('is-selected'));
        row.classList.add('is-selected');
      }
      await loadEntity(activeEntityKey, recordId);
      openMasterPanel('Edit record');
    }
  });

  masterDataSearchInput.addEventListener('input', () => {
    if (activeEntityKey) {
      if (masterDataPager) masterDataPager.reset();
      loadEntity(activeEntityKey, activeRecordId);
    }
  });

  masterDataPager = createPager('master-data-grid-body', () => {
    if (activeEntityKey) loadEntity(activeEntityKey, activeRecordId);
  }, { initialSize: 50 });

  masterDataAddButton.addEventListener('click', () => {
    if (!activeEntityKey) {
      modal.alert({ title: 'Pick a module', message: 'Select a module card first, then Add Record.' });
      return;
    }
    clearForm();
    openMasterPanel('Add record');
  });
  masterDataSaveButton.addEventListener('click', saveRecord);
  masterDataRefreshButton.addEventListener('click', () => {
    if (activeEntityKey) {
      loadEntity(activeEntityKey, activeRecordId);
    }
  });
  masterDataDeleteButton.addEventListener('click', deleteRecord);
  masterDataForm.addEventListener('submit', (event) => {
    event.preventDefault();
    saveRecord();
  });

  const params = new URLSearchParams(window.location.search);
  // Default to the first real module when none is requested, instead of a stale
  // key that matches nothing (which left the page with no module loaded).
  const entityKey = params.get('entity') || Object.keys(ENTITY_CONFIG)[0];
  const recordId = params.get('id');
  loadEntity(entityKey, recordId).catch((error) => {
    console.error(error);
    setPanelState('master-data', 'error', 'Master data failed');
  });
})();