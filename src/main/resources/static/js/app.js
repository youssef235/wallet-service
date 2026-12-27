/* Wallet Service — تجربة مباشرة على الـAPI نفسه.
   بلا مكتبات خارجية. كل النداءات نسبية على النطاق الحالي: /api/v1/... */
(function () {
  'use strict';

  var API = '/api/v1';
  var STORE = 'wallet-demo-v1';
  /* المبالغ يكتبها الزائر بنفسه. الجنيه الواحد يساوي 100 وحدة صغرى،
     والحد الأدنى جنيه واحد والحد الأقصى خمسة آلاف جنيه. */
  var MIN_AMOUNT_MINOR = 100;    /* 1.00 ج.م */
  var MAX_AMOUNT_MINOR = 500000; /* 5000.00 ج.م */
  var POLL_MS = 3000;
  var POLL_TRIES = 40;

  var state = {
    token: null,
    email: null,
    balanceMinor: 0,
    entries: [],
    payUrl: null,
    balanceBeforePay: 0,
    pollTimer: null
  };

  var el = {};
  function $(id) { return document.getElementById(id); }

  /* ---------- أدوات ---------- */

  function money(minor) {
    var n = Number(minor || 0) / 100;
    return n.toFixed(2);
  }

  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    function p(n) { return n < 10 ? '0' + n : String(n); }
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' · ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function isEmail(value) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
  }

  /* يقرأ المبلغ الذي كتبه الزائر ويحوّله إلى الوحدات الصغرى التي يقبلها الـAPI.
     يقبل رقمًا موجبًا بمنزلتين عشريتين كحد أقصى، ويعيد رسالة عربية عند الخطأ. */
  function readAmount(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text) return { problem: 'اكتب المبلغ أولًا.' };
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) {
      return { problem: 'اكتب المبلغ بأرقام بمنزلتين عشريتين كحد أقصى، مثل 37.50.' };
    }
    var minor = Math.round(Number(text) * 100);
    if (!isFinite(minor) || minor <= 0) {
      return { problem: 'المبلغ يجب أن يكون أكبر من صفر.' };
    }
    if (minor < MIN_AMOUNT_MINOR) {
      return { problem: 'أقل مبلغ يمكن إدخاله هو 1.00 ج.م.' };
    }
    if (minor > MAX_AMOUNT_MINOR) {
      return { problem: 'أكبر مبلغ يمكن إدخاله هو 5000.00 ج.م.' };
    }
    return { minor: minor };
  }

  function randomHex(bytes) {
    var buf = new Uint8Array(bytes);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    var out = '';
    for (var i = 0; i < buf.length; i++) out += ('0' + buf[i].toString(16)).slice(-2);
    return out;
  }

  function newKey() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'k-' + Date.now() + '-' + randomHex(6);
  }

  function setBusy(btn, busy) {
    if (!btn) return;
    btn.disabled = !!busy;
    if (busy) { btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true'); }
    else { btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy'); }
  }

  function showNotice(node, kind, text) {
    if (!node) return;
    var label = kind === 'error' ? 'لم يتم: ' : (kind === 'ok' ? 'تم: ' : '');
    node.textContent = '';
    if (label) {
      var b = document.createElement('b');
      b.textContent = label;
      node.appendChild(b);
    }
    node.appendChild(document.createTextNode(text));
    node.setAttribute('data-kind', kind);
    node.hidden = false;
  }

  function clearNotice(node) {
    if (!node) return;
    node.hidden = true;
    node.textContent = '';
    node.removeAttribute('data-kind');
  }

  /* ---------- نداء الـAPI ---------- */

  function api(path, opts) {
    opts = opts || {};
    var headers = {};
    if (opts.body) headers['Content-Type'] = 'application/json';
    if (opts.auth !== false && state.token) headers['Authorization'] = 'Bearer ' + state.token;
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'omit',
      cache: 'no-store'
    }).then(function (res) {
      return res.text().then(function (text) {
        var body = null;
        if (text) { try { body = JSON.parse(text); } catch (e) { body = null; } }
        if (!res.ok) {
          var err = new Error('http ' + res.status);
          err.status = res.status;
          err.body = body;
          throw err;
        }
        return body;
      });
    });
  }

  function errorText(err, context) {
    if (err && err.name === 'TypeError') {
      return 'تعذّر الوصول إلى الخادم. تحقّق من الاتصال ثم أعد المحاولة.';
    }
    var status = err && err.status;
    var body = (err && err.body) || {};
    var message = String(body.message || '');

    if (status === 401) return 'انتهت الجلسة. أنشئ حسابًا جديدًا ثم أعد المحاولة.';
    if (status === 403) return 'هذه العملية غير مسموح بها لهذا الحساب.';
    if (status === 409) return 'هذا البريد مسجَّل بالفعل. استخدم بريدًا آخر.';
    if (status === 429) return 'طلبات كثيرة في وقت قصير. انتظر قليلًا ثم أعد المحاولة.';
    if (status === 0 || status === undefined) return 'تعذّر إتمام الطلب. تحقّق من الاتصال ثم أعد المحاولة.';

    if (body.code === 'VALIDATION_FAILED') {
      var byField = {
        email: 'صيغة البريد الإلكتروني غير صحيحة.',
        password: 'كلمة المرور يجب أن تكون من 8 إلى 72 حرفًا.',
        fullName: 'الاسم يجب أن يكون من حرفين إلى 120 حرفًا.',
        amountMinor: 'المبلغ غير صالح.'
      };
      var seen = {};
      var parts = [];
      (body.violations || []).forEach(function (v) {
        var t = byField[v.field];
        if (t && !seen[t]) { seen[t] = 1; parts.push(t); }
      });
      return parts.length ? parts.join(' ') : 'بيانات غير مكتملة أو غير صحيحة.';
    }

    if (/Insufficient funds/i.test(message)) return 'الرصيد غير كافٍ لهذا التحويل.';
    if (/own wallet/i.test(message)) return 'لا يمكن التحويل إلى المحفظة نفسها.';
    if (/Invalid email or password/i.test(message)) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
    if (/already registered/i.test(message)) return 'هذا البريد مسجَّل بالفعل. استخدم بريدًا آخر.';
    if (/could not be completed/i.test(message)) return 'لا يوجد حساب بهذا البريد.';
    if (status === 422) return 'لم يقبل الخادم هذا الطلب. راجع البيانات ثم أعد المحاولة.';
    if (status >= 500) return 'حدث خطأ في الخادم. أعد المحاولة بعد قليل.';
    return 'تعذّر إتمام الطلب. أعد المحاولة.';
  }

  /* ---------- الحالة على الشاشة ---------- */

  function paintBalance() {
    var text = money(state.balanceMinor);
    el.balance.textContent = text;
    el.balanceInline.textContent = text;
  }

  function paintLedger() {
    el.list.textContent = '';
    el.count.textContent = String(state.entries.length);
    if (!state.entries.length) {
      el.hint.hidden = false;
      return;
    }
    el.hint.hidden = true;

    state.entries.forEach(function (entry) {
      var li = document.createElement('li');
      li.className = 'ledger__row';

      var main = document.createElement('div');
      main.className = 'ledger__main';

      var isCredit = entry.direction === 'CREDIT';

      var desc = document.createElement('span');
      desc.className = 'ledger__desc';
      desc.textContent = describe(entry.description);

      main.appendChild(desc);

      var amount = document.createElement('span');
      amount.className = 'ledger__amt';
      amount.setAttribute('dir', 'ltr');
      amount.textContent = (isCredit ? '+' : '−') + money(entry.amountMinor);

      var date = document.createElement('span');
      date.className = 'ledger__date';
      date.setAttribute('dir', 'ltr');
      date.textContent = fmtDate(entry.createdAt) + (isCredit ? ' · إضافة' : ' · خصم');

      li.appendChild(main);
      li.appendChild(amount);
      li.appendChild(date);
      el.list.appendChild(li);
    });
  }

  function describe(raw) {
    var text = String(raw || '');
    if (/^P2P transfer/i.test(text)) return 'تحويل إلى مستخدم آخر';
    if (/^Top-up/i.test(text)) return 'شحن عبر بوابة الدفع';
    return text;
  }

  function setStep(stepEl, mode) {
    stepEl.setAttribute('data-state', mode);
  }

  function markRegistered() {
    setStep(el.stepRegister, 'done');
    setStep(el.stepTopup, 'active');
    setStep(el.stepTransfer, 'locked');
    el.form.hidden = true;
    el.summary.hidden = false;
    el.accountEmail.textContent = state.email || '';
    el.factEmail.textContent = state.email || '—';
    el.btnTopup.disabled = false;
    el.btnTransfer.disabled = true;
  }

  function markAnonymous() {
    setStep(el.stepRegister, 'active');
    setStep(el.stepTopup, 'locked');
    setStep(el.stepTransfer, 'locked');
    el.form.hidden = false;
    el.summary.hidden = true;
    el.accountEmail.textContent = '';
    el.factEmail.textContent = '—';
    el.btnTopup.disabled = true;
    el.btnTransfer.disabled = true;
    el.payPending.hidden = true;
    stopPolling();
    state.balanceMinor = 0;
    state.entries = [];
    paintBalance();
    paintLedger();
  }

  /* ---------- الجلب من الـAPI ---------- */

  function loadWallet() {
    return api('/wallet').then(function (res) {
      var data = (res && res.data) || {};
      state.balanceMinor = Number(data.balanceMinor || 0);
      paintBalance();
    });
  }

  function loadLedger() {
    return api('/wallet/transactions?limit=8').then(function (res) {
      var data = (res && res.data) || {};
      state.entries = data.entries || [];
      paintLedger();
    });
  }

  function refresh(silent) {
    return loadWallet().then(loadLedger).catch(function (err) {
      if (err && err.status === 401) {
        signOut();
        if (!silent) showNotice(el.noticeRegister, 'error', 'انتهت الجلسة. أنشئ حسابًا جديدًا.');
        return;
      }
      if (!silent) showNotice(el.noticeTopup, 'error', errorText(err));
    });
  }

  /* ---------- الخطوة 1: إنشاء حساب ---------- */

  function validateRegister(email, name, pass) {
    if (!email) return 'أدخل البريد الإلكتروني.';
    if (!isEmail(email)) return 'صيغة البريد الإلكتروني غير صحيحة.';
    if (name.length < 2 || name.length > 120) return 'الاسم يجب أن يكون من حرفين إلى 120 حرفًا.';
    if (pass.length < 8 || pass.length > 72) return 'كلمة المرور يجب أن تكون من 8 إلى 72 حرفًا.';
    return '';
  }

  function onRegister(event) {
    event.preventDefault();
    clearNotice(el.noticeRegister);

    var email = (el.regEmail.value || '').trim().toLowerCase();
    var name = (el.regName.value || '').trim();
    var pass = el.regPass.value || '';

    var problem = validateRegister(email, name, pass);
    if (problem) { showNotice(el.noticeRegister, 'error', problem); return; }

    setBusy(el.btnRegister, true);
    api('/auth/register', {
      method: 'POST',
      auth: false,
      body: { email: email, fullName: name, password: pass }
    }).then(function (res) {
      var data = (res && res.data) || {};
      if (!data.accessToken) throw new Error('no token');
      state.token = data.accessToken;
      state.email = (data.user && data.user.email) || email;
      persist();
      markRegistered();
      showNotice(el.noticeRegister, 'ok', 'أُنشئ الحساب وفُتحت المحفظة. رصيدك الآن 0.00 ج.م، انتقل إلى الخطوة الثانية.');
      return refresh(true);
    }).catch(function (err) {
      showNotice(el.noticeRegister, 'error', errorText(err, 'register'));
    }).then(function () {
      setBusy(el.btnRegister, false);
    });
  }

  /* ---------- الخطوة 2: الشحن ---------- */

  function onTopUp() {
    if (!state.token) return;
    clearNotice(el.noticeTopup);

    var amount = readAmount(el.topupAmount.value);
    if (amount.problem) { showNotice(el.noticeTopup, 'error', amount.problem); return; }

    setBusy(el.btnTopup, true);
    state.balanceBeforePay = state.balanceMinor;

    api('/topups', { method: 'POST', body: { amountMinor: amount.minor } }).then(function (res) {
      var data = (res && res.data) || {};
      state.payUrl = data.paymentUrl || '';
      if (!state.payUrl) throw new Error('no payment url');
      el.payPending.hidden = false;
      showNotice(el.noticeTopup, 'info', 'أُنشئ طلب الشحن. أكمل الدفع في التبويب الجديد ثم ارجع إلى هذه الصفحة.');
      var win = window.open(state.payUrl, '_blank');
      if (win) { try { win.opener = null; } catch (e) { /* تجاهل */ } }
      else {
        showNotice(el.noticeTopup, 'info', 'المتصفح منع فتح التبويب. استخدم زر «إعادة فتح صفحة الدفع» بالأسفل.');
      }
      startPolling();
    }).catch(function (err) {
      showNotice(el.noticeTopup, 'error', errorText(err, 'topup'));
    }).then(function () {
      setBusy(el.btnTopup, false);
    });
  }

  function startPolling() {
    stopPolling();
    var tries = 0;
    state.pollTimer = window.setInterval(function () {
      tries++;
      if (tries > POLL_TRIES) { stopPolling(); return; }
      refresh(true).then(function () {
        if (state.balanceMinor > state.balanceBeforePay) {
          stopPolling();
          el.payPending.hidden = true;
          setStep(el.stepTransfer, 'active');
          el.btnTransfer.disabled = false;
          showNotice(el.noticeTopup, 'ok', 'وصل الشحن. الرصيد الآن ' + money(state.balanceMinor) + ' ج.م. انتقل إلى الخطوة الثالثة.');
        }
      });
    }, POLL_MS);
  }

  function stopPolling() {
    if (state.pollTimer) {
      window.clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function onRecheck() {
    clearNotice(el.noticeTopup);
    setBusy(el.btnRecheck, true);
    refresh(true).then(function () {
      if (state.balanceMinor > state.balanceBeforePay) {
        stopPolling();
        el.payPending.hidden = true;
        setStep(el.stepTransfer, 'active');
        el.btnTransfer.disabled = false;
        showNotice(el.noticeTopup, 'ok', 'وصل الشحن. الرصيد الآن ' + money(state.balanceMinor) + ' ج.م. انتقل إلى الخطوة الثالثة.');
      } else {
        showNotice(el.noticeTopup, 'info', 'لم يصل الشحن بعد. تأكد من الضغط على «ادفع» في صفحة الدفع ثم أعد المحاولة.');
      }
    }).catch(function (err) {
      showNotice(el.noticeTopup, 'error', errorText(err));
    }).then(function () {
      setBusy(el.btnRecheck, false);
    });
  }

  function onReopen() {
    if (!state.payUrl) return;
    var win = window.open(state.payUrl, '_blank');
    if (win) { try { win.opener = null; } catch (e) { /* تجاهل */ } }
    else showNotice(el.noticeTopup, 'error', 'المتصفح منع فتح التبويب. اسمح بالنوافذ المنبثقة لهذا الموقع.');
  }

  /* ---------- الخطوة 3: التحويل ---------- */

  function isRecipientMissing(err) {
    return err && err.status === 422 && /could not be completed/i.test(String((err.body || {}).message || ''));
  }

  function transferOnce(email, amountMinor) {
    return api('/wallet/transfers', {
      method: 'POST',
      body: { recipientEmail: email, amountMinor: amountMinor, idempotencyKey: newKey() }
    }).then(function (res) { return (res && res.data) || {}; });
  }

  function createRecipient(email) {
    return api('/auth/register', {
      method: 'POST',
      auth: false,
      body: { email: email, fullName: 'حساب تجريبي للمستلم', password: 'Demo-' + randomHex(8) }
    }).catch(function (err) {
      if (err && err.status === 409) return null;
      throw err;
    });
  }

  function onTransfer(event) {
    event.preventDefault();
    clearNotice(el.noticeTransfer);
    if (!state.token) {
      showNotice(el.noticeTransfer, 'error', 'أنشئ حسابًا أولًا من الخطوة الأولى.');
      return;
    }

    var to = (el.trEmail.value || '').trim().toLowerCase();
    if (!isEmail(to)) { showNotice(el.noticeTransfer, 'error', 'أدخل بريدًا إلكترونيًا صحيحًا للمستلم.'); return; }
    if (to === state.email) { showNotice(el.noticeTransfer, 'error', 'لا يمكن التحويل إلى المحفظة نفسها. استخدم بريدًا آخر.'); return; }

    var amount = readAmount(el.trAmount.value);
    if (amount.problem) { showNotice(el.noticeTransfer, 'error', amount.problem); return; }
    if (state.balanceMinor < amount.minor) {
      showNotice(el.noticeTransfer, 'error', 'الرصيد لا يكفي هذا المبلغ. رصيدك الآن ' + money(state.balanceMinor) + ' ج.م، اشحن المحفظة من الخطوة الثانية أولًا.');
      return;
    }

    setBusy(el.btnTransfer, true);

    transferOnce(to, amount.minor).catch(function (err) {
      if (!isRecipientMissing(err)) throw err;
      showNotice(el.noticeTransfer, 'info', 'لا يوجد حساب بهذا البريد. جارٍ إنشاء حساب تجريبي للمستلم…');
      return createRecipient(to).then(function () { return transferOnce(to, amount.minor); });
    }).then(function (data) {
      showNotice(el.noticeTransfer, 'ok', 'تم التحويل. رصيدك الآن ' + money(data.senderBalanceAfterMinor) + ' ج.م، والقيد ظاهر في الدفتر.');
      setStep(el.stepTransfer, 'done');
      el.btnTransfer.disabled = false;
      return refresh(true);
    }).catch(function (err) {
      showNotice(el.noticeTransfer, 'error', errorText(err, 'transfer'));
    }).then(function () {
      setBusy(el.btnTransfer, false);
    });
  }

  /* ---------- الجلسة ---------- */

  function persist() {
    try {
      window.sessionStorage.setItem(STORE, JSON.stringify({ token: state.token, email: state.email }));
    } catch (e) { /* التخزين المحلي قد يكون معطّلًا */ }
  }

  function restore() {
    try {
      var raw = window.sessionStorage.getItem(STORE);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (data && data.token) {
        state.token = data.token;
        state.email = data.email || null;
      }
    } catch (e) { /* تجاهل */ }
  }

  function signOut() {
    state.token = null;
    state.email = null;
    state.payUrl = null;
    try { window.sessionStorage.removeItem(STORE); } catch (e) { /* تجاهل */ }
    markAnonymous();
  }

  /* ---------- التشغيل ---------- */

  function boot() {
    el = {
      form: $('form-register'),
      regEmail: $('reg-email'),
      regName: $('reg-name'),
      regPass: $('reg-pass'),
      btnRegister: $('btn-register'),
      summary: $('account-summary'),
      accountEmail: $('account-email'),
      btnReset: $('btn-reset'),
      noticeRegister: $('notice-register'),
      stepRegister: $('step-register'),
      stepTopup: $('step-topup'),
      stepTransfer: $('step-transfer'),
      balance: $('balance'),
      balanceInline: $('balance-inline'),
      btnTopup: $('btn-topup'),
      topupAmount: $('topup-amount'),
      payPending: $('pay-pending'),
      btnRecheck: $('btn-recheck'),
      btnReopen: $('btn-reopen'),
      noticeTopup: $('notice-topup'),
      formTransfer: $('form-transfer'),
      trEmail: $('tr-email'),
      trAmount: $('tr-amount'),
      btnTransfer: $('btn-transfer'),
      noticeTransfer: $('notice-transfer'),
      factEmail: $('fact-email'),
      count: $('fact-count'),
      hint: $('ledger-hint'),
      list: $('ledger-list')
    };

    el.trEmail.value = 'demo-recipient-' + randomHex(3) + '@example.com';
    paintBalance();
    paintLedger();

    el.form.addEventListener('submit', onRegister);
    el.formTransfer.addEventListener('submit', onTransfer);
    el.btnTopup.addEventListener('click', onTopUp);
    el.btnRecheck.addEventListener('click', onRecheck);
    el.btnReopen.addEventListener('click', onReopen);
    el.btnReset.addEventListener('click', function () {
      clearNotice(el.noticeRegister);
      clearNotice(el.noticeTopup);
      clearNotice(el.noticeTransfer);
      signOut();
      el.form.reset();
    });

    restore();
    if (state.token) {
      markRegistered();
      refresh(true).then(function () {
        if (state.balanceMinor > 0) {
          setStep(el.stepTransfer, 'active');
          el.btnTransfer.disabled = false;
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
