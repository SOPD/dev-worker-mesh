(function () {
  'use strict';

  var byId = function (id) { return document.getElementById(id); };
  var loginView = byId('login-view');
  var loginForm = byId('login-form');
  var passphrase = byId('passphrase');
  var loginError = byId('login-error');
  var appView = byId('app-view');
  var connectionState = byId('connection-state');
  var connectionText = byId('connection-text');
  var globalMessage = byId('global-message');
  var logoutButton = byId('logout-button');
  var refreshButton = byId('overview-refresh');
  var mainPanels = byId('main-panels');
  var overviewSection = byId('overview-section');
  var overviewBody = byId('overview-body');
  var listenerInfo = byId('listener-info');
  var listenerHost = byId('listener-host');
  var listenerPort = byId('listener-port');
  var listenerSubmit = byId('listener-submit');
  var listenerError = byId('listener-error');
  var listenerConfirm = byId('listener-confirm');
  var listenerConfirmText = byId('listener-confirm-text');
  var listenerConfirmOk = byId('listener-confirm-ok');
  var listenerConfirmCancel = byId('listener-confirm-cancel');
  var listenerSwitched = byId('listener-switched');
  var listenerSwitchedBody = byId('listener-switched-body');
  var tokenSection = byId('token-section');
  var tokenStatus = byId('token-status');
  var tokenRotate = byId('token-rotate');
  var tokenReveal = byId('token-reveal');
  var tokenConfirm = byId('token-confirm');
  var tokenConfirmOk = byId('token-confirm-ok');
  var tokenConfirmCancel = byId('token-confirm-cancel');
  var tokenBanner = byId('token-banner');
  var tokenBannerHint = byId('token-banner-hint');
  var tokenValue = byId('token-value');
  var tokenCopy = byId('token-copy');
  var tokenHide = byId('token-hide');
  var tokenBack = byId('token-back');
  var linkSection = byId('link-section');
  var linkStatus = byId('link-status');
  var linkReveal = byId('link-reveal');
  var linkRotate = byId('link-rotate');
  var linkConfirm = byId('link-confirm');
  var linkConfirmOk = byId('link-confirm-ok');
  var linkConfirmCancel = byId('link-confirm-cancel');
  var linkResult = byId('link-result');
  var linkValue = byId('link-value');
  var linkCopy = byId('link-copy');
  var linkHide = byId('link-hide');
  var peersSection = byId('peers-section');
  var peersList = byId('peers-list');
  var peersEmpty = byId('peers-empty');
  var peerError = byId('peer-error');
  var peerBaseUrl = byId('peer-baseurl');
  var peerLinkToken = byId('peer-linktoken');
  var peerAdd = byId('peer-add');
  var blocksSection = byId('blocks-section');
  var blocksList = byId('blocks-list');
  var blocksEmpty = byId('blocks-empty');
  var blockError = byId('block-error');
  var blockKind = byId('block-kind');
  var blockValue = byId('block-value');
  var blockAdd = byId('block-add');
  var auditSection = byId('audit-section');
  var auditList = byId('audit-list');
  var auditEmpty = byId('audit-empty');
  var auditMore = byId('audit-more');

  var VIA_LABELS = { web: '网页', 'dsh-tab': 'DSH 标签页', agent: '代理', system: '系统' };
  var BLOCK_KIND_LABELS = { ip: 'IP 地址', nodeId: '节点 ID' };
  var AUDIT_SAFE_KEYS = ['taskId', 'nodeId', 'resourceId', 'kind', 'target', 'result', 'ok', 'reason', 'name', 'scope', 'host', 'port', 'accepted', 'changeType', 'workflowId', 'credentialRef', 'count'];
  var AUDIT_SHORT_KEYS = { taskId: true, nodeId: true, resourceId: true };
  var AUDIT_LIMIT = 100;
    var LISTENER_CONSEQUENCES = '切换监听后的影响：\n· 当前所有网页会话立即失效，需要到新地址重新登录；\n· 节点网页在新地址生效前无法访问；\n· 已关联节点之间的连接不受影响。';
  var TOKEN_HINT_ROTATE = '请立即保存这个新的访问口令：当前所有网页会话已注销。隐藏后还可以用「显示访问口令」重新查看。';
  var TOKEN_HINT_REVEAL = '当前访问口令只显示在这个页面上，隐藏后随时可以重新显示；每次显示都会写入操作审计。';

  var state = {
    authenticated: false,
    switched: false,
    overview: null,
    listenerEdited: false,
    auditOffset: 0,
    auditLoaded: false,
  };

  function show(el, visible) { el.hidden = !visible; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function text(value) { return value === undefined || value === null ? '' : String(value); }
  function array(value) { return Array.isArray(value) ? value : []; }
  function el(tag, className, value) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  }
  function div(className, value) { return el('div', className, value); }
  function span(className, value) { return el('span', className, value); }
  function p(className, value) { return el('p', className, value); };
  function badge(value, className) { return span('badge ' + (className || ''), value); }
  function shortId(value) { var raw = text(value); return raw.length > 8 ? raw.slice(0, 8) : raw; }
  function formatShortTime(value) {
    if (!value) return '';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return text(value);
    return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function errorText(data, fallback) {
    if (data && data.error) {
      if (typeof data.error === 'string') return data.error;
      if (typeof data.error.message === 'string') return data.error.message;
    }
    return data && typeof data.message === 'string' ? data.message : fallback;
  }
  function errorCode(data) {
    return data && data.error && typeof data.error === 'object' ? data.error.code : data && data.code;
  }
  function linkOrText(parent, url, className) {
    if (/^https?:\/\//i.test(url)) {
      var a = el('a', className || '', url);
      a.href = url;
      a.rel = 'noopener';
      parent.appendChild(a);
      return;
    }
    parent.appendChild(span('row-meta', url));
  }

  async function request(path, options) {
    if (state.switched) throw new Error('监听地址切换已受理，本页面不再发起新请求。');
    var opts = options || {};
    opts.credentials = 'same-origin';
    var headers = Object.assign({}, opts.headers || {});
    if (typeof opts.body === 'string' && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    opts.headers = headers;
    var response;
    try {
      response = await fetch(path, opts);
    } catch (_) {
      var networkError = new Error('无法连接服务，请检查网络或稍后重试');
      networkError.status = 0;
      throw networkError;
    }
    var data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok || data.ok === false) {
      var error = new Error(errorText(data, '请求失败，请稍后重试'));
      error.status = response.status;
      error.code = errorCode(data);
      throw error;
    }
    return data;
  }

  function setConnection(online, message) {
    connectionState.className = 'connection ' + (online ? 'online' : 'offline');
    connectionText.textContent = message || (online ? '已连接' : '连接中断');
  }
  function setGlobalMessage(message, tone) {
    globalMessage.textContent = message || '';
    globalMessage.className = 'notice' + (tone ? ' ' + tone : '');
    show(globalMessage, Boolean(message));
  }
  function setFormError(node, message) {
    node.textContent = message || '';
    show(node, Boolean(message));
  }
  function showApp() {
    state.authenticated = true;
    show(loginView, false);
    show(appView, true);
    setConnection(true, '已连接');
  }
  function showLogin(message) {
    state.authenticated = false;
    closeConfirmBoxes();
    show(appView, false);
    show(loginView, true);
    setConnection(false, '需要登录');
    setFormError(loginError, message || '');
  }
  function handleAuthError(error) {
    if (error && error.status === 401) {
      showLogin('登录已失效，请重新输入访问口令。');
      return true;
    }
    return false;
  }
  function closeConfirmBoxes() {
    show(tokenConfirm, false);
    show(linkConfirm, false);
    show(listenerConfirm, false);
  }
  function showAccessSecret(value, mode) {
    tokenValue.textContent = value;
    tokenBannerHint.textContent = mode === 'rotate' ? TOKEN_HINT_ROTATE : TOKEN_HINT_REVEAL;
    tokenBack.hidden = mode !== 'rotate';
    show(tokenBanner, true);
  }
  function hideAccessSecret() {
    tokenValue.textContent = '';
    tokenBannerHint.textContent = '';
    tokenBack.hidden = true;
    show(tokenBanner, false);
  }
  function hideLinkSecret() {
    linkValue.textContent = '';
    show(linkResult, false);
  }
  function armButton(button, run, confirmLabel) {
    if (button.getAttribute('data-armed') === '1') {
      button.setAttribute('data-armed', '0');
      button.classList.remove('armed');
      button.textContent = button.getAttribute('data-label') || confirmLabel;
      run();
      return;
    }
    var original = button.textContent;
    button.setAttribute('data-armed', '1');
    button.setAttribute('data-label', original);
    button.classList.add('armed');
    button.textContent = confirmLabel;
    window.setTimeout(function () {
      if (button.getAttribute('data-armed') !== '1') return;
      button.setAttribute('data-armed', '0');
      button.classList.remove('armed');
      button.textContent = original;
    }, 5000);
  }
  function withBusy(button, task) {
    if (button.disabled) return Promise.resolve();
    button.disabled = true;
    return Promise.resolve().then(task).finally(function () { button.disabled = false; });
  }

  function overviewLine(key, valueNodes) {
    var line = div('overview-line');
    line.appendChild(span('overview-key', key));
    if (Array.isArray(valueNodes)) valueNodes.forEach(function (node) { line.appendChild(node); });
    else if (valueNodes && valueNodes.tagName) line.appendChild(valueNodes);
    else line.appendChild(span('', text(valueNodes)));
    return line;
  }
  function renderOverview(data) {
    clear(overviewBody);
    var node = data.node || {};
    var listener = data.listener || {};
    var config = data.config || {};
    overviewBody.appendChild(overviewLine('节点', [span('', text(node.name) || '未命名节点'), badge('ID ' + shortId(node.id), 'info')]));
    var listenerBadges = [listener.running === true ? badge('监听运行中', 'ok') : badge('监听未运行', 'bad')];
    if (listener.error) listenerBadges.push(badge(String(listener.error).slice(0, 160), 'warn'));
    overviewBody.appendChild(overviewLine('监听', listenerBadges));
    overviewBody.appendChild(overviewLine('配置修订', config.pending === true ? [badge('存在未应用的配置变更', 'warn')] : [badge('配置已同步', 'ok')]));
    overviewBody.appendChild(overviewLine('访问口令', data.tokenConfigured === true ? badge('已配置', 'ok') : badge('未配置', 'warn')));
    overviewBody.appendChild(overviewLine('互联口令', data.linkTokenConfigured === true ? badge('已配置', 'ok') : badge('未配置', 'warn')));
    tokenStatus.textContent = data.tokenConfigured === true ? '访问口令已配置。轮换后旧口令立即失效。' : '当前未配置访问口令，仅环回地址可免口令访问。';
    linkStatus.textContent = data.linkTokenConfigured === true ? '互联口令已配置。轮换不影响已完成的节点关联。' : '当前未配置互联口令，节点无法接受新的关联请求。';
    renderListenerPanel(listener);
  }
  function renderListenerPanel(listener) {
    clear(listenerInfo);
    listenerInfo.appendChild(div('hint', '当前监听：' + (text(listener.host) || '未知') + ':' + (text(listener.port) || '未知')));
    var urls = array(listener.urls);
    if (listener.localUrl) urls = [listener.localUrl].concat(urls.filter(function (url) { return url !== listener.localUrl; }));
    if (urls.length) {
      var box = div('urls');
      urls.forEach(function (url) { linkOrText(box, url); });
      listenerInfo.appendChild(box);
    }
    if (!state.listenerEdited) {
      listenerHost.value = text(listener.host);
      listenerPort.value = text(listener.port);
    }
  }
  function newListenerAddress(listener) {
    var rawHost = text(listener && listener.host);
    var port = text(listener && listener.port);
    var wildcard = rawHost === '' || rawHost === '*' || rawHost === '0.0.0.0' || rawHost === '::';
    var host = wildcard ? String((window.location && window.location.hostname) || 'localhost') : rawHost;
    if (host.indexOf(':') >= 0 && host.indexOf('[') !== 0) host = '[' + host + ']';
    return { host: host, port: port, url: 'http://' + host + ':' + port + '/settings' };
  }
  function renderSwitched(listener) {
    state.switched = true;
    var address = newListenerAddress(listener);
    clear(listenerSwitchedBody);
        listenerSwitchedBody.appendChild(p('', '节点正在切换到新监听地址。节点网页与任务中心都将通过新地址提供，需要你在新地址重新登录。'));
    var line = div('overview-line');
    line.appendChild(span('overview-key', '新地址'));
    var a = el('a', 'switched-link', address.url);
    a.href = address.url;
    a.rel = 'noopener';
    line.appendChild(a);
    listenerSwitchedBody.appendChild(line);
    listenerSwitchedBody.appendChild(p('hint', '如果浏览器提示无法访问，请确认端口没有被防火墙占用；节点协议端口也会一起变化，关联节点可能需要更新地址。'));
    show(mainPanels, false);
    show(listenerSwitched, true);
    setConnection(false, '正在切换监听地址');
    setGlobalMessage('监听变更已受理（202）。', 'ok');
  }

  async function loadOverview() {
    if (state.switched) return;
    try {
      var data = await request('/api/settings/overview');
      state.overview = data;
      renderOverview(data);
    } catch (error) {
      if (handleAuthError(error)) return;
      setGlobalMessage('读取概览失败：' + error.message, 'err');
    }
  }
  function peerRow(peer) {
    var row = el('div', 'row');
    var main = div('row-main');
    var discovery = peer.discovery || {};
    main.appendChild(span('row-title', text(discovery.name) || '未命名节点'));
    var meta = div('row-meta');
    meta.appendChild(span('mono', '节点 ' + shortId(peer.nodeId)));
    main.appendChild(meta);
    if (peer.baseUrl) { var link = div('row-meta'); linkOrText(link, text(peer.baseUrl)); main.appendChild(link); }
    var problem = text(peer.discoveryError) || text(peer.lastError);
    if (problem) main.appendChild(span('row-meta', problem.slice(0, 200)));
    row.appendChild(main);
    var badges = div('row-meta');
    badges.appendChild(badge(peer.online === true ? '在线' : '离线', peer.online === true ? 'ok' : 'warn'));
    badges.appendChild(badge(peer.source === 'manual' ? '手动关联' : '已关联', ''));
    if (peer.credentialConfigured) badges.appendChild(badge('出站凭据', 'info'));
    row.appendChild(badges);
    var actions = div('row-actions');
    var test = el('button', 'btn secondary', '测试');
    test.type = 'button';
    test.addEventListener('click', function () {
      withBusy(test, async function () {
        test.textContent = '正在测试…';
        try {
          await request('/api/settings/peers/' + encodeURIComponent(peer.nodeId) + '/test', { method: 'POST', body: '{}' });
          setGlobalMessage('节点连通性测试已执行。', 'ok');
          await loadPeers();
        } catch (error) {
          if (!handleAuthError(error)) setGlobalMessage('节点测试失败：' + error.message, 'err');
        }
        test.textContent = '测试';
      });
    });
    var remove = el('button', 'btn danger', '移除');
    remove.type = 'button';
    remove.addEventListener('click', function () {
      armButton(remove, function () {
        withBusy(remove, async function () {
          try {
            await request('/api/settings/peers/' + encodeURIComponent(peer.nodeId) + '/remove', { method: 'POST', body: '{}' });
            setGlobalMessage('节点关联已移除。', 'ok');
            await loadPeers();
          } catch (error) {
            if (!handleAuthError(error)) setGlobalMessage('移除关联失败：' + error.message, 'err');
          }
        });
      }, '确认移除？');
    });
    actions.appendChild(test);
    actions.appendChild(remove);
    row.appendChild(actions);
    return row;
  }
  async function loadPeers() {
    if (state.switched) return;
    try {
      var data = await request('/api/settings/peers');
      var peers = array(data.peers);
      clear(peersList);
      show(peersEmpty, peers.length === 0);
      peers.forEach(function (peer) { peersList.appendChild(peerRow(peer)); });
    } catch (error) {
      if (handleAuthError(error)) return;
      setFormError(peerError, '读取节点关联失败：' + error.message);
    }
  }
  function blockRow(block) {
    var row = el('div', 'row');
    var main = div('row-main');
    var title = div('row-title');
    title.appendChild(badge(BLOCK_KIND_LABELS[block.kind] || text(block.kind), 'info'));
    title.appendChild(span('mono', ' ' + text(block.value)));
    main.appendChild(title);
    if (block.createdAt) main.appendChild(span('row-meta', '添加于 ' + formatShortTime(block.createdAt)));
    row.appendChild(main);
    var actions = div('row-actions');
    var remove = el('button', 'btn danger', '解除屏蔽');
    remove.type = 'button';
    remove.addEventListener('click', function () {
      armButton(remove, function () {
        withBusy(remove, async function () {
          try {
            await request('/api/settings/blocks/remove', { method: 'POST', body: JSON.stringify({ kind: block.kind, value: block.value }) });
            setGlobalMessage('屏蔽条目已解除。', 'ok');
            await loadBlocks();
          } catch (error) {
            if (!handleAuthError(error)) setFormError(blockError, '解除屏蔽失败：' + error.message);
          }
        });
      }, '确认解除？');
    });
    actions.appendChild(remove);
    row.appendChild(actions);
    return row;
  }
  async function loadBlocks() {
    if (state.switched) return;
    try {
      var data = await request('/api/settings/blocks');
      var blocks = array(data.blocks);
      clear(blocksList);
      show(blocksEmpty, blocks.length === 0);
      blocks.forEach(function (block) { blocksList.appendChild(blockRow(block)); });
    } catch (error) {
      if (handleAuthError(error)) return;
      setFormError(blockError, '读取屏蔽列表失败：' + error.message);
    }
  }
  function auditSummary(params) {
    if (!params || typeof params !== 'object') return '';
    var parts = [];
    for (var i = 0; i < AUDIT_SAFE_KEYS.length; i++) {
      var key = AUDIT_SAFE_KEYS[i];
      if (!Object.prototype.hasOwnProperty.call(params, key)) continue;
      var value = params[key];
      if (value === undefined || value === null) continue;
      var shown = typeof value === 'object' ? JSON.stringify(value) : String(value);
      if (AUDIT_SHORT_KEYS[key]) shown = shortId(shown);
      parts.push(key + '=' + shown.slice(0, 120));
    }
    return parts.join('  ');
  }
  function auditRow(record) {
    var row = el('div', 'row');
    var main = div('row-main');
    main.appendChild(span('row-title', text(record.action) || '未知动作'));
    var meta = div('row-meta');
    meta.appendChild(span('', formatShortTime(record.at) + ' · ' + (VIA_LABELS[record.via] || text(record.via) || '未知来源') + ' · ' + (text(record.principal) || '操作者')));
    var summary = auditSummary(record.params);
    if (summary) meta.appendChild(span('mono', summary));
    main.appendChild(meta);
    row.appendChild(main);
    return row;
  }
  async function loadAudit(reset) {
    if (state.switched) return;
    var offset = reset ? 0 : state.auditOffset;
    try {
      var data = await request('/api/settings/audit?limit=' + AUDIT_LIMIT + '&offset=' + offset);
      var records = array(data.records);
      if (reset) { clear(auditList); state.auditOffset = 0; state.auditLoaded = false; }
      records.forEach(function (record) { auditList.appendChild(auditRow(record)); });
      state.auditOffset = offset + records.length;
      state.auditLoaded = true;
      show(auditEmpty, state.auditOffset === 0);
      show(auditMore, records.length === AUDIT_LIMIT);
    } catch (error) {
      if (handleAuthError(error)) return;
      if (!state.auditLoaded) setGlobalMessage('读取操作审计失败：' + error.message, 'err');
      else setGlobalMessage('加载更多审计失败：' + error.message, 'err');
    }
  }
  function loadAll() {
    loadOverview();
    loadPeers();
    loadBlocks();
    loadAudit(true);
  }

  function copyText(codeNode, button) {
    var value = codeNode.textContent;
    if (!value) return;
    var feedback = function (ok) {
      button.textContent = ok ? '已复制' : '复制失败，请手动复制';
      window.setTimeout(function () { button.textContent = '复制'; }, 2500);
    };
    var clipboard = window.navigator && window.navigator.clipboard;
    if (clipboard && clipboard.writeText) {
      clipboard.writeText(value).then(function () { feedback(true); }, function () { feedback(false); });
      return;
    }
    feedback(false);
  }
  function collectListener() {
    var host = text(listenerHost.value).trim();
    var portText = text(listenerPort.value).trim();
    if (!host) { setFormError(listenerError, '请填写监听地址。'); return null; }
    if (/\s/.test(host)) { setFormError(listenerError, '监听地址不能包含空格。'); return null; }
    if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
      setFormError(listenerError, '监听端口必须是 1 到 65535 的数字。');
      return null;
    }
    setFormError(listenerError, '');
    return { host: host, port: Number(portText) };
  }
  async function submitListener() {
    var target = collectListener();
    if (!target) return;
    var body = { host: target.host, port: target.port };
    show(listenerConfirm, false);
    try {
      var data = await request('/api/settings/listener', { method: 'POST', body: JSON.stringify(body) });
      state.listenerEdited = false;
      renderSwitched(data.listener || {});
    } catch (error) {
      if (handleAuthError(error)) return;
      if (error.code === 'CONFIG_PENDING') {
        setFormError(listenerError, '节点存在未应用的配置变更，请先在 DSH 节点配置里处理完再切换监听。');
        loadOverview();
      } else {
        setFormError(listenerError, '监听变更失败：' + error.message);
      }
    }
  }
  listenerSubmit.addEventListener('click', function () {
    if (!collectListener()) return;
    listenerConfirmText.textContent = LISTENER_CONSEQUENCES;
    show(listenerConfirm, true);
  });
  listenerConfirmCancel.addEventListener('click', function () { show(listenerConfirm, false); });
  listenerConfirmOk.addEventListener('click', function () { withBusy(listenerConfirmOk, submitListener); });
  listenerHost.addEventListener('input', function () { state.listenerEdited = true; });
  listenerPort.addEventListener('input', function () { state.listenerEdited = true; });

  tokenRotate.addEventListener('click', function () { setGlobalMessage(''); show(tokenConfirm, true); });
  tokenConfirmCancel.addEventListener('click', function () { show(tokenConfirm, false); });
  tokenConfirmOk.addEventListener('click', function () {
    withBusy(tokenConfirmOk, async function () {
      try {
        var data = await request('/api/settings/access-token/rotate', { method: 'POST', body: JSON.stringify({ confirm: true }) });
        show(tokenConfirm, false);
        showAccessSecret(text(data.token), 'rotate');
        if (state.overview) {
          state.overview = Object.assign({}, state.overview, { tokenConfigured: true });
          renderOverview(state.overview);
        }
        setGlobalMessage('访问口令已轮换，当前所有网页会话已被注销。请保存页面顶部显示的新口令。', 'warn');
      } catch (error) {
        if (handleAuthError(error)) return;
        show(tokenConfirm, false);
        setGlobalMessage('轮换访问口令失败：' + error.message, 'err');
      }
    });
  });
  tokenCopy.addEventListener('click', function () { copyText(tokenValue, tokenCopy); });
  tokenReveal.addEventListener('click', function () {
    withBusy(tokenReveal, async function () {
      try {
        var data = await request('/api/settings/access-token/reveal', { method: 'POST', body: JSON.stringify({}) });
        showAccessSecret(text(data.token), 'reveal');
        setGlobalMessage('', '');
      } catch (error) {
        if (!handleAuthError(error)) setGlobalMessage('显示访问口令失败：' + error.message, 'err');
      }
    });
  });
  tokenHide.addEventListener('click', function () { hideAccessSecret(); });
  tokenBack.addEventListener('click', function () {
    hideAccessSecret();
    showLogin('访问口令已轮换，请使用新口令登录。');
  });

  linkReveal.addEventListener('click', function () {
    withBusy(linkReveal, async function () {
      try {
        var data = await request('/api/settings/link-token/reveal', { method: 'POST', body: JSON.stringify({}) });
        linkValue.textContent = text(data.token);
        show(linkResult, true);
        setGlobalMessage('', '');
      } catch (error) {
        if (!handleAuthError(error)) setGlobalMessage('显示互联口令失败：' + error.message, 'err');
      }
    });
  });
  linkRotate.addEventListener('click', function () { setGlobalMessage(''); show(linkConfirm, true); });
  linkConfirmCancel.addEventListener('click', function () { show(linkConfirm, false); });
  linkConfirmOk.addEventListener('click', function () {
    withBusy(linkConfirmOk, async function () {
      try {
        var data = await request('/api/settings/link-token/rotate', { method: 'POST', body: JSON.stringify({ confirm: true }) });
        show(linkConfirm, false);
        linkValue.textContent = text(data.token);
        show(linkResult, true);
        if (state.overview) {
          state.overview = Object.assign({}, state.overview, { linkTokenConfigured: true });
          renderOverview(state.overview);
        }
        setGlobalMessage('互联口令已轮换。已有节点关联与凭据不受影响，新关联需要提供新口令。', 'ok');
      } catch (error) {
        if (handleAuthError(error)) return;
        show(linkConfirm, false);
        setGlobalMessage('轮换互联口令失败：' + error.message, 'err');
      }
    });
  });
  linkCopy.addEventListener('click', function () { copyText(linkValue, linkCopy); });
  linkHide.addEventListener('click', function () {
    hideLinkSecret();
  });

  var loginButton = byId('login-button');

  peerAdd.addEventListener('click', function () {
    withBusy(peerAdd, async function () {
      var url = text(peerBaseUrl.value).trim();
      var token = text(peerLinkToken.value);
      peerLinkToken.value = '';
      setFormError(peerError, '');
      if (!/^https?:\/\//i.test(url)) { setFormError(peerError, '请输入以 http:// 或 https:// 开头的完整节点地址。'); return; }
      if (!token) { setFormError(peerError, '请输入对方节点的互联口令。'); return; }
      try {
        await request('/api/settings/peers', { method: 'POST', body: JSON.stringify({ baseUrl: url, linkToken: token }) });
        peerBaseUrl.value = '';
        setGlobalMessage('节点关联已添加，可点击「测试」确认连通性。', 'ok');
        await loadPeers();
      } catch (error) {
        if (handleAuthError(error)) return;
        setFormError(peerError, '添加关联失败：' + error.message);
      }
    });
  });

  blockAdd.addEventListener('click', function () {
    withBusy(blockAdd, async function () {
      var kind = text(blockKind.value) || 'ip';
      var value = text(blockValue.value).trim();
      setFormError(blockError, '');
      if (!value) { setFormError(blockError, '请输入要屏蔽的 IP 地址或节点 ID。'); return; }
      try {
        await request('/api/settings/blocks', { method: 'POST', body: JSON.stringify({ kind: kind, value: value }) });
        blockValue.value = '';
        setGlobalMessage('屏蔽条目已添加，仅拦截节点协议请求。', 'ok');
        await loadBlocks();
      } catch (error) {
        if (handleAuthError(error)) return;
        setFormError(blockError, '添加屏蔽失败：' + error.message);
      }
    });
  });

  auditMore.addEventListener('click', function () { withBusy(auditMore, function () { return loadAudit(false); }); });

  refreshButton.addEventListener('click', function () {
    withBusy(refreshButton, async function () {
      setGlobalMessage('', '');
      loadAll();
    });
  });

  logoutButton.addEventListener('click', function () {
    withBusy(logoutButton, async function () {
      try { await request('/api/logout', { method: 'POST', body: JSON.stringify({}) }); } catch (_) {}
      hideAccessSecret();
      hideLinkSecret();
      showLogin('已登出。');
    });
  });

  loginForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var value = text(passphrase.value);
    passphrase.value = '';
    setFormError(loginError, '');
    withBusy(loginButton, async function () {
      loginButton.textContent = '正在登录…';
      try {
        await request('/api/login', { method: 'POST', body: JSON.stringify({ passphrase: value }) });
        showApp();
        loadAll();
      } catch (error) {
        setFormError(loginError, '登录失败：' + error.message);
      }
      loginButton.textContent = '登录';
    });
  });

  (async function init() {
    try {
      var response = await fetch('/api/status', { credentials: 'same-origin' });
      var data = await response.json();
      if (data.authenticated) {
        showApp();
        loadAll();
      } else {
        showLogin();
      }
    } catch (_) {
      showLogin('无法连接服务，请稍后刷新重试');
    }
  })();
})();
