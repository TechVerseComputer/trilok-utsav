// Pure helpers (no DOM, no network) — tested in tests/lib.test.mjs.

/** HTML-escape text from the database before putting it in innerHTML. */
export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Both languages in one go; CSS shows the one the visitor picked (html.mr). Inputs are escaped. */
export const bi = (en: unknown, mr: unknown = en) => `<span class="en">${esc(en)}</span><span class="mr">${esc(mr)}</span>`;

/** १०१ → 101: Marathi keyboards type Devanagari digits. */
export const digits = (s: string) => s.replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 0x966));

/** Indian mobile → +91XXXXXXXXXX, or null. */
export function normalizePhone(input: string): string | null {
  const d = digits(input).replace(/[\s\-()]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}

/** One spelling per flat, so "A-101", "a 101", "Wing A 0101", "101-A" and wing A + 101 all count as the same flat. */
export function normalizeFlat(wing: string, flatNo: string): { wing: string | null; flat_no: string } {
  const tidy = (s: string) => digits(s).toUpperCase().replace(/WING|विंग/g, ' ').replace(/^[\s\-.:#]+|[\s\-.:]+$/g, '');
  const w = tidy(wing), f = tidy(flatNo).replace(/^(FLAT|ROOM|फ्लॅट|रूम)?[\s\-.]*((NO|नं|क्र)(?![A-Z]))?[\s.\-:#]*/, '').replace(/^0+(?=\d)/, '');
  const m = f.match(/^([A-Z]{1,3})[\s\-/]*0*(\d+[A-Z]?)$/), r = f.match(/^(\d+)[\s\-/]+([A-Z]{1,3})$/);   // A-101, or 101-A
  const [fw, no] = m ? [m[1], m[2]] : r ? [r[2], r[1]] : [];
  return fw && (!w || w === fw) ? { wing: fw, flat_no: no! } : { wing: w || null, flat_no: f };
}

/** UPI transaction ID (UTR): letters/digits, 6–35 long (matches the DB check). A number shorter than 12 digits is a
 *  mobile number, an amount or a UTR with a digit missing, so it is refused; "UTR No:" pasted in front is dropped. */
export function normalizeUtr(input: string): string | null {
  const u = digits(input).replace(/\s/g, '').toUpperCase().replace(/^(UPI|UTR|REFERENCE|REF|RRN|TRANSACTION|TXN|NUMBER|NO|ID|[.:#-])+(?=\d{12}$)/, '');
  return /^[A-Z0-9]{6,35}$/.test(u) && !/^\d{1,11}$/.test(u) ? u : null;
}

/** upi:// link that opens any UPI app with payee, amount and note filled in. */
/** Society's collection account (Thane Bharat Sahakari Bank via Getepay), read from its printed QR.
 *  Used until an admin saves a different UPI ID / QR in Settings. */
export const PAY_DEFAULT = { vpa: 'Getepay.tbsblmqr498283@icici', qr: '/pay/upi-qr.png' };

/** WhatsApp link with a ready message; with a phone it opens that chat, without one the contact picker. */
export const waLink = (text: string, phone?: string | null) => `https://wa.me/${(phone ?? '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;

/** Opens the member's UPI app on the society account, same as scanning the printed QR (UPI ID + name only).
 *  No amount/note: apps refuse unsigned merchant links that carry an amount, so the member types ₹1,100 themselves. */
export function upiLink(vpa: string, name: string): string {
  const q = new URLSearchParams({ pa: vpa, pn: name });
  return `upi://pay?${q.toString().replace(/\+/g, '%20').replace(/%40/g, '@')}`; // '@' kept literal like bank QRs; some apps don't decode %40
}

/** The society's UPI ID as the bank printed it. Getepay's ID failed with "VPA not available" when typed in lower case,
 *  so a saved ID that is the same apart from case is replaced by the exact printed one. */
export const payVpa = (saved?: string | null) => {
  const v = (saved ?? '').trim();
  return !v || v.toLowerCase() === PAY_DEFAULT.vpa.toLowerCase() ? PAY_DEFAULT.vpa : v;
};
/** Getepay's merchant ID takes payments only by scanning its QR ("VPA not available" when opened from a link or typed),
 *  so the Open-UPI-app button and UPI ID box show only when Settings has a different, ordinary UPI ID. */
export const qrOnly = (saved?: string | null) => payVpa(saved) === PAY_DEFAULT.vpa;
/** Pay link: for the society's own ID, a byte-for-byte copy of the printed QR (its name field is the ID itself). */
export const payLink = (saved: string | null | undefined, payee: string) => { const v = payVpa(saved); return upiLink(v, v === PAY_DEFAULT.vpa ? v : payee); };

/** ₹1,100 in English digits or ₹१,१०० in Marathi digits; paise shown only when there are any. */
export const rupees = (n: number, lang: 'en' | 'mr' = 'en') =>
  `${n < 0 ? '−' : ''}₹${Math.abs(Number(n)).toLocaleString(lang === 'mr' ? 'mr-IN-u-nu-deva' : 'en-IN', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** CSV that opens cleanly in Excel. Text starting with = + - @ is prefixed so it can't run as a formula. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: unknown) => {
    let s = String(v ?? '');
    if (typeof v !== 'number' && /^[=+\-@]/.test(s) && !/^\+\d+$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Sign-up types: English, Marathi, and what the details box asks for. */
export const KINDS: Record<string, { en: string; mr: string; hintEn: string; hintMr: string }> = {
  puja: { en: 'Satyanarayan Puja', mr: 'सत्यनारायण पूजा', hintEn: 'Couple names (optional)', hintMr: 'जोडप्याची नावे (ऐच्छिक)' },
  solo_dance: { en: 'Solo Dance', mr: 'सोलो डान्स', hintEn: 'Song name, age', hintMr: 'गाण्याचे नाव, वय' },
  group_dance: { en: 'Group Dance', mr: 'ग्रुप डान्स', hintEn: 'Song name, members’ names', hintMr: 'गाण्याचे नाव, सदस्यांची नावे' },
  singing: { en: 'Singing', mr: 'गायन', hintEn: 'Song name', hintMr: 'गाण्याचे नाव' },
  felicitation: { en: 'Student Felicitation', mr: 'विद्यार्थी गौरव', hintEn: '10th/12th marks, or State/International achievement', hintMr: '१०वी/१२वी गुण, किंवा राज्य/आंतरराष्ट्रीय स्तरावरील यश' },
  elder: { en: 'Felicitation of Elders (75+)', mr: 'ज्येष्ठांचा गौरव (७५+)', hintEn: 'Age or date of birth', hintMr: 'वय किंवा जन्मतारीख' },
};

export const STATUS: Record<string, [string, string]> = {
  pending: ['Waiting for check', 'तपासणी बाकी'], part: ['Part paid', 'अंशतः भरले'], verified: ['Paid ✓', 'भरले ✓'], approved: ['Confirmed ✓', 'निश्चित ✓'], rejected: ['Rejected', 'नाकारले'],
};

