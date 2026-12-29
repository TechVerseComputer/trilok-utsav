// Member page: own profile, own donation payment, own sign-ups. RLS limits every query to this user's rows.
import { sb, configured, signIn } from '../lib/supabase';
import { saveQr } from '../lib/saveqr';
import { bi, esc, normalizePhone, normalizeFlat, normalizeUtr, payLink, qrOnly, waLink, rupees, KINDS, STATUS, PAY_DEFAULT } from '../lib/util';

type Row = Record<string, any>;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const mr = () => document.documentElement.classList.contains('mr');
const say = (en: string, m = en, good = false) => { const a = $('#alert'); a.innerHTML = bi(en, m); a.className = good ? 'alert ok' : 'alert'; a.hidden = false; a.scrollIntoView({ block: 'nearest' }); };
const sayErr = (e: { message: string }) => say(e.message, e.message);
const show = (v: string) => document.querySelectorAll<HTMLElement>('[data-view]').forEach((el) => (el.hidden = el.dataset.view !== v));
const pill = (s: string) => `<span class="pill ${s}">${bi(...(STATUS[s] ?? [s, s]))}</span>`;

let uid = '';
let set: Row = {};
let me: Row = {};

$('#google').addEventListener('click', () => signIn('/me/').then(({ error }) => error && sayErr(error)));
$('#signout').addEventListener('click', async () => { await sb.auth.signOut(); localStorage.removeItem('admin'); location.href = '/'; });

const photo = $<HTMLInputElement>('#photo'), preview = $<HTMLImageElement>('#photo-preview');
const MAX_PHOTO = 5 * 1024 * 1024;
const clearPhoto = () => { photo.value = ''; URL.revokeObjectURL(preview.src); preview.removeAttribute('src'); preview.hidden = true; };
const hint = () => {
  const kind = $<HTMLSelectElement>('[name=kind]').value, k = KINDS[kind];
  $('#hint').innerHTML = bi(`Details: ${k.hintEn}`, `तपशील: ${k.hintMr}`);
  $('#photo-box').hidden = kind !== 'felicitation';
  if (kind !== 'felicitation') clearPhoto();
};
photo.addEventListener('change', () => {
  const f = photo.files?.[0];
  if (!f) return clearPhoto();
  if (!f.type.startsWith('image/')) { clearPhoto(); return say('Choose a photo (JPG or PNG).', 'फोटो निवडा (JPG किंवा PNG).'); }
  if (f.size > MAX_PHOTO) { clearPhoto(); return say(`This photo is ${(f.size / 1048576).toFixed(1)} MB. Please choose one under 5 MB.`, `हा फोटो ${(f.size / 1048576).toFixed(1)} MB आहे. कृपया ५ MB पेक्षा लहान फोटो निवडा.`); }
  preview.src = URL.createObjectURL(f); preview.hidden = false;
});
$('[name=kind]').addEventListener('change', hint);
{ // home page card → that event already chosen (remembered while Google sign-in takes the member away and back)
  const k = new URLSearchParams(location.search).get('kind') ?? sessionStorage.getItem('kind');
  if (k && KINDS[k]) { $<HTMLSelectElement>('[name=kind]').value = k; sessionStorage.setItem('kind', k); }
}
hint();

async function load() {
  if (!configured) return show('setup');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return show('signin');
  uid = session.user.id;
  const [p, s] = await Promise.all([sb.from('profiles').select('*').eq('id', uid).single(), sb.from('settings').select('*').single()]);
  if (p.error || s.error) { show('app'); return sayErr((p.error || s.error)!); }
  me = p.data; set = s.data;
  try { localStorage.setItem('admin', me.role === 'admin' ? '1' : '0'); } catch {}
  if (me.role === 'admin') document.querySelectorAll<HTMLElement>('[data-admin-link]').forEach((a) => (a.hidden = false));

  $('#hi-name').textContent = me.full_name || session.user.email!;
  $('#email').textContent = me.email;
  profileView(!profileDone());
  $('#fee').innerHTML = bi(rupees(set.fee), rupees(set.fee, 'mr'));
  const dl = new Date(`${set.reg_deadline}T00:00:00+05:30`);
  $('#deadline').innerHTML = bi(dl.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }), dl.toLocaleDateString('mr-IN', { day: 'numeric', month: 'long', year: 'numeric' }));
  const closed = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }) > set.reg_deadline;
  $('#reg-form').hidden = closed; $('#closed').hidden = !closed;
  show('app');
  await Promise.all([loadPay(), loadRegs()]);
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}

const profileDone = () => !!(me.full_name && me.phone && me.flat_no);

// Saved profile shows as a card; Edit opens the form (Cancel puts the saved values back).
function profileView(editing: boolean) {
  const f = $<HTMLFormElement>('#profile-form');
  for (const k of ['full_name', 'wing', 'flat_no']) (f.elements.namedItem(k) as HTMLInputElement).value = me[k] ?? '';
  (f.elements.namedItem('phone') as HTMLInputElement).value = (me.phone ?? '').replace(/^\+91/, '');
  f.hidden = !editing; $('#pcard').hidden = editing;
  $('#pf-cancel').hidden = !profileDone();
  $('#pc-initial').textContent = (me.full_name || me.email || '?').trim().charAt(0).toUpperCase();
  $('#pc-name').textContent = me.full_name;
  $('#pc-flat').innerHTML = bi(`Flat ${me.wing ? me.wing + '-' : ''}${me.flat_no ?? ''}`, `फ्लॅट ${me.wing ? me.wing + '-' : ''}${me.flat_no ?? ''}`);
  $('#pc-phone').textContent = (me.phone ?? '').replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2');
  $('#pc-email').textContent = me.email;
}
$('#pc-edit').addEventListener('click', () => { profileView(true); $<HTMLInputElement>('[name=full_name]').focus(); });
$('#pf-cancel').addEventListener('click', () => profileView(false));

async function loadPay() {
  // .eq(user_id): admins may read every row (for the admin panel), but My Account shows only your own
  const { data, error } = await sb.from('payments').select('*').eq('user_id', uid).order('id', { ascending: false });
  if (error) return sayErr(error);
  // the flat's total includes what others in the family paid; without docs/migrations/007 only your own payments count
  const flatPaid = await sb.rpc('my_flat_paid'), own = data.filter((x) => x.status === 'verified').reduce((t, x) => t + Number(x.amount), 0);
  const got = flatPaid.error ? own : Number(flatPaid.data);
  const live = data.filter((x) => x.status !== 'rejected'), pending = live.some((x) => x.status === 'pending'), rej = data[0]?.status === 'rejected' ? data[0] : null;
  due = Math.max(0, Math.round((Number(set.fee) - got) * 100) / 100); paidRows = live.filter((x) => x.status === 'verified');
  const part = got > 0 && due > 0;
  $('#pay-status').innerHTML = live.map((x) => `<p>${pill(x.status === 'verified' && part ? 'part' : x.status)} ${bi(rupees(x.amount), rupees(x.amount, 'mr'))} · ${x.method === 'cash' ? bi('Cash', 'रोख') : `UTR ${esc(x.utr)}`}
        ${x.status === 'verified' ? `<button type="button" class="btn btn-sm" data-rc="${x.id}">${bi('View receipt', 'पावती पहा')}</button>` : ''}</p>`).join('')
    + (pending ? `<p class="muted">${bi('The committee will check and confirm your payment.', 'समिती तुमचे पेमेंट तपासून निश्चित करेल.')}</p>` : '')
    + (part ? `<p>${bi(`${rupees(got)} received for your flat. Balance due: `, `तुमच्या फ्लॅटचे ${rupees(got, 'mr')} मिळाले. बाकी: `)}<b>${bi(rupees(due), rupees(due, 'mr'))}</b></p>` : '')
    + (got > 0 && !due ? `<p>${paidRows.length ? '' : `${pill('verified')} ${bi('Your flat’s donation is already received.', 'तुमच्या फ्लॅटची देणगी मिळाली आहे.')} `}${bi('Thank you for your contribution! 🙏', 'आपल्या देणगीबद्दल धन्यवाद! 🙏')}</p>` : '')
    + (rej ? `<p class="alert">${bi('Your last payment was not accepted.', 'तुमचे मागील पेमेंट स्वीकारले गेले नाही.')} ${esc(rej.note ?? '')}</p>` : '')
    + (!profileDone() && !live.length ? `<p class="muted">${bi('Save your profile first.', 'आधी तुमची माहिती जतन करा.')}</p>` : '');
  const canPay = !pending && due > 0 && profileDone();
  $('#pay-form').hidden = !canPay;
  if (canPay) {
    { const q = $<HTMLImageElement>('#qr'); q.src = set.qr_url || PAY_DEFAULT.qr; q.hidden = false; }
    document.querySelectorAll<HTMLElement>('.upi-amt').forEach((el) => (el.textContent = rupees(due, el.closest('.mr') ? 'mr' : 'en')));
    { const a = $<HTMLAnchorElement>('#upi'); a.href = payLink(set.upi_vpa, set.payee_name); a.hidden = qrOnly(set.upi_vpa); }
  }
}

// Donation receipt: shown once the committee verifies the payment. PDF via the browser's "Save as PDF" print option.
let paid: Row | null = null, paidRows: Row[] = [], due = 0;   // paid = the receipt being shown
const rcNo = (p: Row) => `TU27-${String(p.id).padStart(4, '0')}`;
const rcDate = (p: Row) => new Date(p.verified_at || p.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const rcFlat = () => `${me.wing ? me.wing + '-' : ''}${me.flat_no ?? ''}`;
$('#pay-status').addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-rc]')?.dataset.rc;
  paid = paidRows.find((x) => String(x.id) === id) ?? paid;
  if (!id || !paid) return;
  const p = paid, row = (en: string, m: string, v: string, cls = '') => `<dt>${en} / ${m}</dt><dd class="${cls}">${v}</dd>`;
  $('#rc-body').innerHTML = `<div class="rc-head"><img src="/icons/icon-192.png" alt="" width="64" height="64" />
      <h2 id="rc-title">${esc(set.payee_name || 'Trilok Heights')} CHS</h2><p>Trilok Utsav 2027 · त्रिलोक उत्सव २०२७</p><p><b>Donation receipt / देणगी पावती</b></p></div>
    <dl>${row('Receipt no.', 'पावती क्र.', rcNo(p))}${row('Date', 'दिनांक', rcDate(p))}${row('Name', 'नाव', esc(me.full_name))}${row('Flat', 'फ्लॅट', esc(rcFlat()))}
      ${row('Amount', 'रक्कम', rupees(p.amount), 'rc-amt')}${Number(p.amount) < Number(set.fee) ? row('Type', 'प्रकार', 'Part payment / अंशतः') + row('Balance due', 'बाकी', rupees(due)) : ''}${row('Mode', 'पद्धत', p.method === 'cash' ? 'Cash / रोख' : 'UPI')}${p.utr ? row('UTR', 'UTR', esc(p.utr)) : ''}</dl>
    <p class="rc-foot">Thank you for your contribution! 🙏<br>आपल्या देणगीबद्दल धन्यवाद!</p>`;
  $<HTMLDialogElement>('#receipt').showModal();
});
$('#rc-print').addEventListener('click', () => print());
$('#rc-share').addEventListener('click', async () => {
  if (!paid) return;
  const text = `🙏 Trilok Utsav 2027 — देणगी पावती\nपावती क्र.: ${rcNo(paid)}\nनाव: ${me.full_name}\nफ्लॅट: ${rcFlat()}\nरक्कम: ${rupees(paid.amount)}${paid.utr ? `\nUTR: ${paid.utr}` : ''}\nदिनांक: ${rcDate(paid)}\n\nआपल्या देणगीबद्दल धन्यवाद!`;
  if (navigator.share) { try { await navigator.share({ title: 'Trilok Utsav receipt', text }); return; } catch (e) { if ((e as Error).name === 'AbortError') return; } }
  open(waLink(text), '_blank', 'noopener');
});

$('#qr-save').addEventListener('click', () => saveQr($<HTMLImageElement>('#qr').src || PAY_DEFAULT.qr));

let myRegs: Row[] = [];
async function loadRegs() {
  const { data, error } = await sb.from('registrations').select('*').eq('user_id', uid).order('id');
  if (error) return sayErr(error);
  myRegs = data;
  $('#mine').innerHTML = data.map((r) => `<li><span>${bi(KINDS[r.kind].en, KINDS[r.kind].mr)}:</span> <b>${esc(r.participant)}</b> ${r.photo ? `<span class="pill">${bi('Photo ✓', 'फोटो ✓')}</span>` : ''} ${pill(r.status)}
    ${r.status === 'pending' ? `<button class="btn btn-sm btn-danger" data-del="${r.id}" type="button">${bi('Remove', 'काढा')}</button>` : ''}
    ${r.details ? `<small>${esc(r.details)}</small>` : ''}</li>`).join('');
}

$('#mine').addEventListener('click', async (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-del]')?.dataset.del;
  if (!id || !confirm(mr() ? 'ही नोंदणी काढायची?' : 'Remove this entry?')) return;
  const { data: gone, error } = await sb.from('registrations').delete().eq('id', id).eq('user_id', uid).select('photo');
  if (error) return sayErr(error);
  if (gone?.[0]?.photo) await sb.storage.from('docs').remove([gone[0].photo]);
  loadRegs();
});

$('#profile-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target as HTMLFormElement);
  const phone = normalizePhone(String(fd.get('phone')));
  if (!phone) return say('Enter a valid 10-digit mobile number.', 'वैध १० अंकी मोबाईल नंबर टाका.');
  const row = { full_name: String(fd.get('full_name')).trim(), phone, ...normalizeFlat(String(fd.get('wing')), String(fd.get('flat_no'))) };
  if (!row.full_name || !row.flat_no) return say('Enter your name and flat number.', 'नाव आणि फ्लॅट नंबर टाका.');
  const { error } = await sb.from('profiles').update(row).eq('id', uid);
  if (error) return sayErr(error);
  Object.assign(me, row);
  $('#hi-name').textContent = me.full_name;
  profileView(false);
  say('Profile saved.', 'माहिती जतन झाली.', true);
  loadPay();
});

$('#utr-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  const utr = normalizeUtr(String(new FormData(form).get('utr')));
  if (!utr) return say('Enter the full 12-digit transaction ID (UTR) shown in your UPI app, not your mobile number or the amount.', 'UPI ॲपमध्ये दिसणारा पूर्ण १२ अंकी ट्रान्झॅक्शन आयडी (UTR) टाका; मोबाईल नंबर किंवा रक्कम नको.');
  const { error } = await sb.from('payments').insert({ utr, amount: due });
  if (error) return error.message.includes('payments_utr') ? say('This transaction ID is already used.', 'हा ट्रान्झॅक्शन आयडी आधीच वापरला आहे.') : sayErr(error);
  form.reset();
  say('Payment submitted. The committee will confirm it soon.', 'पेमेंट नोंदवले. समिती लवकरच ते निश्चित करेल.', true);
  loadPay();
});

$('#reg-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  if (!profileDone()) return say('Save your profile first.', 'आधी तुमची माहिती जतन करा.');
  const fd = new FormData(form), btn = form.querySelector('button')!;
  if (!String(fd.get('participant')).trim()) return say('Enter the name.', 'नाव टाका.');
  const same = (s: unknown) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();
  if (myRegs.some((r) => r.kind === fd.get('kind') && r.status !== 'rejected' && same(r.participant) === same(fd.get('participant')))) return say('This name is already registered for this event.', 'या कार्यक्रमासाठी हे नाव आधीच नोंदवले आहे.');
  const file = fd.get('kind') === 'felicitation' ? photo.files?.[0] : undefined;
  btn.disabled = true;
  try {
    let path: string | null = null;
    if (file) {
      path = `${uid}/${Date.now()}.${(file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '')}`;
      say('Uploading photo…', 'फोटो अपलोड होत आहे…', true);
      const up = await sb.storage.from('docs').upload(path, file, { contentType: file.type });
      if (up.error) return say(`Photo upload failed: ${up.error.message}`, `फोटो अपलोड झाला नाही: ${up.error.message}`);
    }
    const { error } = await sb.from('registrations').insert({ kind: fd.get('kind'), participant: String(fd.get('participant')).trim(), details: String(fd.get('details')).trim(), photo: path });
    if (error) { if (path) await sb.storage.from('docs').remove([path]); return error.message.includes('kind_check') ? say('This sign-up is not open yet. Please try again later or contact the committee.', 'ही नावनोंदणी अजून सुरू झालेली नाही. कृपया नंतर प्रयत्न करा किंवा समितीशी संपर्क साधा.') : sayErr(error); }   // don't leave an orphan photo
  } finally { btn.disabled = false; }
  form.reset(); $<HTMLSelectElement>('[name=kind]').value = String(fd.get('kind'));   // stay on the same event for the next name
  clearPhoto(); hint();
  say('Name registered!', 'नाव नोंदवले!', true);
  loadRegs();
});

load();
