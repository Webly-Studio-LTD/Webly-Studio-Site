/* Web-ly shared header/footer behaviour: mobile menu, header border on scroll, footer year. */
(function () {
  var hdr = document.querySelector('.wl-hdr');
  var burger = document.getElementById('wlBurger');
  var links = document.getElementById('wlLinks');
  if (burger && links) {
    var setOpen = function (open) {
      links.classList.toggle('open', open);
      burger.setAttribute('aria-expanded', open ? 'true' : 'false');
      burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    };
    burger.addEventListener('click', function () { setOpen(!links.classList.contains('open')); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
    links.addEventListener('click', function (e) { if (e.target.closest('a')) setOpen(false); });
    window.matchMedia('(min-width:1021px)').addEventListener('change', function (m) { if (m.matches) setOpen(false); });
  }
  if (hdr) {
    var onScroll = function () { hdr.classList.toggle('scrolled', window.scrollY > 4); };
    addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
  var y = String(new Date().getFullYear());
  document.querySelectorAll('.js-year').forEach(function (e) { e.textContent = y; });
})();
