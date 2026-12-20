// /hoexters: this was the page's inline script; it lives in its own file so
// the page's CSP (vercel.json) can be script-src 'self' with no inline script.
//
// Demo for the Hoexter's meeting (30 Oct 2026): opens one saved menu scan.
// Saved scans are owner-only, so this works only on a phone signed in to the
// account that saved the scan. Later this URL becomes the attributed waitlist link.
const SCAN_ID = '44e008a9-0a51-4bde-854c-eb7c10a6c491';
const deepLink = 'glug://scanner/menu/result/' + SCAN_ID;
document.getElementById('open-in-glug').href = deepLink;
// Try once on load; the button stays as the fallback.
window.location.href = deepLink;
