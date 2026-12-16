// Fills the home page from the database, so the admin's changes show without a rebuild.
import { sb, configured } from '../lib/supabase';
import { bi, esc, rupees } from '../lib/util';

type Row = Record<string, any>;
const $ = (s: string) => document.querySelector<HTMLElement>(s);
const both = (n: number) => `<span class="en">${rupees(n)}</span><span class="mr">${rupees(n, 'mr')}</span>`;

// Live countdown: days / hours / minutes to the programme.
let eventAt = '2027-01-26T07:00:00+05:30';
const tick = () => {
  const ms = Date.parse(eventAt) - Date.now();
  $('#count')!.hidden = ms <= 0;
  if (ms <= 0) return;
  $('#cd-d')!.textContent = String(Math.floor(ms / 864e5));
  $('#cd-h')!.textContent = String(Math.floor(ms / 36e5) % 24);
  $('#cd-m')!.textContent = String(Math.floor(ms / 6e4) % 60);
};
const show = (at: string) => { eventAt = at; tick(); };
tick();
setInterval(tick, 30_000);

/** An emoji for a schedule line, guessed from its English title. */
const ICONS: [RegExp, string][] = [[/flag/i, '🇮🇳'], [/puja|aarti|pooja/i, '🙏'], [/game/i, '🎯'], [/haldi|kunku/i, '🌺'], [/lucky|draw/i, '🎁'],
  [/cultur|dance|bhakti/i, '💃'], [/sing|song|music/i, '🎤'], [/prize|award|felicit/i, '🏆'], [/prasad|food|lunch|dinner/i, '🍽️']];
const icon = (t: string) => ICONS.find(([r]) => r.test(t))?.[1] ?? '🪔';

async function load() {
  if (!configured) return;
  const [s, it, st] = await Promise.all([
    sb.from('settings').select('*').single(),
    sb.from('items').select('*').order('sort').order('id'),
    sb.rpc('stats'),
  ]);
  const set: Row | null = s.data;
  if (set) {
    show(set.event_at);
    $('#venue')!.innerHTML = `📍 ${bi(set.venue_en, set.venue_mr)}`; $('#venue')!.hidden = false;
    $('#theme')!.innerHTML = bi(set.theme_en, set.theme_mr);
    $('#fee')!.innerHTML = both(set.fee);
    const dl = new Date(`${set.reg_deadline}T00:00:00+05:30`);
    $('[data-deadline]')!.innerHTML = bi(dl.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }), dl.toLocaleDateString('mr-IN', { day: 'numeric', month: 'long', year: 'numeric' }));
    if (set.qr_url) { ($('#qr') as HTMLImageElement).src = set.qr_url; $('#qr-frame')!.hidden = false; }
    if (set.contact) { $('#contact')!.innerHTML = `${bi('Cultural committee:', 'सांस्कृतिक समिती:')} ${esc(set.contact)}`; $('#contact')!.hidden = false; }
  }
  const items: Row[] = it.data ?? [];
  document.querySelectorAll<HTMLElement>('[data-kind]').forEach((box) => {
    const list = items.filter((x) => x.kind === box.dataset.kind);
    const body = (x: Row) => (x.body_en || x.body_mr ? `<p>${bi(x.body_en, x.body_mr || x.body_en)}</p>` : '');
    if (box.dataset.kind === 'schedule') {
      box.innerHTML = list.map((x) => `<li class="reveal"><time>${esc(x.at_time ?? '')}</time><span class="ic" aria-hidden="true">${icon(x.title_en)}</span><div class="card"><h3>${bi(x.title_en, x.title_mr)}</h3>${body(x)}</div></li>`).join('')
        || `<li class="muted">${bi('Schedule coming soon.', 'वेळापत्रक लवकरच.')}</li>`;
    } else {
      box.innerHTML = list.map((x, i) => `<div class="card reveal"><span class="n" aria-hidden="true">${i + 1}</span>${x.at_time ? `<span class="pill">${esc(x.at_time)}</span>` : ''}<h3>${bi(x.title_en, x.title_mr)}</h3>${body(x)}</div>`).join('');
      if (box.dataset.kind === 'notice') $('#notices')!.hidden = !list.length;
    }
  });
  const n: Row | null = st.data;
  if (n && (n.flats_paid || n.entries)) {
    $('#stats')!.innerHTML = `<div><b>${esc(n.flats_paid)}</b>${bi('flats contributed', 'फ्लॅटनी देणगी दिली')}</div><div><b>${esc(n.entries)}</b>${bi('sign-ups', 'नावनोंदणी')}</div>`;
    $('#stats')!.hidden = false;
  }
}
load();

// Pointer effects (mouse only, and only if the visitor hasn't asked for less motion): 3D tilt and magnetic buttons.
if (matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches) {
  document.querySelectorAll<HTMLElement>('[data-tilt]').forEach((el) => {
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--ry', `${((e.clientX - r.left) / r.width - 0.5) * 16}deg`);
      el.style.setProperty('--rx', `${((e.clientY - r.top) / r.height - 0.5) * -16}deg`);
    });
    el.addEventListener('pointerleave', () => { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); });
  });
  document.querySelectorAll<HTMLElement>('[data-magnetic]').forEach((el) => {
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      el.style.translate = `${(e.clientX - r.left - r.width / 2) * 0.2}px ${(e.clientY - r.top - r.height / 2) * 0.3}px`;
    });
    el.addEventListener('pointerleave', () => { el.style.translate = ''; });
  });
}
