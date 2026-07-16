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
