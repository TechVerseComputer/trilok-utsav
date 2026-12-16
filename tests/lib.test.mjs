import assert from 'node:assert/strict';
import { esc, bi, normalizePhone, normalizeUtr, upiLink, rupees, toCsv } from '../src/lib/util.ts';

assert.equal(esc('<b>"x"</b>'), '&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
assert.equal(bi('A<', 'ब'), '<span class="en">A&lt;</span><span class="mr">ब</span>');
assert.equal(normalizePhone('098765 43210'), '+919876543210');
assert.equal(normalizePhone('+91 98765-43210'), '+919876543210');
assert.equal(normalizePhone('12345'), null);
assert.equal(normalizeUtr(' 4123 5678 9012 '), '412356789012');
assert.equal(normalizeUtr('ab'), null);
assert.equal(upiLink('x@okaxis', 'Trilok Heights', 1100, 'A-702'), 'upi://pay?pa=x%40okaxis&pn=Trilok%20Heights&am=1100.00&cu=INR&tn=A-702');
assert.equal(rupees(1100), '₹1,100');
assert.equal(toCsv([['=1+1', '+919876543210', 'a,b']]), '﻿\'=1+1,+919876543210,"a,b"');
console.log('lib: all passed');
