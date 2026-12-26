(function () {
  var DICT = window.HERMES_I18N;
  var KEY_LANG = 'hermes_lang';
  var KEY_THEME = 'hermes_theme';
  var root = document.documentElement;
  var state = { lang: 'en', shell: 'cmd', online: false, manualLang: false };

  function pickLanguage() {
    var saved = localStorage.getItem(KEY_LANG);
    if (saved && DICT[saved]) return saved;
    var prefs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']);
    for (var i = 0; i < prefs.length; i += 1) {
      var code = String(prefs[i]).toLowerCase().split('-')[0];
      if (code === 'in') code = 'id';
      if (DICT[code]) return code;
    }
    return 'en';
  }

  function t(key) {
    return (DICT[state.lang] && DICT[state.lang][key]) || DICT.en[key] || key;
  }

  function applyLanguage(lang, persist) {
    state.lang = DICT[lang] ? lang : 'en';
    if (persist) {
      state.manualLang = true;
      localStorage.setItem(KEY_LANG, state.lang);
    }
    root.lang = state.lang;
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    var sel = document.getElementById('lang');
    if (sel) sel.value = state.lang;
    setStatusText();
  }

  function buildLanguageMenu() {
    var sel = document.getElementById('lang');
    if (!sel) return;
    Object.keys(DICT).forEach(function (code) {
      var opt = document.createElement('option');
      opt.value = code;
      opt.textContent = DICT[code]['lang.name'];
      sel.appendChild(opt);
    });
    sel.addEventListener('change', function () { applyLanguage(sel.value, true); });
  }

  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    localStorage.setItem(KEY_THEME, theme);
  }

  function initTheme() {
    var saved = localStorage.getItem(KEY_THEME);
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    root.setAttribute('data-theme', saved || (dark ? 'dark' : 'light'));
    var btn = document.getElementById('theme');
    if (btn) btn.addEventListener('click', function () {
      applyTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    });
  }

  function baseUrl() { return root.getAttribute('data-base-url') || location.origin; }

  function commandText() {
    var base = baseUrl();
    if (state.shell === 'ps') return 'irm ' + base + '/install.ps1 | iex';
    return 'curl -fsSL ' + base + '/Hermes-IDE-Bridge.cmd -o "%USERPROFILE%\\Hermes-IDE-Bridge.cmd" && "%USERPROFILE%\\Hermes-IDE-Bridge.cmd"';
  }

  function renderCommand() {
    var box = document.getElementById('cmdText');
    if (box) box.textContent = commandText();
    document.querySelectorAll('.tab').forEach(function (b) {
      b.setAttribute('aria-selected', String(b.getAttribute('data-shell') === state.shell));
    });
  }

  function setStatusText() {
    var txt = document.getElementById('statusText');
    var dot = document.getElementById('statusDot');
    var wrap = document.getElementById('status');
    if (!txt) return;
    txt.textContent = t(state.online ? 'foot.on' : 'foot.off');
    if (dot) dot.classList.toggle('on', state.online);
    if (wrap) wrap.classList.toggle('on-text', state.online);
  }

  function initCommandBox() {
    document.querySelectorAll('.tab').forEach(function (b) {
      b.addEventListener('click', function () { state.shell = b.getAttribute('data-shell'); renderCommand(); });
    });
    var copy = document.getElementById('copyBtn');
    if (copy) copy.addEventListener('click', function () {
      if (!navigator.clipboard) return;
      navigator.clipboard.writeText(commandText()).then(function () {
        copy.textContent = t('cta.copied');
        setTimeout(function () { copy.textContent = t('cta.copy'); }, 1600);
      });
    });
    renderCommand();
  }

  function probeLocal() {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 1800);
    fetch('http://127.0.0.1:4789/api/health', { signal: ctrl.signal, cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || d.service !== 'hermes-ide-bridge') return;
        state.online = true;
        var open = document.getElementById('get-open');
        var inst = document.getElementById('get-install');
        if (open) open.hidden = false;
        if (inst) inst.hidden = true;
        setStatusText();
      })
      .catch(function () {})
      .then(function () { clearTimeout(timer); });
  }

  function initDiagram() {
    var nodes = document.querySelectorAll('.node');
    var steps = document.querySelectorAll('#wtSteps li');
    var pulse = document.getElementById('pulse');
    if (!nodes.length) return;
    var xs = [180, 413, 646];
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var idx = 0;

    function show(n) {
      nodes.forEach(function (el) { el.classList.toggle('active', Number(el.getAttribute('data-n')) === n); });
      steps.forEach(function (el) { el.style.opacity = Number(el.getAttribute('data-n')) === n ? '1' : '0.55'; });
      if (pulse && !reduce && n > 0) {
        pulse.classList.remove('run');
        pulse.setAttribute('cx', String(xs[n - 1]));
        pulse.style.setProperty('--dx', '53px');
        void pulse.getBoundingClientRect();
        pulse.classList.add('run');
      }
    }

    if (reduce) {
      nodes.forEach(function (el) { el.classList.add('active'); });
      steps.forEach(function (el) { el.style.opacity = '1'; });
      return;
    }
    show(idx);
    setInterval(function () { idx = (idx + 1) % nodes.length; show(idx); }, 2400);
  }

  function probeGeoLanguage() {
    if (localStorage.getItem(KEY_LANG) || state.manualLang) return;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 1200);
    fetch('/api/geo', { signal: ctrl.signal, cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || state.manualLang || localStorage.getItem(KEY_LANG)) return;
        if (d.lang && DICT[d.lang] && d.lang !== state.lang) {
          applyLanguage(d.lang, false);
        }
      })
      .catch(function () {})
      .then(function () { clearTimeout(timer); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    buildLanguageMenu();
    initTheme();
    applyLanguage(pickLanguage(), false);
    initCommandBox();
    initDiagram();
    probeGeoLanguage();
    probeLocal();
  });
})();
