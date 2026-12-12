// ---- Navigation ----
const nav = document.querySelector('.nav');
const onScroll = () => nav.classList.toggle('is-scrolled', window.scrollY > 8);
onScroll();
window.addEventListener('scroll', onScroll, { passive: true });

const toggle = document.querySelector('.nav__toggle');
const links = document.getElementById('nav-links');
const setMenu = (open) => {
  links.classList.toggle('is-open', open);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
};
toggle.addEventListener('click', () => setMenu(!links.classList.contains('is-open')));
links.addEventListener('click', (e) => {
  if (e.target.closest('a')) setMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !links.classList.contains('is-open')) return;
  setMenu(false);
  toggle.focus();
});

// ---- Fade in what is still below the screen ----
if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.remove('is-waiting');
        seen.unobserve(entry.target);
      }
    },
    { threshold: 0.1 },
  );
  for (const el of document.querySelectorAll('.reveal')) {
    if (el.getBoundingClientRect().top < window.innerHeight) continue;
    el.classList.add('is-waiting');
    seen.observe(el);
  }
}

// ---- Current version ----
// The download buttons always point at the newest release; this only adds its number and size.
const RELEASE = 'https://api.github.com/repos/nexstrides/nexstrides-aochat/releases/latest';
fetch(RELEASE, { headers: { Accept: 'application/vnd.github+json' } })
  .then((res) => (res.ok ? res.json() : null))
  .then((release) => {
    const file = release?.assets?.find((a) => a.name === 'AOChat-Setup.exe');
    if (!file) return;
    const text = ` · Version ${release.tag_name.replace(/^v/, '')} · ${Math.round(file.size / 1e6)}\u00a0MB`;
    for (const el of document.querySelectorAll('[data-release]')) el.textContent = text;
  })
  .catch(() => {});
