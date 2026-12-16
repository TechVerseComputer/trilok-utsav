// Admin panel. Every write is allowed only for profiles.role = 'admin' (RLS in docs/schema.sql), so hiding this page isn't the security.
import { sb, configured, signIn } from '../lib/supabase';
import { bi, esc, rupees, toCsv, KINDS, STATUS } from '../lib/util';

type Row = Record<string, any>;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const say = (en: string, mr = en, good = false) => { const a = $('#alert'); a.innerHTML = bi(en, mr); a.className = good ? 'alert ok' : 'alert'; a.hidden = false; };
const sayErr = (e: { message: string }) => say(e.message);
const show = (v: string) => document.querySelectorAll<HTMLElement>('[data-view]').forEach((el) => (el.hidden = el.dataset.view !== v));
const pill = (s: string) => `<span class="pill ${s}">${bi(...(STATUS[s] ?? [s, s]))}</span>`;
const flat = (p?: Row) => (p ? `${p.wing ? p.wing + '-' : ''}${p.flat_no ?? '?'}` : '');
const day = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const download = (name: string, rows: (string | number | null)[][]) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};

let members: Row[] = [], pays: Row[] = [], regs: Row[] = [], items: Row[] = [], set: Row = {};
const byId = (id: string) => members.find((m) => m.id === id);

$('#google').addEventListener('click', () => signIn('/admin/'));
document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  document.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
}));

async function load() {
  if (!configured) return say('Database not connected yet — see README.', 'डेटाबेस अजून जोडलेला नाही — README पहा.');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return show('denied');
  const { data: me } = await sb.from('profiles').select('role').eq('id', session.user.id).single();
  if (me?.role !== 'admin') { show('denied'); return say('This account is not an admin.', 'हे खाते ॲडमिन नाही.'); }
  show('app');
  await refresh();
}

async function refresh() {
  const [m, p, r, i, s] = await Promise.all([
    sb.from('profiles').select('*').order('wing').order('flat_no'),
    sb.from('payments').select('*').order('id', { ascending: false }),
    sb.from('registrations').select('*').order('kind').order('id'),
    sb.from('items').select('*').order('kind').order('sort').order('id'),
    sb.from('settings').select('*').single(),
  ]);
  const err = [m, p, r, i, s].find((x) => x.error)?.error;
  if (err) return sayErr(err);
  members = m.data!; pays = p.data!; regs = r.data!; items = i.data!; set = s.data!;
  renderStats(); renderPays(); renderRegs(); renderItems(); renderSettings(); renderMembers();
}

const paidIds = () => new Set(pays.filter((x) => x.status === 'verified').map((x) => x.user_id));

function renderStats() {
  const ok = pays.filter((x) => x.status === 'verified');
  const flats = new Set(ok.map((x) => flat(byId(x.user_id)))).size;
  const total = ok.reduce((a, x) => a + Number(x.amount), 0);
  const cards: [string, string, string | number][] = [
    ['Collected', 'जमा', rupees(total)], ['Flats paid', 'फ्लॅट भरले', flats],
    ['To check', 'तपासणी बाकी', pays.filter((x) => x.status === 'pending').length],
    ['Sign-ups', 'नावनोंदणी', regs.filter((x) => x.status !== 'rejected').length], ['Members', 'सभासद', members.length],
  ];
  $('#stats').innerHTML = cards.map(([en, mr, v]) => `<div><b>${esc(v)}</b>${bi(en, mr)}</div>`).join('');
}

function renderPays() {
  const f = $<HTMLSelectElement>('#pay-filter').value;
  if (f === 'unpaid') {
    const paid = paidIds(), pend = new Set(pays.filter((x) => x.status === 'pending').map((x) => x.user_id));
    const rows = members.filter((x) => !paid.has(x.id));
    $('#pay-table').innerHTML = `<thead><tr><th>${bi('Flat', 'फ्लॅट')}</th><th>${bi('Name', 'नाव')}</th><th>${bi('Phone', 'फोन')}</th><th></th></tr></thead><tbody>${rows.map((x) =>
      `<tr><td>${esc(flat(x))}</td><td>${esc(x.full_name || x.email)}</td><td>${x.phone ? `<a href="tel:${esc(x.phone)}">${esc(x.phone)}</a>` : ''}</td><td>${pend.has(x.id) ? pill('pending') : ''}</td></tr>`).join('')}</tbody>`;
  } else {
    const rows = pays.filter((x) => !f || x.status === f);
    $('#pay-table').innerHTML = `<thead><tr><th>${bi('Flat', 'फ्लॅट')}</th><th>${bi('Name', 'नाव')}</th><th>${bi('Amount', 'रक्कम')}</th><th>UTR</th><th>${bi('When', 'केव्हा')}</th><th>${bi('Status', 'स्थिती')}</th><th></th></tr></thead><tbody>${rows.map((x) => {
      const p = byId(x.user_id);
      return `<tr><td>${esc(flat(p))}</td><td>${esc(p?.full_name)}<br><small class="muted">${esc(p?.phone)}</small></td><td>${rupees(x.amount)}</td><td>${x.method === 'cash' ? bi('Cash', 'रोख') : esc(x.utr)}</td><td>${day(x.created_at)}</td><td>${pill(x.status)}${x.note ? `<br><small>${esc(x.note)}</small>` : ''}</td>
        <td>${x.status !== 'verified' ? `<button class="btn btn-sm" data-pay="verified" data-id="${x.id}">${bi('Verify', 'निश्चित')}</button>` : ''}${x.status !== 'rejected' ? `<button class="btn btn-sm btn-danger" data-pay="rejected" data-id="${x.id}">${bi('Reject', 'नाकारा')}</button>` : ''}</td></tr>`;
    }).join('') || `<tr><td colspan="7" class="muted">${bi('Nothing here.', 'काही नाही.')}</td></tr>`}</tbody>`;
  }
  $('#cash-member').innerHTML = members.map((x) => `<option value="${x.id}">${esc(flat(x))} — ${esc(x.full_name || x.email)}</option>`).join('');
  $<HTMLInputElement>('[name=amount]').value ||= String(Number(set.fee ?? 1100));
}
$('#pay-filter').addEventListener('change', renderPays);
$('#pay-table').addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-pay]');
  if (!b) return;
  const status = b.dataset.pay!;
  let note: string | null = null;
  if (status === 'rejected') { note = prompt('Reason (shown to the member) / कारण:', 'Payment not found'); if (note === null) return; }
  const { error } = await sb.from('payments').update({ status, note, verified_at: status === 'verified' ? new Date().toISOString() : null }).eq('id', b.dataset.id!);
  error ? sayErr(error) : refresh();
});
$('#cash-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target as HTMLFormElement);
  const { error } = await sb.from('payments').insert({ user_id: fd.get('user_id'), amount: Number(fd.get('amount')), method: 'cash', status: 'verified', verified_at: new Date().toISOString() });
  if (error) return sayErr(error);
  say('Cash payment saved.', 'रोख देणगी जतन झाली.', true);
  refresh();
});
$('#pay-csv').addEventListener('click', () => {
  const paid = paidIds();
  download('trilok-donations.csv', [['Flat', 'Name', 'Phone', 'Email', 'Paid', 'Amount', 'Method', 'UTR', 'Status'],
    ...members.map((m) => { const x = pays.find((y) => y.user_id === m.id && y.status !== 'rejected'); return [flat(m), m.full_name, m.phone, m.email, paid.has(m.id) ? 'Yes' : 'No', x?.amount ?? '', x?.method ?? '', x?.utr ?? '', x?.status ?? '']; })]);
});

function renderRegs() {
  const f = $<HTMLSelectElement>('#reg-filter').value;
  const rows = regs.filter((x) => !f || x.kind === f);
  $('#reg-table').innerHTML = `<thead><tr><th>${bi('Type', 'प्रकार')}</th><th>${bi('Participant', 'सहभागी')}</th><th>${bi('Details', 'तपशील')}</th><th>${bi('Flat / by', 'फ्लॅट / नोंदणी')}</th><th>${bi('Status', 'स्थिती')}</th><th></th></tr></thead><tbody>${rows.map((x) => {
    const p = byId(x.user_id);
    return `<tr><td>${bi(KINDS[x.kind].en, KINDS[x.kind].mr)}</td><td><b>${esc(x.participant)}</b></td><td>${esc(x.details)}</td><td>${esc(flat(p))}<br><small class="muted">${esc(p?.full_name)} ${esc(p?.phone)}</small></td><td>${pill(x.status)}</td>
      <td>${x.status !== 'approved' ? `<button class="btn btn-sm" data-reg="approved" data-id="${x.id}">${bi('Confirm', 'निश्चित')}</button>` : ''}${x.status !== 'rejected' ? `<button class="btn btn-sm btn-danger" data-reg="rejected" data-id="${x.id}">${bi('Reject', 'नाकारा')}</button>` : ''}</td></tr>`;
  }).join('') || `<tr><td colspan="6" class="muted">${bi('No sign-ups yet.', 'अजून नावनोंदणी नाही.')}</td></tr>`}</tbody>`;
}
$('#reg-filter').addEventListener('change', renderRegs);
$('#reg-table').addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-reg]');
  if (!b) return;
  const { error } = await sb.from('registrations').update({ status: b.dataset.reg }).eq('id', b.dataset.id!);
  error ? sayErr(error) : refresh();
});
$('#reg-csv').addEventListener('click', () => download('trilok-signups.csv', [['Type', 'Participant', 'Details', 'Flat', 'Registered by', 'Phone', 'Status'],
  ...regs.map((x) => { const p = byId(x.user_id); return [KINDS[x.kind].en, x.participant, x.details, flat(p), p?.full_name, p?.phone, x.status]; })]));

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
  for (const k of ['reg_deadline', 'fee', 'upi_vpa', 'payee_name', 'venue_en', 'venue_mr', 'theme_en', 'theme_mr', 'contact']) (setForm.elements.namedItem(k) as HTMLInputElement).value = set[k] ?? '';
  (setForm.elements.namedItem('event_at') as HTMLInputElement).value = toIst(set.event_at);
  if (set.qr_url) { const q = $<HTMLImageElement>('#qr'); q.src = set.qr_url; q.hidden = false; }
}
setForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(setForm)) as Record<string, string>;
  const { error } = await sb.from('settings').update({
    ...fd, event_at: new Date(`${fd.event_at}:00+05:30`).toISOString(), fee: Number(fd.fee), upi_vpa: fd.upi_vpa.trim() || null, contact: fd.contact.trim() || null,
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
  const paid = paidIds();
  $('#mem-table').innerHTML = `<thead><tr><th>${bi('Flat', 'फ्लॅट')}</th><th>${bi('Name', 'नाव')}</th><th>${bi('Contact', 'संपर्क')}</th><th>${bi('Donation', 'देणगी')}</th><th>${bi('Role', 'भूमिका')}</th></tr></thead><tbody>${members.map((m) =>
    `<tr><td>${esc(flat(m))}</td><td>${esc(m.full_name)}</td><td>${esc(m.phone)}<br><small class="muted">${esc(m.email)}</small></td><td>${paid.has(m.id) ? pill('verified') : '—'}</td>
     <td><button class="btn btn-sm" data-role="${m.role === 'admin' ? 'member' : 'admin'}" data-id="${m.id}">${m.role === 'admin' ? bi('Admin ✓ — remove', 'ॲडमिन ✓ — काढा') : bi('Make admin', 'ॲडमिन करा')}</button></td></tr>`).join('')}</tbody>`;
}
$('#mem-table').addEventListener('click', async (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-role]');
  if (!b || !confirm('Change this member\'s role? / भूमिका बदलायची?')) return;
  const { error } = await sb.from('profiles').update({ role: b.dataset.role }).eq('id', b.dataset.id!);
  error ? sayErr(error) : refresh();
});

load();
