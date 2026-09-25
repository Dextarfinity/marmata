(function () {
  const root = document.querySelector('.lp');
  if (!root) {
    return;
  }

  const menuBtn = root.querySelector('[data-lp-menu]');

  // Mobile nav toggle.
  if (menuBtn) {
    menuBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      root.classList.toggle('lp-nav-open');
    });
    document.addEventListener('click', (event) => {
      if (root.classList.contains('lp-nav-open') && !event.target.closest('.lp-topbar')) {
        root.classList.remove('lp-nav-open');
      }
    });
  }

  // Smooth-scroll in-page anchor links; close the mobile nav after choosing.
  root.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', (event) => {
      const id = link.getAttribute('href');
      if (id.length < 2) {
        return;
      }
      const target = document.querySelector(id);
      if (!target) {
        return;
      }
      event.preventDefault();
      root.classList.remove('lp-nav-open');
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  // Add a shadow to the top bar once the page is scrolled.
  const topbar = root.querySelector('.lp-topbar');
  if (topbar) {
    const onScroll = () => topbar.classList.toggle('is-scrolled', window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // Assigned by the certificate-viewer block below; re-invoked after the live
  // legality list replaces the built-in cards.
  let wireCertButtons = () => {};

  // Legality cards are served from the database so an admin can renew a permit
  // in Master Data without anyone editing markup or shipping a new build. The
  // markup already in the page is the offline fallback: if the API cannot be
  // reached (no server, no signal) the visitor still sees the documents that
  // were current when the app was built, rather than an empty section.
  async function loadLegalities() {
    const host = document.getElementById('legalityGroups');
    if (!host) return;

    const base = (window.MARMATA_API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
    const headers = { Accept: 'application/json' };
    if (window.MARMATA_APP_KEY) headers['X-Marmata-App-Key'] = window.MARMATA_APP_KEY;

    let rows;
    try {
      const res = await fetch(`${base}/api/public/legalities`, { headers });
      if (!res.ok) return;               // keep the built-in cards
      rows = await res.json();
    } catch (_) {
      return;                            // offline — keep the built-in cards
    }
    if (!Array.isArray(rows) || !rows.length) return;

    const esc = (v) => String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    // Preserve the order the admin set, grouping by entity as they appear.
    const groups = [];
    rows.forEach((row) => {
      let group = groups.find((g) => g.entity === row.centity);
      if (!group) {
        group = { entity: row.centity, note: row.centity_note, items: [] };
        groups.push(group);
      }
      group.items.push(row);
    });

    host.innerHTML = groups.map((group) => `
      <div class="lp-cert-group">
        <h3 class="lp-cert-group-title">${esc(group.entity)} <span>${esc(group.note || '')}</span></h3>
        <div class="lp-legal-grid">
          ${group.items.map((item) => {
            const src = `${base}/api/public/legalities/${item.nlegal_id}/image`;
            const title = `${item.ctitle} — ${item.centity}`;
            const thumb = item.has_image
              ? `<button class="lp-cert-thumb" type="button" data-cert="${esc(src)}" data-cert-title="${esc(title)}">
                   <img src="${esc(src)}" alt="${esc(title)}" loading="lazy" /></button>`
              : '';
            return `
              <article class="lp-legal-card lp-cert">
                ${thumb}
                <div class="lp-legal-badge">${esc(item.cbadge || '')}</div>
                <h3>${esc(item.ctitle)}</h3>
                <p>${esc(item.cdescription || '')}</p>
                <span class="lp-legal-no">${esc(item.creference || '')}</span>
                <span class="lp-cert-valid">${esc(item.cvalidity || '')}</span>
              </article>`;
          }).join('')}
        </div>
      </div>`).join('');

    wireCertButtons();
  }

  // Runs after the viewer is wired, so freshly rendered cards get click handlers.
  loadLegalities();

  // Certificate viewer — opens the full scan of a permit so a visitor can
  // actually read the reference numbers and dates rather than squint at a card.
  const certViewer = document.getElementById('certViewer');
  if (certViewer) {
    const certImage = document.getElementById('certViewerImage');
    const certCaption = document.getElementById('certViewerCaption');
    let lastFocused = null;

    function openCert(src, title) {
      lastFocused = document.activeElement;
      certImage.src = src;
      certImage.alt = title;
      certCaption.textContent = title;
      certViewer.removeAttribute('hidden');
      document.body.style.overflow = 'hidden';
      certViewer.querySelector('[data-cert-close]').focus();
    }

    function closeCert() {
      certViewer.setAttribute('hidden', '');
      // Release the (large) decoded image rather than holding it in memory.
      certImage.removeAttribute('src');
      document.body.style.overflow = '';
      if (lastFocused) lastFocused.focus();
    }

    // Re-runnable: the cards are re-rendered once the live list arrives.
    wireCertButtons = () => {
      root.querySelectorAll('[data-cert]').forEach((button) => {
        if (button.dataset.certWired) return;
        button.dataset.certWired = '1';
        button.addEventListener('click', () => {
          openCert(button.dataset.cert, button.dataset.certTitle || 'Certificate');
        });
      });
    };
    wireCertButtons();

    certViewer.addEventListener('click', (event) => {
      // Backdrop or the close button — but not the image itself.
      if (event.target.closest('[data-cert-close]') || !event.target.closest('.lp-cert-figure')) {
        closeCert();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !certViewer.hasAttribute('hidden')) closeCert();
    });
  }

  // Scroll-reveal: sections and cards start hidden and ease in as they enter
  // the viewport. Classes are added here (never in the HTML) so that if JS is
  // disabled the content simply shows normally with no hidden state.
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const revealSelectors = [
    '.lp-section-head',
    '.lp-value',
    '.lp-service',
    '.lp-why-item',
    '.lp-testi',
    '.lp-legal-card',
    '.lp-legal-note',
    '.lp-owner-card',
    '.lp-contact-inner',
  ];
  const targets = root.querySelectorAll(revealSelectors.join(','));

  if (prefersReducedMotion || !('IntersectionObserver' in window)) {
    // No reveal animation — leave everything visible.
    return;
  }

  targets.forEach((node) => {
    node.classList.add('lp-reveal');
    // Gentle stagger for items that sit side-by-side in the same grid/row.
    const siblings = Array.from(node.parentElement ? node.parentElement.children : []);
    const index = Math.max(0, siblings.indexOf(node));
    node.style.transitionDelay = `${Math.min(index, 5) * 80}ms`;
  });

  // Toggle (don't unobserve): sections ease in when they enter the viewport and
  // ease back out when they leave, so the reveal keeps working as the user
  // scrolls up and down — not just on first load.
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      entry.target.classList.toggle('is-visible', entry.isIntersecting);
    });
  }, { threshold: 0.14, rootMargin: '0px 0px -10% 0px' });

  targets.forEach((node) => observer.observe(node));
})();
