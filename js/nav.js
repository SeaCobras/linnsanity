document.addEventListener('DOMContentLoaded', () => {
  const pages = [
    { name: 'about', href: '/', file: 'index.html' },
    { name: 'resume', href: '/resume', file: 'resume.html' },
    { name: 'photos', href: '/photos', file: 'photos.html' },
    { name: 'games', href: '/games', file: 'games.html' },
    { name: 'files', href: '/files', file: 'files.html' },
  ];

  const path = window.location.pathname;
  const currentFile = path.split('/').pop() || 'index.html';

  const nav = document.createElement('nav');

  const brand = document.createElement('a');
  brand.className = 'brand';
  brand.href = '/';
  brand.textContent = 'linnsanity';

  const links = document.createElement('div');
  links.className = 'links';

  pages.forEach(page => {
    const a = document.createElement('a');
    // Use .html paths for local file:// compatibility, clean paths for deployed
    const isLocal = path.startsWith('/') && (path.endsWith('.html') || currentFile === '');
    a.href = page.href;
    a.textContent = page.name;

    // Detect active page
    const isActive =
      currentFile === page.file ||
      (page.file === 'index.html' && (currentFile === '' || path === '/')) ||
      path === page.href ||
      // the games hub also covers the individual game pages
      (page.name === 'games' && /^(snake|tetris|chess)(\.html)?$/.test(currentFile));

    if (isActive) a.classList.add('active');
    links.appendChild(a);
  });

  // Light/dark toggle (js/theme.js is loaded in <head> and owns the state).
  const toggle = document.createElement('button');
  toggle.className = 'theme-toggle';
  toggle.type = 'button';
  toggle.innerHTML =
    '<svg class="icon-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>' +
    '<svg class="icon-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/>' +
    '<path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';

  function syncToggle() {
    const dark = window.theme && window.theme.get() === 'dark';
    toggle.setAttribute('aria-label', dark ? 'switch to light mode' : 'switch to dark mode');
    toggle.setAttribute('aria-pressed', dark ? 'true' : 'false');
    toggle.title = dark ? 'switch to light mode' : 'switch to dark mode';
  }

  if (window.theme) {
    toggle.addEventListener('click', () => window.theme.toggle());
    window.addEventListener('themechange', syncToggle);
    syncToggle();
  } else {
    toggle.hidden = true; // theme.js missing: no toggle rather than a dead button
  }

  nav.appendChild(brand);
  nav.appendChild(links);
  nav.appendChild(toggle);

  document.body.insertBefore(nav, document.body.firstChild);
});
