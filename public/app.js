const CATEGORIES = ['technical', 'entertainment', 'outdoors', 'cultural', 'social', 'sports', 'learning', 'other'];
const $ = (s) => document.querySelector(s);
const view = $('#view');
const sheet = $('#sheet');
const state = { user: null, tab: 'feed', category: '', q: '', at: null, radius: 25, mine: 'going' };

// replaceChildren() would print false or null as text, so drop them first.
const fill = (node, ...children) => node.replaceChildren(...children.filter((c) => c instanceof Node));

// All user content goes in as text nodes, never as HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'X-Requested-With': 'happening' };
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(`/api${path}`, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

const toastBox = $('#toast');
let toastTimer;
function toast(message) {
  // An open dialog covers the page, so the message has to sit inside it.
  (sheet.open ? sheet : document.body).append(toastBox);
  toastBox.textContent = message;
  toastBox.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), 3000);
}

const when = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function cover(e) {
  return el('div', { class: `cover ${e.category}` },
    e.image ? el('img', { src: `/uploads/${e.image}`, alt: '', loading: 'lazy' }) : el('strong', {}, e.title),
    el('span', { class: 'badge' }, e.category));
}

function rsvpButtons(e, onChange) {
  return el('div', { class: 'actions' }, ['interested', 'going'].map((status) =>
    el('button', {
      class: e.my_status === status ? 'on' : '',
      'aria-pressed': String(e.my_status === status),
      onclick: () => setRsvp(e, e.my_status === status ? null : status, onChange),
    }, `${status === 'going' ? '✓ Going' : '★ Interested'} · ${e[status]}`)));
}

async function setRsvp(e, status, onChange) {
  if (!state.user?.verified) return go('me');
  try {
    const { event } = await api(`/events/${e.id}/rsvp`, { method: 'PUT', body: { status } });
    Object.assign(e, { going: event.going, interested: event.interested, my_status: event.my_status });
    onChange();
  } catch (err) { toast(err.message); }
}

function card(e) {
  const node = el('article', { class: 'card' });
  const draw = () => node.replaceChildren(
    el('div', { class: 'host' }, el('b', {}, e.host[0].toUpperCase()), el('span', {}, e.host),
      e.distance_km != null && el('small', {}, `${e.distance_km.toFixed(1)} km`)),
    el('button', { class: 'open', 'aria-label': `Open ${e.title}`, onclick: () => open(e, draw) }, cover(e)),
    rsvpButtons(e, draw),
    el('h2', {}, e.title),
    el('p', { class: 'meta' }, `${when(e.starts_at)} · ${e.venue}`),
    el('p', { class: 'clamp' }, e.description));
  draw();
  return node;
}

async function open(summary, refreshCard) {
  try {
    const draw = async () => {
      const { event: e } = await api(`/events/${summary.id}`);
      const changed = () => {
        Object.assign(summary, { going: e.going, interested: e.interested, my_status: e.my_status });
        refreshCard();
        draw();
      };
      const act = async (path, method, message, reload) => {
        try {
          await api(path, { method });
          toast(message);
          if (reload) { sheet.close(); render(); }
        } catch (err) { toast(err.message); }
      };
      fill(sheet,
        el('button', { class: 'close', 'aria-label': 'Close', onclick: () => sheet.close() }, '✕'),
        cover(e),
        el('h2', {}, e.title),
        el('p', { class: 'meta' }, `${when(e.starts_at)} – ${when(e.ends_at)}`),
        el('p', { class: 'meta' }, `${e.venue} · hosted by ${e.host}`),
        e.lat != null && el('a', { href: `https://www.google.com/maps/search/?api=1&query=${e.lat},${e.lng}`, target: '_blank', rel: 'noopener' }, 'Open in Maps'),
        rsvpButtons(e, changed),
        el('p', { class: 'body' }, e.description),
        el('p', { class: 'tags' }, e.tags.map((t) => `#${t}`).join(' ')),
        el('h3', {}, 'Who’s in'),
        !e.attendees ? el('p', { class: 'meta' }, 'Log in and verify your email to see names.')
          : !e.attendees.length ? el('p', { class: 'meta' }, 'No one yet. Be the first.')
            : el('ul', {}, e.attendees.map((a) => el('li', {}, a.name, el('small', {}, a.status)))),
        e.mine
          ? el('button', { class: 'danger', onclick: () => confirm('Delete this event?') && act(`/events/${e.id}`, 'DELETE', 'Event deleted', true) }, 'Delete event')
          : state.user?.verified && el('button', { class: 'link', onclick: () => act(`/events/${e.id}/report`, 'POST', 'Reported. Thank you.') }, 'Report this event'));
    };
    await draw();
    sheet.showModal();
  } catch (err) { toast(err.message); }
}

let observer;
function list(params) {
  observer?.disconnect();
  const box = el('div', { class: 'list' });
  const sentinel = el('p', { class: 'meta center' }, 'Loading…');
  let offset = 0;
  let busy = false;
  const load = async () => {
    if (busy || offset == null) return;
    busy = true;
    try {
      const { events, next } = await api(`/events?${new URLSearchParams({ ...params, offset })}`);
      box.append(...events.map(card));
      offset = next;
      sentinel.textContent = next != null ? 'Loading…' : box.children.length ? 'You’re all caught up.' : 'Nothing here yet.';
      // Re-observe so a tall screen keeps loading until the page is filled.
      if (next != null) { observer.unobserve(sentinel); observer.observe(sentinel); }
    } catch (err) {
      sentinel.textContent = err.message;
      offset = null;
    }
    busy = false;
  };
  observer = new IntersectionObserver(([entry]) => entry.isIntersecting && load(), { rootMargin: '600px' });
  observer.observe(sentinel);
  return [box, sentinel];
}

function feed() {
  const results = el('div');
  const reload = () => {
    const params = {};
    if (state.category) params.category = state.category;
    if (state.q) params.q = state.q;
    if (state.at) Object.assign(params, state.at, { radius: state.radius });
    results.replaceChildren(...list(params));
  };
  let timer;
  const chips = el('div', { class: 'chips' }, ['', ...CATEGORIES].map((c) =>
    el('button', {
      class: state.category === c ? 'on' : '',
      onclick: (ev) => {
        state.category = c;
        chips.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === ev.target));
        reload();
      },
    }, c || 'all')));
  fill(view,
    el('input', {
      type: 'search', placeholder: 'Search events', 'aria-label': 'Search events', value: state.q,
      oninput: (ev) => { clearTimeout(timer); timer = setTimeout(() => { state.q = ev.target.value.trim(); reload(); }, 300); },
    }),
    chips,
    state.at && el('label', { class: 'meta' }, 'Within ',
      el('select', { onchange: (ev) => { state.radius = ev.target.value; reload(); } },
        [5, 10, 25, 50, 200].map((r) => el('option', { value: r, selected: r == state.radius }, `${r} km`)))),
    results);
  reload();
}

function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude.toFixed(5), lng: coords.longitude.toFixed(5) }),
      () => reject(new Error('Location is blocked. Allow it in your browser.')),
      { timeout: 10_000 });
  });
}

const field = (label, props, tag = 'input') => el('label', {}, label, el(tag, props));

function form(submitText, onSubmit, ...children) {
  const button = el('button', { class: 'primary', type: 'submit' }, submitText);
  return el('form', {
    onsubmit: async (ev) => {
      ev.preventDefault();
      button.disabled = true;
      try { await onSubmit(new FormData(ev.target)); } catch (err) { toast(err.message); }
      button.disabled = false;
    },
  }, children, button);
}

function authScreen(mode = 'login') {
  const signup = mode === 'signup';
  fill(view,
    el('h2', {}, signup ? 'Create your account' : 'Welcome back'),
    form(signup ? 'Sign up' : 'Log in', async (data) => {
      const { user } = await api(`/auth/${mode}`, { method: 'POST', body: Object.fromEntries(data) });
      state.user = user;
      render();
    },
    signup && field('Name', { name: 'name', required: true, minlength: 2, autocomplete: 'name' }),
    field('Email', { name: 'email', type: 'email', required: true, autocomplete: 'email' }),
    field('Password', { name: 'password', type: 'password', required: true, minlength: signup ? 8 : 1, autocomplete: signup ? 'new-password' : 'current-password' })),
    el('button', { class: 'link', onclick: () => authScreen(signup ? 'login' : 'signup') },
      signup ? 'I already have an account' : 'New here? Sign up'));
}

const logoutButton = () => el('button', {
  class: 'link',
  onclick: async () => { await api('/auth/logout', { method: 'POST' }); state.user = null; render(); },
}, 'Log out');

function verifyScreen() {
  fill(view,
    el('h2', {}, 'Check your email'),
    el('p', { class: 'meta' }, `Enter the 6-digit code sent to ${state.user.email}.`),
    form('Verify', async (data) => {
      const { user } = await api('/auth/verify', { method: 'POST', body: Object.fromEntries(data) });
      state.user = user;
      toast('Email verified');
      render();
    }, field('Code', { name: 'code', inputmode: 'numeric', pattern: '\\d{6}', maxlength: 6, required: true, autocomplete: 'one-time-code' })),
    el('button', {
      class: 'link',
      onclick: () => api('/auth/resend', { method: 'POST' }).then(() => toast('New code sent'), (e) => toast(e.message)),
    }, 'Send a new code'),
    logoutButton());
}

function postScreen() {
  const lat = el('input', { type: 'hidden', name: 'lat' });
  const lng = el('input', { type: 'hidden', name: 'lng' });
  const pin = el('button', {
    type: 'button', class: 'pill',
    onclick: async () => {
      try {
        const at = await locate();
        lat.value = at.lat;
        lng.value = at.lng;
        pin.textContent = '✓ Location added';
      } catch (err) { toast(err.message); }
    },
  }, 'Use my current location');
  fill(view,
    el('h2', {}, 'Post an event'),
    form('Publish', async (data) => {
      for (const key of ['starts_at', 'ends_at']) {
        if (data.get(key)) data.set(key, new Date(data.get(key)).toISOString());
      }
      if (!data.get('image').size) data.delete('image');
      const { event } = await api('/events', { method: 'POST', body: data });
      toast(`Published under “${event.category}”`);
      go('feed');
    },
    field('Title', { name: 'title', required: true, minlength: 3, maxlength: 100 }),
    field('What’s happening?', { name: 'description', required: true, minlength: 10, maxlength: 2000, rows: 5 }, 'textarea'),
    field('Venue', { name: 'venue', required: true, minlength: 2, maxlength: 150 }),
    pin, lat, lng,
    el('p', { class: 'meta' }, 'Add the location only if you are at the venue. It powers “Near me”.'),
    field('Starts', { name: 'starts_at', type: 'datetime-local', required: true }),
    field('Ends (optional)', { name: 'ends_at', type: 'datetime-local' }),
    el('label', {}, 'Category', el('select', { name: 'category' },
      el('option', { value: '' }, 'Choose for me (auto)'), CATEGORIES.map((c) => el('option', { value: c }, c)))),
    field('Cover image (optional, max 5 MB)', { name: 'image', type: 'file', accept: 'image/jpeg,image/png,image/webp' })));
}

function meScreen() {
  const results = el('div', {}, list({ mine: state.mine }));
  fill(view,
    el('h2', {}, state.user.name, el('small', { class: 'verified' }, ' ✓ verified')),
    el('div', { class: 'chips' }, ['going', 'interested', 'posted'].map((m) =>
      el('button', { class: state.mine === m ? 'on' : '', onclick: () => { state.mine = m; meScreen(); } }, m))),
    results,
    logoutButton());
}

function render() {
  observer?.disconnect();
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  $('#near').hidden = state.tab !== 'feed';
  if (state.tab === 'feed') return feed();
  if (!state.user) return authScreen();
  if (!state.user.verified) return verifyScreen();
  return state.tab === 'post' ? postScreen() : meScreen();
}

function go(tab) {
  state.tab = tab;
  if (sheet.open) sheet.close();
  window.scrollTo(0, 0);
  render();
}

document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => go(b.dataset.tab)));

$('#near').addEventListener('click', async () => {
  try {
    state.at = state.at ? null : await locate();
    $('#near').classList.toggle('on', !!state.at);
    render();
  } catch (err) { toast(err.message); }
});

state.user = (await api('/auth/me')).user;
render();
