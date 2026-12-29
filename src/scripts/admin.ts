// Admin panel. Every write is allowed only for profiles.role = 'admin' (RLS in docs/schema.sql), so hiding this page isn't the security.
import { sb, configured, signIn } from '../lib/supabase';
import { bi, esc, rupees, toCsv, waLink, normalizeFlat, normalizeUtr, digits, KINDS, STATUS, PAY_DEFAULT } from '../lib/util';
import { fromLedger, fromPayments, book, summary, perDay, istDate, cleanHead, voucherSlips, CATEGORIES, DONATION, type Entry } from '../lib/ledger';

type Row = Record<string, any>;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
let sayTimer = 0;
const say = (en: string, mr = en, good = false) => { const a = $(document.querySelector('[data-view=app]')!.hasAttribute('hidden') ? '#alert-denied' : '#alert'); a.innerHTML = bi(en, mr); a.className = good ? 'alert ok' : 'alert'; a.hidden = false; clearTimeout(sayTimer); if (good) sayTimer = window.setTimeout(() => (a.hidden = true), 6000); };
const sayErr = (e: { message: string }) => say(e.message);
const show = (v: string) => document.querySelectorAll<HTMLElement>('[data-view]').forEach((el) => (el.hidden = el.dataset.view !== v));
const pill = (s: string) => `<span class="pill ${s}">${bi(...(STATUS[s] ?? [s, s]))}</span>`;
const flat = (p?: Row) => { if (!p) return ''; const { wing, flat_no } = normalizeFlat(p.wing ?? '', p.flat_no ?? ''); return `${wing ? wing + '-' : ''}${flat_no || '?'}`; };
const day = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const download = (name: string, rows: (string | number | null)[][]) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

let members: Row[] = [], pays: Row[] = [], regs: Row[] = [], items: Row[] = [], set: Row = {}, ledger: Row[] = [], ledgerReady = true;
const has = (q: string, ...v: unknown[]) => !q || v.some((x) => String(x ?? '').toLowerCase().includes(q));
const qv = (id: string) => $<HTMLInputElement>(id).value.trim().toLowerCase();
const byId = (id: string) => members.find((m) => m.id === id);
let myId = '';
let photoUrls: Record<string, string> = {};   // registration photo path → signed link (1 hour)
let remotePending = 0;   // pending UPI payments per the last minute check (see renderUrgent)
/** Disable the form's buttons while saving, so a double click can't save twice. */
const busy = (form: HTMLFormElement, fn: () => Promise<unknown>) => async (e: Event) => {
  e.preventDefault();
  $('#alert').hidden = true;   // an old "saved" message must not look like the answer to this one
  const btns = form.querySelectorAll('button');
  btns.forEach((b) => (b.disabled = true));
  try { await fn(); } finally { btns.forEach((b) => (b.disabled = false)); }
};

$('#google').addEventListener('click', () => signIn('/admin/'));
function openTab(k: string) {
  const b = document.querySelector<HTMLElement>(`[data-tab="${k}"]`) ?? document.querySelector<HTMLElement>('[data-tab]')!;
  document.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  document.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
  $('#page-title').innerHTML = b.querySelector('.lbl')!.innerHTML;
  $('#alert').hidden = true;
  history.replaceState(null, '', `#${b.dataset.tab}`);
  renderUrgent();
}
document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.addEventListener('click', () => { openTab(b.dataset.tab!); scrollTo({ top: 0 }); }));
openTab(location.hash.slice(1));
$('#refresh').addEventListener('click', () => refresh());

async function load() {
  if (!configured) return say('Database not connected yet — see README.', 'डेटाबेस अजून जोडलेला नाही — README पहा.');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return show('denied');
  const { data: me } = await sb.from('profiles').select('role').eq('id', session.user.id).single();
  if (me?.role !== 'admin') { show('denied'); return say('This account is not an admin.', 'हे खाते ॲडमिन नाही.'); }
  show('app');
  $('#who').textContent = session.user.email ?? '';
  myId = session.user.id;
  await refresh();
}

/** Every row, 1,000 at a time: Supabase never returns more than 1,000 in one reply. */
async function every(q: () => any): Promise<{ data: Row[] | null; error: { message: string } | null }> {
  const out: Row[] = [];
  for (;;) {
    const { data, error } = await q().range(out.length, out.length + 999);
    if (error) return { data: null, error };
    out.push(...data);
    if (data.length < 1000) return { data: out, error: null };
  }
}

async function refresh() {
  const [m, p, r, i, s, l] = await Promise.all([
    every(() => sb.from('profiles').select('*').order('id')),
    every(() => sb.from('payments').select('*').order('id', { ascending: false })),
    every(() => sb.from('registrations').select('*').order('id')),
    sb.from('items').select('*').order('kind').order('sort').order('id'),
    sb.from('settings').select('*').single(),
    every(() => sb.from('ledger').select('*').order('id')),
  ]);
  const err = [m, p, r, i, s].find((x) => x.error)?.error;
  if (err) return sayErr(err);
  members = m.data!.sort((a, b) => nat(flat(a), flat(b))); pays = p.data!; regs = r.data!; items = i.data!; set = s.data!;
  ledgerReady = !l.error; ledger = l.data ?? [];   // error = 002-ledger.sql not run yet
  const paths = regs.map((x) => x.photo).filter(Boolean);
  photoUrls = {};
  if (paths.length) {
    const { data } = await sb.storage.from('docs').createSignedUrls(paths, 3600);
    for (const d of data ?? []) if (d.signedUrl && d.path) photoUrls[d.path] = d.signedUrl;
  }
  renderCounts(); renderDash(); renderPays(); renderRegs(); renderItems(); renderSettings(); renderMembers(); renderAccounts();
  $('#updated').innerHTML = bi('Updated ', 'अपडेट ') + new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

const paidIds = () => new Set(pays.filter((x) => x.status === 'verified').map((x) => x.user_id));
/** Donation position per flat (the whole family together; a member without a flat number counts alone): money received, balance due, state. */
function donations() {
  const key = (m?: Row) => (m?.flat_no ? flat(m) : m?.id), fee = Number(set.fee ?? 0), got = new Map<string, number>(), all = new Map<string, number>(), waiting = new Set<string>();
  const add = (t: Map<string, number>, k: string, v: number) => t.set(k, Math.round(((t.get(k) ?? 0) + v) * 100) / 100);
  for (const x of pays) {
    const k = key(byId(x.user_id));
    if (x.status === 'rejected') continue;
    add(all, k, Number(x.amount));
    x.status === 'verified' ? add(got, k, Number(x.amount)) : waiting.add(k);
  }
  const paid = (m?: Row) => got.get(key(m)) ?? 0, due = (m?: Row) => Math.max(0, Math.round((fee - paid(m)) * 100) / 100);
  return { paid, due, pending: (m?: Row) => waiting.has(key(m)), over: (m?: Row) => (all.get(key(m)) ?? 0) > fee,   // over: likely paid twice
    state: (m?: Row) => (!paid(m) ? '' : due(m) ? 'part' : 'verified') as '' | 'part' | 'verified' };
}
/** Distinct flats (wing + flat no.): two family members of one flat count once. */
const flatsOf = (ms: Row[]) => new Set(ms.filter((m) => m?.flat_no).map((m) => flat(m))).size;

const entries = (): Entry[] => [...fromLedger(ledger), ...fromPayments(pays, (id) => { const p = byId(id); return `${flat(p)} ${p?.full_name ?? ''}`.trim(); }, Number(set.fee ?? 0))];
const kpi = (en: string, mr: string, v: string | number, sub = '', c = '') => `<div class="kpi"${c ? ` style="--c:${c}"` : ''}><small>${bi(en, mr)}</small><b>${esc(v)}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;
const barRow = (label: string, v: number, max: number, text: string, c = '') => `<div class="b"><span>${label}</span><b>${text}</b><i style="--w:${max ? Math.max(2, (v / max) * 100) : 0}%${c ? `;--c:${c}` : ''}"></i></div>`;
const MODE: Record<string, [string, string]> = { cash: ['Cash in hand', 'रोख शिल्लक'], upi: ['UPI', 'UPI'], bank: ['Bank', 'बँक'], cheque: ['Cheque', 'चेक'] };

// Red alert on every admin page while UPI payments wait for approval. A light check every minute
// (count only, so forms being edited aren't redrawn) tells the admin when a new one arrives.
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 6e4); return m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
function renderUrgent() {
  const pend = pays.filter((x) => x.status === 'pending'), n = Math.max(pend.length, remotePending), fresh = remotePending > pend.length;
  const onPays = !$<HTMLElement>('[data-panel=payments]').hidden && $<HTMLSelectElement>('#pay-filter').value === 'pending';
  $('#urgent').hidden = !n || (onPays && !fresh);
  document.title = `${n ? `(${n}) ` : ''}Admin — Trilok Utsav`;
  if (!n) return;
  const oldest = pend.at(-1)?.created_at;
  $('#urgent-title').innerHTML = fresh ? bi('New payment received!', 'नवीन पेमेंट आले आहे!') : bi(`${n} payment${n > 1 ? 's' : ''} waiting for approval`, `${n} पेमेंट मंजुरीसाठी बाकी`);
  $('#urgent-sub').innerHTML = fresh ? bi('Tap Check now to load and verify it.', 'लोड करून तपासण्यासाठी "आता तपासा" दाबा.')
    : bi(`${rupees(pend.reduce((t, x) => t + Number(x.amount), 0))} to verify${oldest ? ` · oldest ${ago(oldest)} ago` : ''}`, `${rupees(pend.reduce((t, x) => t + Number(x.amount), 0), 'mr')} तपासणे बाकी${oldest ? ` · सर्वात जुने ${ago(oldest)} पूर्वी` : ''}`);
}
$('#urgent-go').addEventListener('click', async () => {
  if (remotePending > pays.filter((x) => x.status === 'pending').length) await refresh();
  $<HTMLSelectElement>('#pay-filter').value = 'pending'; $<HTMLInputElement>('#pay-q').value = '';
  openTab('payments'); renderPays(); scrollTo({ top: 0 });
});
setInterval(async () => {
  if (document.hidden || $('[data-view=app]').hidden) return;
  const { count } = await sb.from('payments').select('id', { count: 'exact', head: true }).eq('status', 'pending');
  if (count != null && count !== remotePending) { remotePending = count; renderUrgent(); }
}, 60_000);

function renderCounts() {
  const n: Record<string, number> = { payments: pays.filter((x) => x.status === 'pending').length, regs: regs.filter((x) => x.status === 'pending').length };
  document.querySelectorAll<HTMLElement>('[data-count]').forEach((el) => { const v = n[el.dataset.count!]; el.hidden = !v; el.textContent = String(v ?? ''); });
  remotePending = n.payments;
  renderUrgent();
}

function renderDash() {
  const all = entries(), b = book(all, {}), d = donations(), totalFlats = flatsOf(members);
  const paidFlats = flatsOf(members.filter((m) => d.state(m) === 'verified')), partFlats = flatsOf(members.filter((m) => d.state(m) === 'part'));
  const dueTotal = [...new Map(members.filter((m) => m.flat_no).map((m) => [flat(m), d.due(m)])).values()].reduce((a, v) => a + v, 0);
  const pend = pays.filter((x) => x.status === 'pending');
  $('#kpis').innerHTML = [
    kpi('Total collected', 'एकूण जमा', rupees(b.income), bi(`${paidFlats} flats${partFlats ? ` + ${partFlats} part` : ''} + other`, `${paidFlats} फ्लॅट${partFlats ? ` + ${partFlats} अंशतः` : ''} + इतर`), '#12b76a'),
    kpi('Total spent', 'एकूण खर्च', rupees(b.expense), bi(`${ledger.filter((x) => x.kind === 'expense').length} vouchers`, `${ledger.filter((x) => x.kind === 'expense').length} व्हाउचर`), '#e5197a'),
    kpi('Balance', 'शिल्लक', rupees(b.closing), bi('in hand + bank', 'हातात + बँकेत'), '#7209b7'),
    kpi('To check', 'तपासणी बाकी', pend.length, rupees(pend.reduce((a, x) => a + Number(x.amount), 0)), '#f79009'),
    kpi('Sign-ups', 'नावनोंदणी', regs.filter((x) => x.status !== 'rejected').length, bi(`${regs.filter((x) => x.status === 'pending').length} to confirm`, `${regs.filter((x) => x.status === 'pending').length} बाकी`), '#0ba5ec'),
    kpi('Members', 'सभासद', members.length, bi(`${members.filter((x) => !x.flat_no).length} without flat no.`, `${members.filter((x) => !x.flat_no).length} फ्लॅट क्र. नाही`), '#f04438'),
  ].join('');

  // 14-day bars: income vs expense
  const today = istDate(new Date().toISOString()), ins = perDay(all, 'income', today, 14), outs = perDay(all, 'expense', today, 14);
  const max = Math.max(1, ...ins.map((d) => d.amount), ...outs.map((d) => d.amount)), W = 560, H = 200, bw = W / 14;
  const y = (v: number) => H - 20 - (v / max) * (H - 40);
  $('#chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Money in and out, last 14 days">
    ${[0, .5, 1].map((f) => `<line x1="0" x2="${W}" y1="${y(max * f)}" y2="${y(max * f)}"/><text x="2" y="${y(max * f) - 3}">₹${Math.round(max * f).toLocaleString('en-IN')}</text>`).join('')}
    ${ins.map((d, i) => `<rect class="in" x="${i * bw + bw * .18}" y="${y(d.amount)}" width="${bw * .3}" height="${H - 20 - y(d.amount)}" rx="3"><title>${d.date} in ₹${d.amount}</title></rect>
      <rect class="out" x="${i * bw + bw * .52}" y="${y(outs[i].amount)}" width="${bw * .3}" height="${H - 20 - y(outs[i].amount)}" rx="3"><title>${d.date} out ₹${outs[i].amount}</title></rect>
      <text x="${i * bw + bw / 2}" y="${H - 4}" text-anchor="middle">${Number(d.date.slice(8))}</text>`).join('')}
  </svg>`;

  const pct = totalFlats ? Math.round((paidFlats / totalFlats) * 100) : 0;
  $('#goal').innerHTML = `<div class="ring"><div style="--p:${pct}"><b>${pct}%</b></div><p>${`<b>${paidFlats} / ${totalFlats}</b> ` + bi('registered flats have paid in full.', 'नोंदणीकृत फ्लॅटनी पूर्ण देणगी दिली.')}${partFlats ? `<br>${bi(`${partFlats} paid in part`, `${partFlats} फ्लॅटनी अंशतः भरले`)}` : ''}<br><small>${bi('Balance due', 'बाकी रक्कम')} <b>${rupees(dueTotal)}</b></small><br><small class="muted">${bi('Target', 'लक्ष्य')} ${rupees(totalFlats * Number(set.fee ?? 0))}</small></p></div>`;

  const { byMode, byCategory } = summary(all);
  const modeMax = Math.max(1, ...Object.values(byMode).map(Math.abs));
  $('#modes').innerHTML = Object.entries(byMode).map(([k, v]) => barRow(bi(...(MODE[k] ?? [k, k])), Math.abs(v), modeMax, `<span class="${v < 0 ? 'neg' : ''}">${rupees(v)}</span>`, '#7209b7')).join('') || `<p class="muted">—</p>`;
  const exp = Object.entries(byCategory).filter(([, c]) => c.kind === 'expense').sort((a, b) => b[1].amount - a[1].amount);
  $('#by-cat').innerHTML = exp.map(([, c]) => barRow(esc(c.name), c.amount, exp[0][1].amount, rupees(c.amount), '#e5197a')).join('') || `<p class="muted">${bi('No expenses yet — add them in Accounts.', 'अजून खर्च नाही — हिशोब मध्ये जोडा.')}</p>`;
  const kinds = Object.entries(KINDS).map(([k, v]) => [v, regs.filter((x) => x.kind === k && x.status !== 'rejected').length] as const);
  const kMax = Math.max(1, ...kinds.map(([, n]) => n));
  $('#by-kind').innerHTML = kinds.map(([v, n]) => barRow(bi(v.en, v.mr), n, kMax, String(n), '#0ba5ec')).join('');

  const recent = [
    ...pays.map((x) => ({ at: x.created_at as string, html: `${bi('Donation', 'देणगी')} · ${esc(flat(byId(x.user_id)))} <small>${esc(byId(x.user_id)?.full_name)}</small>`, right: `${rupees(x.amount)} ${pill(x.status)}` })),
    ...regs.map((x) => ({ at: x.created_at as string, html: `${bi(KINDS[x.kind].en, KINDS[x.kind].mr)} · ${esc(x.participant)} <small>${esc(flat(byId(x.user_id)))}</small>`, right: pill(x.status) })),
    ...ledger.map((x) => ({ at: x.created_at as string, html: `${x.kind === 'income' ? bi('Receipt', 'जमा') : bi('Expense', 'खर्च')} · ${esc(x.category)} <small>${esc(x.party)}</small>`, right: `<span class="${x.kind === 'expense' ? 'neg' : ''}">${x.kind === 'expense' ? '−' : ''}${rupees(x.amount)}</span>` })),
    ...members.map((x) => ({ at: x.created_at as string, html: `${bi('Joined', 'नोंदणी')} · ${esc(x.full_name || x.email)} <small>${esc(flat(x))}</small>`, right: '' })),
  ].filter((x) => x.at).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  $('#recent').innerHTML = recent.map((x) => `<li><span>${x.html}<small>${day(x.at)}</small></span><span>${x.right}</span></li>`).join('') || `<li class="muted">—</li>`;
}

// Polite Marathi reminder for a member whose flat hasn't paid yet.
const reminder = (m: Row, paid: number, due: number) => `नमस्कार ${m.full_name || ''} 🙏
त्रिलोक उत्सव २०२७ (२६ जानेवारी) साठी फ्लॅट ${flat(m)} ची ${paid ? `उर्वरित देणगी ${rupees(due)} बाकी आहे (${rupees(paid)} मिळाले, धन्यवाद).` : `देणगी ${rupees(due)} अजून बाकी आहे.`}
कृपया येथे UPI ने भरा आणि UTR नोंदवा:
${location.origin}/me/#pay

धन्यवाद,
सांस्कृतिक समिती, त्रिलोक हाइट्स`;

function renderPays() {
  const f = $<HTMLSelectElement>('#pay-filter').value, d = donations();
  if (f === 'unpaid') {
    const q = qv('#pay-q'), rows = members.filter((x) => d.due(x) > 0 && has(q, flat(x), x.full_name, x.email, x.phone));
    $('#pay-table').innerHTML = `<thead><tr><th>${bi('Flat', 'फ्लॅट')}</th><th>${bi('Name', 'नाव')}</th><th>${bi('Phone', 'फोन')}</th><th>${bi('Balance due', 'बाकी रक्कम')}</th><th>${bi('Remind', 'आठवण')}</th></tr></thead><tbody>${rows.map((x) =>
      `<tr><td>${esc(flat(x))}</td><td>${esc(x.full_name || x.email)}</td><td>${x.phone ? `<a href="tel:${esc(x.phone)}">${esc(x.phone)}</a>` : ''}</td><td><b>${rupees(d.due(x))}</b>${d.state(x) ? `<br>${pill('part')} <small>${rupees(d.paid(x))}</small>` : ''}${d.pending(x) ? `<br>${pill('pending')}` : ''}</td>
       <td>${x.phone && !d.pending(x) ? `<a class="btn btn-sm wa" href="${esc(waLink(reminder(x, d.paid(x), d.due(x)), x.phone))}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</td></tr>`).join('') || `<tr><td colspan="5" class="muted">${bi('Everyone has paid. 🎉', 'सर्वांनी देणगी दिली. 🎉')}</td></tr>`}</tbody>`;
  } else {
    const q = qv('#pay-q'), rows = pays.filter((x) => (!f || x.status === f) && has(q, flat(byId(x.user_id)), byId(x.user_id)?.full_name, byId(x.user_id)?.phone, x.utr, x.amount));
    $('#pay-table').innerHTML = `<thead><tr><th>${bi('Flat', 'फ्लॅट')}</th><th>${bi('Name', 'नाव')}</th><th>${bi('Amount', 'रक्कम')}</th><th>UTR</th><th>${bi('When', 'केव्हा')}</th><th>${bi('Status', 'स्थिती')}</th><th></th></tr></thead><tbody>${rows.map((x) => {
      const p = byId(x.user_id);
      return `<tr><td>${esc(flat(p))}</td><td>${esc(p?.full_name)}<br><small class="muted">${esc(p?.phone)}</small></td><td>${rupees(x.amount)}${x.status === 'verified' && d.due(p) ? `<br><small>${bi(`${rupees(d.due(p))} due`, `${rupees(d.due(p))} बाकी`)}</small>` : ''}</td><td>${x.method === 'cash' ? bi('Cash', 'रोख') : esc(x.utr)}</td><td>${day(x.created_at)}</td><td>${pill(x.status === 'verified' && d.due(p) ? 'part' : x.status)}${x.note ? `<br><small>${esc(x.note)}</small>` : ''}${x.status !== 'rejected' && d.over(p) ? `<br><small class="neg">${bi(`Flat total is above ${rupees(set.fee)}`, `फ्लॅटची एकूण रक्कम ${rupees(set.fee)} पेक्षा जास्त`)}</small>` : ''}</td>
        <td>${x.status !== 'verified' ? `<button class="btn btn-sm" data-pay="verified" data-id="${x.id}">${bi('Verify', 'निश्चित')}</button>` : ''}${x.status !== 'rejected' ? `<button class="btn btn-sm" data-pay="amount" data-id="${x.id}">${x.status === 'pending' ? bi('Part paid', 'अंशतः') : bi('Correct amount', 'रक्कम बदला')}</button>` : ''}${x.status !== 'rejected' ? `<button class="btn btn-sm btn-danger" data-pay="rejected" data-id="${x.id}">${bi('Reject', 'नाकारा')}</button>` : ''}</td></tr>`;
    }).join('') || `<tr><td colspan="7" class="muted">${bi('Nothing here.', 'काही नाही.')}</td></tr>`}</tbody>`;
  }
  const cash = $<HTMLSelectElement>('#cash-member'), picked = cash.value;   // typing in the search box must not change who the cash is for
  cash.innerHTML = `<option value="">Choose / निवडा</option>` + members.map((x) => `<option value="${x.id}">${esc(flat(x))} — ${esc(x.full_name || x.email)}</option>`).join('');
  cash.value = members.some((x) => x.id === picked) ? picked : '';
  $<HTMLInputElement>('#cash-form [name=amount]').value ||= String(Number(set.fee ?? 1100));
}
$('#pay-filter').addEventListener('change', () => { renderPays(); renderUrgent(); });
$('#pay-q').addEventListener('input', renderPays);
$('#pay-table').addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-pay]');
  if (!b) return;
  if (b.dataset.pay === 'amount') {   // money really received differs from the entry: save that amount as verified
    const x = pays.find((y) => String(y.id) === b.dataset.id)!, typed = prompt(`Amount received from ${flat(byId(x.user_id))} (₹) / प्रत्यक्ष मिळालेली रक्कम:`, String(Number(x.amount)));
    if (typed === null) return;
    const amount = Number(digits(typed).replace(/[₹,\s]/g, '')), m = byId(x.user_id);
    if (!(amount > 0) || Math.round(amount * 100) !== Number((amount * 100).toFixed(6))) return say('Enter a correct amount, e.g. 500.', 'योग्य रक्कम टाका, उदा. 500.');
    const room = Number(set.fee) - donations().paid(m) + (x.status === 'verified' ? Number(x.amount) : 0);   // what the flat owed before this payment
    if (amount > room && !confirm(`${rupees(amount)} is more than flat ${flat(m)} has to pay (${rupees(Math.max(0, room))}). Save anyway?\n\n${rupees(amount)} ही रक्कम बाकीपेक्षा जास्त आहे. तरीही जतन करायची?`)) return;
    const { error } = await sb.from('payments').update({ amount, status: 'verified', note: null, verified_at: x.verified_at ?? new Date().toISOString() }).eq('id', x.id);
    return error ? sayErr(error) : refresh();
  }
  const status = b.dataset.pay!;
  let note: string | null = null;
  if (status === 'rejected') { note = prompt('Reason (shown to the member) / कारण:', 'Payment not found'); if (note === null) return; }
  const { error } = await sb.from('payments').update({ status, note, verified_at: status === 'verified' ? new Date().toISOString() : null }).eq('id', b.dataset.id!);
  if (error?.message.includes('payments_utr')) return say('Another payment already uses this transaction ID (UTR), so this one cannot be verified.', 'हा ट्रान्झॅक्शन आयडी (UTR) दुसऱ्या पेमेंटमध्ये वापरला आहे, त्यामुळे हे निश्चित करता येत नाही.');
  error ? sayErr(error) : refresh();
});
const cashForm = $<HTMLFormElement>('#cash-form');
cashForm.addEventListener('submit', busy(cashForm, async () => {
  const fd = new FormData(cashForm), who = String(fd.get('user_id')), amt = Number(fd.get('amount')), upi = fd.get('method') === 'upi', utr = upi ? normalizeUtr(String(fd.get('utr'))) : null;
  if (upi && !utr) return say('Enter the full 12-digit transaction ID (UTR) of the UPI payment.', 'UPI पेमेंटचा पूर्ण १२ अंकी ट्रान्झॅक्शन आयडी (UTR) टाका.');
  const m = byId(who), d = donations();
  if (d.pending(m) && !confirm(`Flat ${flat(m)} has a UPI payment waiting for check. Add this ${upi ? 'UPI payment' : 'cash'} as well?\n\nया फ्लॅटचे UPI पेमेंट तपासणीसाठी बाकी आहे. तरीही ही ${upi ? 'UPI' : 'रोख'} देणगी नोंदवायची?`)) return;
  if (amt > d.due(m) && !confirm(`Flat ${flat(m)} has only ${rupees(d.due(m))} due. Record ${rupees(amt)} anyway?\n\nया फ्लॅटची बाकी फक्त ${rupees(d.due(m))} आहे. तरीही ${rupees(amt)} नोंदवायचे?`)) return;
  const { error } = await sb.from('payments').insert({ user_id: who, amount: amt, method: upi ? 'upi' : 'cash', utr, status: 'verified', verified_at: new Date().toISOString() });
  if (error?.message.includes('payments_utr')) return say('This UTR is already in the list. Search for it above; if it is waiting for check, press Verify there.', 'हा UTR आधीच यादीत आहे. वर शोधा; तपासणी बाकी असेल तर तिथे "निश्चित" दाबा.');
  if (error) return sayErr(error);
  cashForm.reset(); cashMethod();
  say('Donation saved.', 'देणगी जतन झाली.', true);
  await refresh();
}));
const cashMethod = () => { const upi = $<HTMLSelectElement>('#cash-method').value === 'upi'; $('#cash-utr').hidden = $('#cash-utr-hint').hidden = !upi; $<HTMLInputElement>('#cash-form [name=utr]').required = upi; };
$('#cash-method').addEventListener('change', cashMethod);
// picking a member fills in what the flat still owes
$('#cash-member').addEventListener('change', () => { const m = byId($<HTMLSelectElement>('#cash-member').value); if (m) $<HTMLInputElement>('#cash-form [name=amount]').value = String(donations().due(m) || Number(set.fee)); });
$('#pay-csv').addEventListener('click', () => {
  const d = donations(), seen = new Set<string>();
  download('trilok-donations.csv', [['Flat', 'Name', 'Phone', 'Email', 'Paid', 'Amount', 'Method', 'UTR', 'Status', 'Balance due'],
    // one line per payment, so Amount adds up to the ledger; Balance due only on a flat's first line, so it adds up too
    ...members.flatMap((m) => { const xs = pays.filter((y) => y.user_id === m.id && y.status !== 'rejected'); return (xs.length ? xs : [null]).map((x) => { const k = m.flat_no ? flat(m) : m.id, first = !seen.has(k); seen.add(k); return [flat(m), m.full_name, m.phone, m.email, d.state(m) === 'verified' ? 'Yes' : d.state(m) ? 'Part' : 'No', x?.amount ?? '', x?.method ?? '', x?.utr ?? '', x?.status ?? '', first ? d.due(m) : '']; }); })]);
});

// Sign-ups: pick one event (or all, grouped event by event), filter by status, sort.
const nat = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });   // A-2 before A-10
function regRows() {
  const f = $<HTMLSelectElement>('#reg-filter').value, st = $<HTMLSelectElement>('#reg-status').value, by = $<HTMLSelectElement>('#reg-sort').value, q = qv('#reg-q');
  const cmp = (a: Row, b: Row) => by === 'name' ? nat(a.participant, b.participant)
    : by === 'new' ? b.created_at.localeCompare(a.created_at) : by === 'old' ? a.created_at.localeCompare(b.created_at)
    : nat(flat(byId(a.user_id)), flat(byId(b.user_id))) || nat(a.participant, b.participant);
  const order = Object.keys(KINDS);
  return regs.filter((x) => (!f || x.kind === f) && (!st || x.status === st) && has(q, x.participant, x.details, flat(byId(x.user_id)), byId(x.user_id)?.full_name))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || cmp(a, b));
}
function renderRegs() {
  // event dropdown shows how many (not rejected) entries each event has
  const live = regs.filter((x) => x.status !== 'rejected');
  $<HTMLSelectElement>('#reg-filter').querySelectorAll('option').forEach((o) => {
    const k = KINDS[o.value], n = o.value ? live.filter((x) => x.kind === o.value).length : live.length;
    o.textContent = `${k ? `${k.en} / ${k.mr}` : 'All events / सर्व'} (${n})`;
  });
  const rows = regRows(), groups = Object.keys(KINDS).filter((k) => rows.some((x) => x.kind === k));
  $('#reg-table').innerHTML = `<thead><tr><th>#</th><th>${bi('Participant', 'सहभागी')}</th><th>${bi('Details', 'तपशील')}</th><th>${bi('Flat / by', 'फ्लॅट / नोंदणी')}</th><th>${bi('Status', 'स्थिती')}</th><th></th></tr></thead><tbody>${groups.map((k) => {
    const list = rows.filter((x) => x.kind === k);
    return `<tr class="grp"><th colspan="6">${bi(KINDS[k].en, KINDS[k].mr)} <span class="count">${list.length}</span></th></tr>` + list.map((x, i) => {
      const p = byId(x.user_id);
      return `<tr><td class="muted">${i + 1}</td><td><b>${esc(x.participant)}</b><br><small class="muted">${day(x.created_at)}</small></td><td>${esc(x.details)}${x.photo ? `<br>${photoUrls[x.photo] ? `<a class="btn btn-sm" href="${esc(photoUrls[x.photo])}" target="_blank" rel="noopener">${bi('View photo', 'फोटो पहा')}</a>` : `<small class="muted">${bi('Photo (refresh to view)', 'फोटो (पाहण्यासाठी रिफ्रेश करा)')}</small>`}` : ''}</td><td>${esc(flat(p))}<br><small class="muted">${esc(p?.full_name)} ${esc(p?.phone)}</small></td><td>${pill(x.status)}</td>
      <td>${x.status !== 'approved' ? `<button class="btn btn-sm" data-reg="approved" data-id="${x.id}">${bi('Confirm', 'निश्चित')}</button>` : ''}${x.status !== 'rejected' ? `<button class="btn btn-sm btn-danger" data-reg="rejected" data-id="${x.id}">${bi('Reject', 'नाकारा')}</button>` : ''}</td></tr>`;
    }).join('');
  }).join('') || `<tr><td colspan="6" class="muted">${bi('No sign-ups here.', 'येथे नावनोंदणी नाही.')}</td></tr>`}</tbody>`;
}
$('#reg-filter').addEventListener('change', renderRegs);
$('#reg-q').addEventListener('input', renderRegs);
$('#reg-status').addEventListener('change', renderRegs);
$('#reg-sort').addEventListener('change', renderRegs);
$('#reg-table').addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-reg]');
  if (!b) return;
  const { error } = await sb.from('registrations').update({ status: b.dataset.reg }).eq('id', b.dataset.id!);
  error ? sayErr(error) : refresh();
});
$('#reg-csv').addEventListener('click', () => download(`trilok-signups${$<HTMLSelectElement>('#reg-filter').value ? '-' + $<HTMLSelectElement>('#reg-filter').value : ''}.csv`, [['Type', 'Participant', 'Details', 'Photo', 'Flat', 'Registered by', 'Phone', 'Status'],
  ...regRows().map((x) => { const p = byId(x.user_id); return [KINDS[x.kind].en, x.participant, x.details, x.photo ? 'Yes' : '', flat(p), p?.full_name, p?.phone, x.status]; })]));

const KIND_NAMES: Record<string, [string, string]> = { schedule: ['Schedule', 'कार्यक्रम'], game: ['Games', 'खेळ'], rule: ['Rules', 'नियम'], notice: ['Notices', 'सूचना'] };
function renderItems() {
  $('#item-list').innerHTML = Object.entries(KIND_NAMES).map(([k, [en, mr]]) => `<h4>${bi(en, mr)}</h4>${items.filter((x) => x.kind === k).map((x) =>
    `<div class="it"><span class="pill">${esc(x.sort)}</span>${x.at_time ? `<b>${esc(x.at_time)}</b>` : ''}<div>${esc(x.title_en)}<br><span class="muted">${esc(x.title_mr)}</span></div>
     <button class="btn btn-sm" data-edit="${x.id}">${bi('Edit', 'बदला')}</button><button class="btn btn-sm btn-danger" data-delitem="${x.id}">${bi('Delete', 'हटवा')}</button></div>`).join('') || `<p class="muted">—</p>`}`).join('');
}
const itemForm = $<HTMLFormElement>('#item-form');
$('#item-list').addEventListener('click', async (e) => {
  const t = e.target as HTMLElement;
  const ed = t.closest<HTMLElement>('[data-edit]')?.dataset.edit, del = t.closest<HTMLElement>('[data-delitem]')?.dataset.delitem;
  if (ed) {
    const x = items.find((i) => String(i.id) === ed)!;
    for (const k of ['id', 'kind', 'at_time', 'sort', 'title_en', 'title_mr', 'body_en', 'body_mr']) (itemForm.elements.namedItem(k) as HTMLInputElement).value = x[k] ?? '';
    $('#item-head').innerHTML = bi('Edit item', 'बदल करा');
    itemForm.scrollIntoView({ behavior: 'smooth' });
  }
  if (del && confirm('Delete this item? / हे हटवायचे?')) {
    const { error } = await sb.from('items').delete().eq('id', del);
    error ? sayErr(error) : refresh();
  }
});
itemForm.addEventListener('reset', () => { $('#item-head').innerHTML = bi('Add item', 'नवीन जोडा'); (itemForm.elements.namedItem('id') as HTMLInputElement).value = ''; });
itemForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(itemForm)) as Record<string, string>;
  const row = { kind: fd.kind, at_time: fd.at_time.trim() || null, sort: Number(fd.sort) || 0, title_en: fd.title_en.trim(), title_mr: fd.title_mr.trim(), body_en: fd.body_en.trim(), body_mr: fd.body_mr.trim() };
  const { error } = fd.id ? await sb.from('items').update(row).eq('id', fd.id) : await sb.from('items').insert(row);
  if (error) return sayErr(error);
  itemForm.reset();
  say('Saved — it is live on the home page.', 'जतन झाले — होम पेजवर दिसत आहे.', true);
  refresh();
});

const setForm = $<HTMLFormElement>('#set-form');
const toIst = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T');
function renderSettings() {
  for (const k of ['reg_deadline', 'fee', 'upi_vpa', 'payee_name', 'venue_en', 'venue_mr', 'theme_en', 'theme_mr', 'contact', 'gallery_url']) (setForm.elements.namedItem(k) as HTMLInputElement).value = set[k] ?? '';
  (setForm.elements.namedItem('event_at') as HTMLInputElement).value = toIst(set.event_at);
  { const q = $<HTMLImageElement>('#qr'); q.src = set.qr_url || PAY_DEFAULT.qr; q.hidden = false; }
}
setForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(setForm)) as Record<string, string>;
  const gallery = fd.gallery_url.trim();
  if (gallery && !/^https:\/\/\S+$/.test(gallery)) return say('Gallery link must start with https://', 'गॅलरी लिंक https:// ने सुरू व्हायला हवी');
  const hasGallery = 'gallery_url' in set;   // column added by docs/migrations/005-gallery.sql
  if (gallery && !hasGallery) return say('Run docs/migrations/005-gallery.sql in Supabase first.', 'आधी Supabase मध्ये 005-gallery.sql चालवा.');
  delete fd.gallery_url;
  const { error } = await sb.from('settings').update({
    ...fd, event_at: new Date(`${fd.event_at}:00+05:30`).toISOString(), fee: Number(fd.fee), upi_vpa: fd.upi_vpa.trim() || null, contact: fd.contact.trim() || null, ...(hasGallery && { gallery_url: gallery || null }),
  }).eq('id', 1);
  if (error) return sayErr(error);
  say('Settings saved.', 'सेटिंग्ज जतन झाल्या.', true);
  refresh();
});
$<HTMLInputElement>('#qr-file').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (!file.type.startsWith('image/') || file.size > 5e6) return say('Choose an image under 5 MB.', '५ MB पेक्षा लहान फोटो निवडा.');
  const path = `qr-${Date.now()}.${file.name.split('.').pop()}`;
  const up = await sb.storage.from('public').upload(path, file, { contentType: file.type });
  if (up.error) return sayErr(up.error);
  const url = sb.storage.from('public').getPublicUrl(path).data.publicUrl;
  const { error } = await sb.from('settings').update({ qr_url: url }).eq('id', 1);
  if (error) return sayErr(error);
  say('QR updated.', 'QR अपडेट झाला.', true);
  refresh();
});

function renderMembers() {
  const d = donations();
  $('#mem-table').innerHTML = `<thead><tr><th>${bi('Flat', 'फ्लॅट')}</th><th>${bi('Name', 'नाव')}</th><th>${bi('Contact', 'संपर्क')}</th><th>${bi('Donation', 'देणगी')}</th><th>${bi('Role', 'भूमिका')}</th></tr></thead><tbody>${members.filter((m) => has(qv('#mem-q'), flat(m), m.full_name, m.email, m.phone)).map((m) =>
    `<tr><td>${esc(flat(m))}</td><td>${esc(m.full_name)}</td><td>${esc(m.phone)}<br><small class="muted">${esc(m.email)}</small></td><td>${d.state(m) ? pill(d.state(m)) : '—'}${d.state(m) === 'part' ? `<br><small>${rupees(d.paid(m))} / ${rupees(set.fee)}</small>` : ''}</td>
     <td><button class="btn btn-sm" data-role="${m.role === 'admin' ? 'member' : 'admin'}" data-id="${m.id}">${m.role === 'admin' ? bi('Admin ✓ — remove', 'ॲडमिन ✓ — काढा') : bi('Make admin', 'ॲडमिन करा')}</button>
       ${m.id === myId || m.role === 'admin' ? '' : `<button class="btn btn-sm btn-danger" data-delmem="${m.id}">${bi('Delete', 'हटवा')}</button>`}</td></tr>`).join('')
       || `<tr><td colspan="5" class="muted">${bi('No members match.', 'सभासद सापडले नाहीत.')}</td></tr>`}</tbody>`;
}
$('#mem-q').addEventListener('input', renderMembers);
$('#mem-table').addEventListener('click', async (e) => {
  const d = (e.target as HTMLElement).closest<HTMLElement>('[data-delmem]');
  if (d) {
    const m = byId(d.dataset.delmem!)!, n = regs.filter((x) => x.user_id === m.id).length;
    if (paidIds().has(m.id)) return say(`${m.full_name || m.email} has a verified donation, so they stay in the accounts. Reject that payment first if it was a mistake.`, `${m.full_name || m.email} यांची देणगी निश्चित आहे, त्यामुळे हिशोबात राहतील. चूक असल्यास आधी ती देणगी नाकारा.`);
    if (!confirm(`Delete ${m.full_name || m.email} (${flat(m) || 'no flat'})?\n\nThis removes their login, profile, ${n} sign-up(s) and any unpaid payment entry. It cannot be undone; they can sign in again later as a new member.\n\nहे सभासद कायमचे हटवायचे?`)) return;
    d.setAttribute('disabled', '');
    const { error } = await sb.rpc('delete_member', { uid: m.id });
    if (error) { d.removeAttribute('disabled'); return say(error.message.includes('delete_member') ? 'Run docs/migrations/003-delete-member.sql in Supabase first.' : error.message, error.message.includes('delete_member') ? 'आधी Supabase मध्ये docs/migrations/003-delete-member.sql चालवा.' : error.message); }
    say(`${m.full_name || m.email} deleted.`, `${m.full_name || m.email} हटवले.`, true);
    return refresh();
  }
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-role]');
  if (b?.dataset.id === myId) return say('You cannot remove your own admin access. Ask another admin.', 'स्वतःचा ॲडमिन अधिकार काढता येत नाही. दुसऱ्या ॲडमिनला सांगा.');
  if (!b || !confirm('Change this member\'s role? / भूमिका बदलायची?')) return;
  const { error } = await sb.from('profiles').update({ role: b.dataset.role }).eq('id', b.dataset.id!);
  error ? sayErr(error) : refresh();
});

// ───────────── Accounts book ─────────────
const vf = $<HTMLFormElement>('#voucher-form');
const vEl = (n: string) => vf.elements.namedItem(n) as HTMLInputElement;
const vKind = () => (vf.querySelector<HTMLInputElement>('[name=kind]:checked')!.value as 'income' | 'expense');
const headsUsed = () => [...new Set([...CATEGORIES.income, ...CATEGORIES.expense, ...ledger.map((x) => x.category as string)])];
const fillCats = () => { $('#v-cats').innerHTML = CATEGORIES[vKind()].filter((c) => c !== CATEGORIES.income[0]).map((c) => `<option value="${esc(c)}">`).join(''); };
vf.querySelectorAll('[name=kind]').forEach((r) => r.addEventListener('change', fillCats));
const resetVoucher = () => { setTimeout(() => { vEl('id').value = ''; vEl('on_date').value = istDate(new Date().toISOString()); $('#v-head').innerHTML = bi('New voucher', 'नवीन व्हाउचर'); fillCats(); }); };
vf.addEventListener('reset', resetVoucher);
resetVoucher();
vf.addEventListener('submit', busy(vf, async () => {
  if (!ledgerReady) return say('Run docs/migrations/002-ledger.sql in Supabase first.', 'आधी Supabase मध्ये docs/migrations/002-ledger.sql चालवा.');
  const fd = Object.fromEntries(new FormData(vf)) as Record<string, string>;
  const row = { kind: fd.kind, on_date: fd.on_date, category: cleanHead(fd.category, headsUsed()), party: fd.party.trim() || null, mode: fd.mode, amount: Number(fd.amount), ref: fd.ref.trim() || null, note: fd.note.trim() || null };
  if (row.category === DONATION) return say('Flat donations are added by themselves from the Donations page. Record cash there, or it will be counted twice.', 'फ्लॅटची देणगी "देणगी" पानावरून आपोआप येते. रोख तिथेच नोंदवा, नाहीतर दोनदा मोजली जाईल.');
  const slips = voucherSlips({ date: row.on_date, kind: row.kind as 'income' | 'expense', amount: row.amount, party: row.party ?? '', mode: row.mode }, entries().filter((x) => x.key !== `l${fd.id}`), istDate(new Date().toISOString()));
  if (slips.length && !confirm(`${slips.map((s) => s.join('\n')).join('\n\n')}\n\nSave anyway? / तरीही जतन करायचे?`)) return;
  const { error } = fd.id ? await sb.from('ledger').update(row).eq('id', fd.id) : await sb.from('ledger').insert(row);
  if (error) return sayErr(error);
  vf.reset();
  say('Voucher saved.', 'व्हाउचर जतन झाले.', true);
  await refresh();
}));

const filt = () => ({ q: $<HTMLInputElement>('#f-q').value, from: $<HTMLInputElement>('#f-from').value, to: $<HTMLInputElement>('#f-to').value,
  kind: $<HTMLSelectElement>('#f-kind').value, category: $<HTMLSelectElement>('#f-cat').value, mode: $<HTMLSelectElement>('#f-mode').value });
['#f-q', '#f-from', '#f-to', '#f-kind', '#f-cat', '#f-mode'].forEach((id) => $(id).addEventListener('input', renderAccounts));
$('#f-clear').addEventListener('click', () => { ['#f-q', '#f-from', '#f-to', '#f-kind', '#f-cat', '#f-mode'].forEach((id) => ($<HTMLInputElement>(id).value = '')); renderAccounts(); });
const dmy = (d: string) => d.split('-').reverse().join('-');
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function renderAccounts() {
  $('#ledger-missing').hidden = ledgerReady;
  // Head filter: ready-made heads + any custom ones used; keep the current choice
  const sel = $<HTMLSelectElement>('#f-cat'), cur = sel.value;
  const cats = headsUsed();
  sel.innerHTML = `<option value="">All / सर्व</option>` + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  sel.value = cur;
  const all = entries(), b = book(all, filt()), { byMode, byCategory } = summary(all), whole = book(all, {});
  $('#acc-sum').innerHTML = [
    kpi('Receipts', 'एकूण जमा', rupees(whole.income), '', '#12b76a'), kpi('Payments', 'एकूण खर्च', rupees(whole.expense), '', '#e5197a'),
    kpi('Closing balance', 'अंतिम शिल्लक', rupees(whole.closing), '', '#7209b7'),
    kpi('Cash in hand', 'रोख शिल्लक', rupees(byMode.cash ?? 0), '', '#f79009'),
    kpi('UPI + Bank', 'UPI + बँक', rupees((byMode.upi ?? 0) + (byMode.bank ?? 0) + (byMode.cheque ?? 0)), '', '#0ba5ec'),
  ].join('');
  const f = filt();
  $('#book-table').innerHTML = `<thead><tr><th>${bi('Date', 'दिनांक')}</th><th>${bi('Particulars', 'तपशील')}</th><th>${bi('Mode / ref', 'पद्धत / संदर्भ')}</th><th class="num">${bi('Receipt (Cr)', 'जमा')}</th><th class="num">${bi('Payment (Dr)', 'खर्च')}</th><th class="num">${bi('Balance', 'शिल्लक')}</th><th></th></tr></thead><tbody>
    ${f.from ? `<tr class="op"><td>${dmy(f.from)}</td><td colspan="4">${bi('Opening balance', 'आरंभीची शिल्लक')}</td><td class="num">${money(b.opening)}</td><td></td></tr>` : ''}
    ${b.rows.map((e) => `<tr><td>${dmy(e.date)}</td><td><b>${esc(e.party || '—')}</b><br><small class="muted">${esc(e.category)}${e.note ? ' · ' + esc(e.note) : ''}</small></td>
      <td>${esc(e.mode.toUpperCase())}<br><small class="muted">${esc(e.ref)}</small></td>
      <td class="num cr">${e.kind === 'income' ? money(e.amount) : ''}</td><td class="num dr">${e.kind === 'expense' ? money(e.amount) : ''}</td>
      <td class="num ${e.balance < 0 ? 'neg' : ''}">${money(e.balance)}</td>
      <td>${e.auto ? `<span class="pill auto" title="From Donations">${bi('Donation', 'देणगी')}</span>` : `<button class="btn btn-sm" data-vedit="${e.id}">${bi('Edit', 'बदला')}</button><button class="btn btn-sm btn-danger" data-vdel="${e.id}">${bi('Delete', 'हटवा')}</button>`}</td></tr>`).join('')
      || `<tr><td colspan="7" class="muted">${bi('No entries match.', 'काही नोंदी सापडल्या नाहीत.')}</td></tr>`}
    <tr class="sum"><td colspan="3">${bi(`Total (${b.rows.length} entries)`, `एकूण (${b.rows.length} नोंदी)`)}</td><td class="num cr">${money(b.income)}</td><td class="num dr">${money(b.expense)}</td><td class="num">${money(b.closing)}</td><td>${bi('Closing', 'अंतिम')}</td></tr>
  </tbody>`;
  const heads = Object.entries(byCategory).sort((a, b) => a[1].kind.localeCompare(b[1].kind) || b[1].amount - a[1].amount);
  $('#heads-table').innerHTML = `<thead><tr><th>${bi('Head', 'खाते')}</th><th>${bi('Type', 'प्रकार')}</th><th class="num">${bi('Entries', 'नोंदी')}</th><th class="num">${bi('Receipts', 'जमा')}</th><th class="num">${bi('Payments', 'खर्च')}</th></tr></thead><tbody>
    ${heads.map(([, c]) => `<tr><td><a href="#accounts" data-head="${esc(c.name)}" data-hkind="${c.kind}">${esc(c.name)}</a></td><td>${c.kind === 'income' ? bi('Income', 'उत्पन्न') : bi('Expense', 'खर्च')}</td><td class="num">${c.count}</td><td class="num">${c.kind === 'income' ? money(c.amount) : ''}</td><td class="num">${c.kind === 'expense' ? money(c.amount) : ''}</td></tr>`).join('')}
    <tr class="sum"><td colspan="3">${bi('Total', 'एकूण')}</td><td class="num">${money(whole.income)}</td><td class="num">${money(whole.expense)}</td></tr></tbody>`;
}
$('#heads-table').addEventListener('click', (e) => {
  const h = (e.target as HTMLElement).closest<HTMLElement>('[data-head]')?.dataset;
  if (!h) return;
  e.preventDefault();
  $<HTMLSelectElement>('#f-cat').value = h.head!; $<HTMLSelectElement>('#f-kind').value = h.hkind!; renderAccounts(); $('#book-table').scrollIntoView({ behavior: 'smooth' });
});
$('#book-table').addEventListener('click', async (e) => {
  const t = e.target as HTMLElement, ed = t.closest<HTMLElement>('[data-vedit]')?.dataset.vedit, del = t.closest<HTMLElement>('[data-vdel]')?.dataset.vdel;
  if (ed) {
    const x = ledger.find((r) => String(r.id) === ed)!;
    vf.querySelector<HTMLInputElement>(`[name=kind][value=${x.kind}]`)!.checked = true; fillCats();
    for (const k of ['id', 'on_date', 'category', 'party', 'mode', 'amount', 'ref', 'note']) vEl(k).value = x[k] ?? '';
    $('#v-head').innerHTML = bi(`Edit voucher #${x.id}`, `व्हाउचर #${x.id} बदला`);
    vf.scrollIntoView({ behavior: 'smooth' });
  }
  if (del && confirm('Delete this voucher? / हे व्हाउचर हटवायचे?')) {
    const { error } = await sb.from('ledger').delete().eq('id', del);
    if (error) return sayErr(error);
    if (vEl('id').value === del) vf.reset();   // it was open for editing
    refresh();
  }
});
$('#book-csv').addEventListener('click', () => {
  const b = book(entries(), filt());
  download(`trilok-ledger-${istDate(new Date().toISOString())}.csv`, [['Date', 'Party', 'Head', 'Mode', 'Ref', 'Note', 'Receipt', 'Payment', 'Balance'],
    ...(filt().from ? [[filt().from, 'Opening balance', '', '', '', '', '', '', b.opening]] : []),
    ...b.rows.map((e) => [e.date, e.party, e.category, e.mode, e.ref, e.note, e.kind === 'income' ? e.amount : '', e.kind === 'expense' ? e.amount : '', e.balance]),
    ['', 'Total', '', '', '', '', b.income, b.expense, b.closing]]);
});
$('#book-print').addEventListener('click', () => print());

load();
