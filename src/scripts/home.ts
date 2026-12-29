// Fills the home page from the database, so the admin's changes show without a rebuild.
// Fast path: draw at once from the last copy (saved on this phone, or baked in at deploy), then refresh from the network.
import { homeData } from '../lib/env';
import { saveQr } from '../lib/saveqr';
import { bi, esc, rupees, payVpa, payLink, qrOnly, waLink, PAY_DEFAULT } from '../lib/util';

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

/** Artwork (public/programme/bN.webp) and emoji for a schedule item, guessed from its title. Order matters: "Dance & Singing Prizes" is a prize. */
const ART: [RegExp, number, string][] = [[/elder|senior|75|ज्येष्ठ/i, 9, '🙏'], [/flag/i, 1, '🇮🇳'], [/puja|aarti|pooja/i, 2, '🙏'], [/game/i, 3, '🎯'], [/haldi|kunku/i, 4, '🌺'], [/lucky|draw/i, 5, '🎁'],
  [/prize|award|felicit|winner/i, 7, '🏆'], [/cultur|bhakti|sing|song|music|dance/i, 6, '🎶'], [/prasad|food|lunch|dinner/i, 8, '🍽️']];
const art = (x: Row) => ART.find(([r]) => r.test(`${x.title_en} ${x.title_mr}`));

// Programme detail popup
let schedule: Row[] = [];
const dlg = $('#prog-dlg') as HTMLDialogElement;
const openItem = (i: number) => {
  const x = schedule[i], a = art(x);
  const img = $('#pd-img') as HTMLImageElement;
  img.hidden = !a; if (a) img.src = `/programme/b${a[1]}.webp`;
  $('#pd-time')!.textContent = x.at_time ?? '';
  $('#pd-time')!.hidden = !x.at_time;
  $('#pd-title')!.innerHTML = bi(x.title_en, x.title_mr);
  $('#pd-body')!.innerHTML = x.body_en || x.body_mr ? bi(x.body_en, x.body_mr || x.body_en) : '';
  // committee notes (templates in index.astro) for the programme this card is about
  const notes = a?.[1] === 2 ? ['puja'] : a?.[1] === 6 ? ['dance'] : a?.[1] === 7 ? ['dance', 'felicitation'] : a?.[1] === 10 ? ['elder'] : [];
  $('#pd-notes')!.replaceChildren(...notes.map((k) => {
    const box = document.createElement('section');
    box.append(($(`#note-${k}`) as HTMLTemplateElement).content.cloneNode(true));
    return box;
  }));
  dlg.dataset.i = String(i);
  if (!dlg.open) dlg.showModal();
};
$('[data-kind=schedule]')!.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
  if (b) openItem(Number(b.dataset.i));
});
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // tap outside closes
$('#pd-prev')!.addEventListener('click', () => openItem((Number(dlg.dataset.i) + schedule.length - 1) % schedule.length));
$('#pd-next')!.addEventListener('click', () => openItem((Number(dlg.dataset.i) + 1) % schedule.length));

type Data = { set: Row | null; items: Row[] };
let drawn = '';
function render(d: Data) {
  const json = JSON.stringify(d);
  if (json === drawn) return;   // same as on screen: don't redraw (keeps animations calm)
  drawn = json;
  const set = d.set;
  if (set) {
    show(set.event_at);
    $('#venue')!.innerHTML = `📍 ${bi(set.venue_en, set.venue_mr)}`; $('#venue')!.hidden = false;
    $('#fee')!.innerHTML = both(set.fee);
    const dl = new Date(`${set.reg_deadline}T00:00:00+05:30`);
    $('[data-deadline]')!.innerHTML = bi(dl.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }), dl.toLocaleDateString('mr-IN', { day: 'numeric', month: 'long', year: 'numeric' }));
    const vpa = payVpa(set.upi_vpa);
    ($('#qr') as HTMLImageElement).src = set.qr_url || PAY_DEFAULT.qr; $('#qr-frame')!.hidden = false;
    const upi = $('#upi-home') as HTMLAnchorElement;
    upi.href = payLink(set.upi_vpa, set.payee_name);
    document.querySelectorAll<HTMLElement>('.upi-amt').forEach((el) => (el.textContent = rupees(set.fee, el.closest('.mr') ? 'mr' : 'en')));
    upi.hidden = qrOnly(set.upi_vpa);
    $('#vpa')!.innerHTML = esc(vpa).replace('@', '<wbr>@');   // if it must wrap, wrap before @
    $('#vpa-row')!.hidden = qrOnly(set.upi_vpa);
    ($('#wa-share') as HTMLAnchorElement).href = waLink(`🙏 *त्रिलोक हाइट्स को.ऑ.हौ.सो.*
वार्षिक स्नेहसंमेलन व सत्यनारायण पूजा २०२७

📅 ${new Date(set.event_at).toLocaleDateString('mr-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })}
📍 ${set.venue_mr}
✨ ${set.theme_mr}

संपूर्ण कार्यक्रम, नावनोंदणी व देणगीसाठी:
${location.origin}/

सर्वांनी अवश्य उपस्थित राहावे! 🪔`);
    const g = set.gallery_url as string | null;
    if (g) ($('#gallery-link') as HTMLAnchorElement).href = g;
    $('#gallery')!.hidden = !g;
    if (set.contact) {
      // phone numbers in the contact text become tap-to-call links
      const text = esc(set.contact).replace(/(\+?\d[\d\s-]{8,}\d)/g, (m: string) => `<a href="tel:${m.replace(/[^\d+]/g, '')}">${m}</a>`);
      $('#contact')!.innerHTML = `${bi('Cultural committee:', 'सांस्कृतिक समिती:')} ${text}`; $('#contact')!.hidden = false;
    }
  }
  const items: Row[] = d.items;
  document.querySelectorAll<HTMLElement>('[data-kind]').forEach((box) => {
    const list = items.filter((x) => x.kind === box.dataset.kind);
    const body = (x: Row) => (x.body_en || x.body_mr ? `<p>${bi(x.body_en, x.body_mr || x.body_en)}</p>` : '');
    if (box.dataset.kind === 'schedule') {
      schedule = list;
      box.innerHTML = list.map((x, i) => {
        const a = art(x);
        return `<li class="pc reveal" style="--i:${i}"><button type="button" data-i="${i}">
          ${a ? `<img src="/programme/b${a[1]}.webp" alt="" width="465" height="594" loading="lazy" />` : `<span class="pc-ph" aria-hidden="true"><img src="/icons/icon-192.png" alt="" width="192" height="192" loading="lazy" /></span>`}
          ${x.at_time ? `<span class="pc-time">${esc(x.at_time)}</span>` : ''}
          <span class="pc-title">${bi(x.title_en, x.title_mr)}</span></button></li>`;
      }).join('') || `<li class="muted">${bi('Schedule coming soon.', 'वेळापत्रक लवकरच.')}</li>`;
    } else {
      box.innerHTML = list.map((x, i) => `<div class="card reveal"><span class="n" aria-hidden="true">${i + 1}</span>${x.at_time ? `<span class="pill">${esc(x.at_time)}</span>` : ''}<h3>${bi(x.title_en, x.title_mr)}</h3>${body(x)}</div>`).join('');
      if (box.dataset.kind === 'notice') $('#notices')!.hidden = !list.length;
    }
  });
}

const CACHE_KEY = 'home-data';
const ok = (d: unknown): d is Data => !!d && typeof d === 'object' && Array.isArray((d as Data).items) && !!(d as Data).set;
const saved = (() => { try { return JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null'); } catch { return null; } })();
const baked = (() => { try { return JSON.parse(document.getElementById('snap')?.textContent ?? 'null'); } catch { return null; } })();
const first = ok(saved) ? saved : ok(baked) ? baked : null;
if (first) render(first);
homeData().then((d) => {
  if (!ok(d)) return;
  render(d);
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch { /* storage full or blocked: fine */ }
}).catch(() => { /* offline: keep the copy on screen */ });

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

$('#qr-save')?.addEventListener('click', () => saveQr(($('#qr') as HTMLImageElement).src || PAY_DEFAULT.qr));

$('#vpa-copy')?.addEventListener('click', async (e) => {
  const b = e.currentTarget as HTMLElement;
  try {
    await navigator.clipboard.writeText($('#vpa')!.textContent!);
    b.classList.add('done'); b.title = 'Copied / कॉपी झाले';
    setTimeout(() => b.classList.remove('done'), 2000);
  }
  catch { getSelection()?.selectAllChildren($('#vpa')!); }   // no clipboard permission: select it for manual copy
});
