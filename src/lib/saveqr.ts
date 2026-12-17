// "Save QR": downloads the QR picture so a member on a phone can use "scan from gallery" in their UPI app.
export async function saveQr(src: string) {
  try {
    const blob = await (await fetch(src)).blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `trilok-utsav-upi-qr.${blob.type.includes('svg') ? 'svg' : blob.type.includes('jpeg') ? 'jpg' : 'png'}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch { open(src, '_blank'); }   // can't fetch (offline / blocked): open it so they can long-press → save
}
