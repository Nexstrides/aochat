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

// ---- Contact form ----
// Without this script the form still works and the server answers with a page of its own.
const form = document.getElementById('contact-form');
form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = form.querySelector('button');
  const status = form.querySelector('.form__status');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Sending…';
  status.textContent = '';
  let error = null;
  try {
    const res = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: new URLSearchParams(new FormData(form)) });
    const answer = await res.json().catch(() => null);
    if (!res.ok || !answer?.ok) error = answer?.error ?? (res.status === 429 ? 'You sent several messages in a row. Please wait a minute, then try again.' : '');
  } catch {
    error = '';
  }
  button.disabled = false;
  button.textContent = label;
  if (error === null) {
    const done = document.createElement('div');
    done.className = 'form form--done';
    done.tabIndex = -1;
    const title = document.createElement('h2');
    title.textContent = 'Thank you';
    const text = document.createElement('p');
    text.textContent = `We got your message and will reply to ${form.elements.email.value.trim()}.`;
    done.append(title, text);
    form.replaceWith(done);
    done.focus();
    return;
  }
  // What they wrote stays in the form. If our side is down, offer it as an email instead.
  status.textContent = error;
  if (error) return;
  const topic = form.elements.topic.selectedOptions[0].textContent;
  const mail = document.createElement('a');
  mail.href = `mailto:admin@nexstrides.com?subject=${encodeURIComponent(`AOChat: ${topic}`)}&body=${encodeURIComponent(form.elements.message.value.slice(0, 1500))}`;
  mail.textContent = 'admin@nexstrides.com';
  status.append("Your message couldn't be sent. Please try again, or email ", mail, '.');
});
