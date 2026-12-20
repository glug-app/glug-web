// /u/<id>: the page a shared profile link shows when it does not open the
// app. This was the page's inline script; it lives in its own file so the
// page's CSP (vercel.json) can be script-src 'self' with no inline script.
// It makes no request.
//
// The deep link is only filled in when the path ends in a UUID; otherwise the button stays hidden.
// No automatic redirect to glug:// — Safari shows an error dialog when the app is not installed.
const match = location.pathname.match(/^\/u\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i);
if (match) {
  const button = document.getElementById('open-in-glug');
  button.href = 'glug://u/' + match[1].toLowerCase();
  button.hidden = false;
}
