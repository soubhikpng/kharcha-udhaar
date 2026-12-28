/* Externalized theme bootstrap so CSP can enforce script-src 'self' with zero inline JS */
(function () {
  try {
    var t = localStorage.getItem('kharcha_theme');
    if (t !== 'light' && t !== 'dark') t = 'dark';
    document.documentElement.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'light' ? '#f5f8f7' : '#070a0b');
  } catch (e) {}
})();
