(function () {
  'use strict';

  var byId = function (id) { return document.getElementById(id); };
  var loginView = byId('login-view');
  var appView = byId('app-view');
  var loginForm = byId('login-form');
  var passphrase = byId('passphrase');
  var loginButton = byId('login-button');
  var loginError = byId('login-error');
  var connectionState = byId('connection-state');
  var connectionText = byId('connection-text');
  var globalMessage = byId('global-message');
  var refreshButton = byId('refresh-button');
  var searchInput = byId('search-input');
  var statusFilter = byId('status-filter');
  var resultCount = byId('result-count');
  var workspace = byId('workspace');
  var listError = byId('list-error');
  var taskList = byId('task-list');
  var listPane = byId('list-pane');
  var listEmpty = byId('list-empty');
  var listEmptyText = byId('list-empty-text');
  var detailPane = byId('detail-pane');
  var detailPlaceholder = byId('detail-placeholder');
  var detailContent = byId('detail-content');
  var openComposerButton = byId('open-composer');
  var composer = byId('task-composer');
  var taskForm = byId('task-form');
  var taskTitle = byId('task-title');
  var taskDescription = byId('task-description');
  var taskTargetNode = byId('task-target-node');
  var taskWorkflowName = byId('task-workflow-name');
  var composerError = byId('composer-error');
  var submitTaskButton = byId('submit-task');
  var cancelTaskButton = byId('cancel-task');

  var FILE_ROLE_LABELS = { input: '输入文件', output: '输出文件', file: '文件' };
  var MODE_LABELS = { local: '本机执行', network: '已转发给已关联节点执行', remote: '本机代远端节点执行' };

  var state = {
    authenticated: false,
    tasks: [],
    counts: null,
    total: 0,
    status: 'all',
    q: '',
    selectedId: null,
    selectedJson: '',
    listLoaded: false,
    tasksJson: '',
    listSeq: 0,
    refreshing: false,
    detailSeq: 0,
    queryTimer: null,
    submittingTask: false,
    composerOpen: false,
    pendingTask: parseTaskFromLocation()
  };

  function parseTaskFromLocation() {
    var path = window.location.pathname || '';
    var match = /^\/tasks\/([^/]+)\/?$/.exec(path);
    var raw = match ? decodeURIComponent(match[1]) : '';
    if (!raw) {
      var params = new URLSearchParams(window.location.search);
      raw = params.get('task') || '';
    }
    return String(raw || '').trim();
  }

  function updateBrowserUrl(taskId) {
    try {
      var next = taskId ? '/tasks/' + encodeURIComponent(taskId) : '/tasks';
      window.history.replaceState(null, '', next);
    } catch (_) {}
  }

  function show(el, visible) { el.hidden = !visible; }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function text(value) { return value === undefined || value === null ? '' : String(value); }
  function el(tag, className, value) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined && value !== null) node.textContent = String(value);
    return node;
  }
  function div(className, value) { return el('div', className, value); }
  function span(className, value) { return el('span', className, value); }
  function p(className, value) { return el('p', className, value); }
  function badge(value, className) { return span('badge ' + (className || ''), value); }
  function workflowMatchBadge(task) {
    if (task.workflowMatched === true) {
      var name = String(task.matchedWorkflowName || '').trim();
      var node = badge('工作流匹配', 'workflow workflow-matched');
      if (name) node.setAttribute('title', '匹配工作流：' + name);
      return node;
    }
    if (task.workflowMatched === false) return badge('未匹配工作流', 'workflow workflow-unmatched');
    return null;
  }
  function array(value) { return Array.isArray(value) ? value : []; }
  function selectedWorkflowText(selected) {
    var parts = [];
    if (selected.workflowName) parts.push(selected.workflowName);
    if (selected.revision !== null && selected.revision !== undefined && selected.revision !== '') parts.push('修订 ' + selected.revision);
    if (selected.nodeId) parts.push('执行节点 ' + selected.nodeId);
    return parts.length ? parts.join(' · ') : '—';
  }
  function prefersReduced() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function errorText(data, fallback) {
    if (data && data.error) {
      if (typeof data.error === 'string') return data.error;
      if (typeof data.error.message === 'string') return data.error.message;
    }
    return data && typeof data.message === 'string' ? data.message : fallback;
  }

  async function request(path, options) {
    var opts = options || {};
    opts.credentials = 'same-origin';
    var headers = Object.assign({}, opts.headers || {});
    if (typeof opts.body === 'string') headers['Content-Type'] = 'application/json';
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
      error.code = data && data.error && typeof data.error === 'object' ? data.error.code : data && data.code;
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

  function setComposerOpen(open) {
    state.composerOpen = Boolean(open);
    show(composer, state.composerOpen);
    openComposerButton.setAttribute('aria-expanded', state.composerOpen ? 'true' : 'false');
    openComposerButton.textContent = state.composerOpen ? '收起提交' : '提交任务';
  }

  function resetComposer() {
    taskForm.reset();
    setFormError(composerError, '');
  }

  function composerValues() {
    var title = taskTitle.value.trim();
    var description = taskDescription.value.trim();
    if (!title) {
      setFormError(composerError, '请输入任务名称');
      taskTitle.focus();
      return null;
    }
    if (!description) {
      setFormError(composerError, '请输入任务描述');
      taskDescription.focus();
      return null;
    }
    var payload = { title: title, description: description };
    var targetNodeId = taskTargetNode ? taskTargetNode.value.trim() : '';
    var workflowName = taskWorkflowName ? taskWorkflowName.value.trim() : '';
    if (targetNodeId) payload.targetNodeId = targetNodeId;
    if (workflowName) payload.workflowName = workflowName;
    return payload;
  }

  function setComposerBusy(busy) {
    state.submittingTask = busy;
    taskTitle.disabled = busy;
    taskDescription.disabled = busy;
    if (taskTargetNode) taskTargetNode.disabled = busy;
    if (taskWorkflowName) taskWorkflowName.disabled = busy;
    submitTaskButton.disabled = busy;
    cancelTaskButton.disabled = busy;
    openComposerButton.disabled = busy;
    taskForm.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  async function submitComposer(event) {
    event.preventDefault();
    if (state.submittingTask) return;
    setFormError(composerError, '');
    var values = composerValues();
    if (!values) return;
    setComposerBusy(true);
    submitTaskButton.textContent = '正在提交…';
    try {
      var data = await request('/api/node-tasks', {
        method: 'POST',
        body: JSON.stringify(values)
      });
      var created = data && data.task;
      var createdId = created && (created.id || created.taskId);
      resetComposer();
      setComposerOpen(false);
      setConnection(true, '已连接');
      setGlobalMessage(createdId ? '任务已提交，正在读取执行进度。' : '任务已提交。', 'ok');
      window.clearTimeout(state.queryTimer);
      state.queryTimer = null;
      state.q = '';
      searchInput.value = '';
      setStatusFilter('all');
      state.pendingTask = '';
      clearSelection(false);
      await refreshAll();
      if (createdId && state.authenticated) selectTask(createdId, { updateUrl: true });
    } catch (error) {
      if (error.status === 401) {
        state.pendingTask = state.selectedId || state.pendingTask;
        showLogin('登录已过期，请重新输入访问口令');
      } else {
        if (!error.status) setConnection(false, '连接中断');
        else if (error.status >= 500) setConnection(false, '服务异常');
        setFormError(composerError, '提交失败：' + error.message);
      }
    } finally {
      setComposerBusy(false);
      submitTaskButton.textContent = '提交任务';
    }
  }

  function formatTime(value) {
    if (!value) return '—';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return text(value) || '—';
    return date.toLocaleString('zh-CN', { hour12: false });
  }
  function formatShortTime(value) {
    if (!value) return '';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return text(value);
    return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function formatBytes(bytes) {
    var value = Number(bytes) || 0;
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    return (value / 1024 / 1024).toFixed(2) + ' MB';
  }

  function formatTaskError(error) {
    if (!error) return '';
    var code = text(error.code);
    var message = text(error.message);
    if (code && message) return code + '：' + message;
    return message || code;
  }

  function showApp() {
    state.authenticated = true;
    show(loginView, false);
    show(appView, true);
    setConnection(true, '已连接');
  }

  function showLogin(message) {
    state.authenticated = false;
    show(appView, false);
    show(loginView, true);
    setConnection(false, '需要登录');
    setFormError(loginError, message || '');
  }

  function renderCounts() {
    if (!state.listLoaded) { resultCount.textContent = ''; return; }
    var totalAll = state.counts ? Number(state.counts.total || 0) : state.total;
    var filtered = state.q || state.status !== 'all';
    resultCount.textContent = filtered ? '筛选出 ' + state.total + ' 项 / 全部 ' + totalAll + ' 项' : '共 ' + state.total + ' 项';
  }

  function taskCard(task) {
    var selected = task.id === state.selectedId;
    var button = el('button', 'task-card' + (selected ? ' selected' : ''));
    button.type = 'button';
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    button.setAttribute('data-task-id', task.id);

    var top = div('task-card-top');
    top.appendChild(badge(task.typeLabel || task.type, 'type type-' + (task.type || 'node')));
    if (task.origin === 'remote') top.appendChild(badge(task.originLabel || '接收的远端任务', 'origin origin-remote'));
    var matchBadge = workflowMatchBadge(task);
    if (matchBadge) top.appendChild(matchBadge);
    top.appendChild(badge(task.statusLabel || task.status, 'status status-' + (task.statusTone || 'neutral')));
    if (task.updatedAt) top.appendChild(span('task-card-time', formatShortTime(task.updatedAt)));
    button.appendChild(top);

    var title = div('task-title', task.title || task.id);
    title.setAttribute('title', task.title || task.id);
    button.appendChild(title);

    var meta = div('task-meta');
    var summary = task.summary || (task.error && task.error.code) || '';
    if (summary) meta.appendChild(span('task-summary', summary));
    var shortId = span('task-id-short', '#' + task.id.slice(0, 8));
    shortId.setAttribute('title', task.id);
    meta.appendChild(shortId);
    if (task.fileCount) meta.appendChild(span('task-facts', task.fileCount + ' 文件'));
    if (meta.childNodes.length) button.appendChild(meta);

    button.addEventListener('click', function () { selectTask(task.id); });
    return button;
  }

  function renderList() {
    var active = document.activeElement;
    var focusedTaskId = active && active.classList && active.classList.contains('task-card') ? active.getAttribute('data-task-id') : '';
    var listScrollTop = listPane ? listPane.scrollTop : 0;
    clear(taskList);
    if (!state.tasks.length) {
      show(listEmpty, true);
      var filtered = state.q || state.status !== 'all';
      listEmptyText.textContent = filtered
        ? '调整搜索词或筛选条件后再试。'
        : '还没有节点任务。点击「提交任务」开始。';
      return;
    }
    show(listEmpty, false);
    var fragment = document.createDocumentFragment();
    state.tasks.forEach(function (task) { fragment.appendChild(taskCard(task)); });
    taskList.appendChild(fragment);
    if (focusedTaskId) {
      Array.prototype.some.call(taskList.querySelectorAll('[data-task-id]'), function (card) {
        if (card.getAttribute('data-task-id') === focusedTaskId && card.offsetParent !== null) {
          card.focus();
          return true;
        }
        return false;
      });
    }
    if (listPane) listPane.scrollTop = listScrollTop;
  }

  function appendSection(root, title, content) {
    var section = div('section');
    section.appendChild(el('h3', '', title));
    if (content) section.appendChild(content);
    root.appendChild(section);
    return section;
  }

  function appendKeyValue(dl, label, value) {
    dl.appendChild(el('dt', '', label));
    var dd = el('dd', '');
    if (value instanceof Node) dd.appendChild(value); else dd.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
    dl.appendChild(dd);
  }

  function renderFiles(task) {
    var files = array(task.files);
    if (!files.length) return p('hint', '暂无任务文件。');
    var list = div('file-list');
    files.forEach(function (file) {
      var row = div('file-row');
      var nameBlock = div('file-name-block');
      nameBlock.appendChild(el('span', 'file-name', file.name || '文件'));
      var meta = [];
      meta.push(FILE_ROLE_LABELS[file.role || file.kind] || file.role || file.kind || '文件');
      meta.push(formatBytes(file.size));
      if (file.sha256) meta.push('SHA-256 ' + String(file.sha256).slice(0, 12));
      nameBlock.appendChild(el('span', 'file-meta', meta.join(' · ')));
      row.appendChild(nameBlock);

      var link = el('a', 'download-btn', '下载');
      link.href = file.downloadPath;
      link.setAttribute('download', file.name || 'file');
      row.appendChild(link);
      list.appendChild(row);
    });
    return list;
  }

  function renderDetail(task, keepScroll) {
    var detailScrollTop = keepScroll && detailPane ? detailPane.scrollTop : 0;
    clear(detailContent);

    var header = div('detail-header');
    var back = el('button', 'btn secondary back-button', '← 返回任务列表');
    back.type = 'button';
    back.addEventListener('click', function () { clearSelection(true); });
    header.appendChild(back);

    var badges = div('detail-badges');
    badges.appendChild(badge(task.typeLabel || task.type, 'type type-' + (task.type || 'node')));
    if (task.origin === 'remote') badges.appendChild(badge(task.originLabel || '接收的远端任务', 'origin origin-remote'));
    badges.appendChild(badge(task.statusLabel || task.status, 'status status-' + (task.statusTone || 'neutral')));
    var matchBadge = workflowMatchBadge(task);
    if (matchBadge) badges.appendChild(matchBadge);
    header.appendChild(badges);

    var title = el('h2', 'detail-title', task.title || task.id);
    title.tabIndex = -1;
    header.appendChild(title);
    header.appendChild(div('detail-id', task.id));
    if (task.subtitle || task.sourceLabel) {
      header.appendChild(p('detail-subtitle', [task.subtitle, task.sourceLabel].filter(Boolean).join(' · ')));
    }
    var meta = div('detail-meta');
    meta.appendChild(span('', '创建 ' + formatTime(task.createdAt)));
    meta.appendChild(span('', '更新 ' + formatTime(task.updatedAt)));
    if (task.finishedAt) meta.appendChild(span('', '结束 ' + formatTime(task.finishedAt)));
    header.appendChild(meta);
    detailContent.appendChild(header);

    if (task.error) detailContent.appendChild(div('banner err', formatTaskError(task.error)));

    var result = task.result || {};
    if (result.summary) {
      appendSection(detailContent, '任务结果', p('result-summary', result.summary));
    }

    if (task.description) {
      appendSection(detailContent, '任务说明', p('', task.description));
    }

    var info = el('dl', 'key-values');
    appendKeyValue(info, '任务类型', task.typeLabel || task.type);
    appendKeyValue(info, '入口来源', task.sourceLabel || '—');
    if (task.origin === 'remote') appendKeyValue(info, '来源节点', task.sourceNodeId || '—');
    appendKeyValue(info, '执行位置', task.executionLabel || MODE_LABELS[task.mode] || task.mode || '—');
    if (task.targetNodeId) appendKeyValue(info, '目标节点', task.targetNodeId);
    if (task.requestedWorkflowName) appendKeyValue(info, '要求的工作流', task.requestedWorkflowName);
    if (task.selectedWorkflow) appendKeyValue(info, '绑定的工作流', selectedWorkflowText(task.selectedWorkflow));
    if (typeof task.selfChecked === 'boolean') appendKeyValue(info, '自检', task.selfChecked ? '已完成自检' : '未完成自检');
    if (task.workflowMatched === true) appendKeyValue(info, '工作流匹配', task.matchedWorkflowName ? '已匹配工作流：' + task.matchedWorkflowName : '已匹配已发布工作流');
    else if (task.workflowMatched === false) appendKeyValue(info, '工作流匹配', '未匹配工作流');
    appendSection(detailContent, '任务信息', info);

    appendSection(detailContent, '任务文件', renderFiles(task));

    show(detailPlaceholder, false);
    show(detailContent, true);
    if (detailPane) detailPane.scrollTop = detailScrollTop;
  }

  function loadSelectedDetail(quiet) {
    var id = state.selectedId;
    if (!id) return Promise.resolve();
    var seq = ++state.detailSeq;
    if (!quiet) {
      clear(detailContent);
      detailContent.appendChild(div('detail-loading', '正在读取任务详情…'));
      show(detailPlaceholder, false);
      show(detailContent, true);
    }
    return request('/api/tasks/' + encodeURIComponent(id)).then(function (data) {
      if (seq !== state.detailSeq || state.selectedId !== id) return;
      var task = data.task;
      var nextJson = JSON.stringify(task);
      if (nextJson === state.selectedJson) return;
      state.selectedJson = nextJson;
      renderDetail(task, Boolean(quiet));
    }).catch(function (error) {
      if (seq !== state.detailSeq || state.selectedId !== id) return;
      if (error.status === 401) {
        state.pendingTask = id;
        showLogin('登录已过期，请重新输入访问口令');
        return;
      }
      if (quiet && error.status !== 404) {
        if (state.selectedJson) return;
      }
      clear(detailContent);
      detailContent.appendChild(div('detail-error', error.status === 404 ? '任务不存在或已被清理。' : '读取任务详情失败：' + error.message));
      show(detailPlaceholder, false);
      show(detailContent, true);
    });
  }

  function selectTask(id, options) {
    var opts = options || {};
    if (!id) { clearSelection(true); return; }
    state.selectedId = id;
    state.selectedJson = '';
    workspace.classList.add('has-detail');
    show(detailPlaceholder, false);
    show(detailContent, true);
    renderList();
    if (opts.updateUrl !== false) updateBrowserUrl(id);
    if (opts.updateUrl === false) state.pendingTask = '';
    loadSelectedDetail(false).then(function () {
      if (opts.scrollIntoView !== false && window.matchMedia && window.matchMedia('(max-width: 900px)').matches) {
        detailPane.scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'start' });
      }
    });
  }

  function clearSelection(updateUrl) {
    state.selectedId = null;
    state.selectedJson = '';
    state.detailSeq++;
    workspace.classList.remove('has-detail');
    clear(detailContent);
    show(detailContent, false);
    show(detailPlaceholder, true);
    renderList();
    if (updateUrl) updateBrowserUrl(null);
  }

  async function refreshAll(options) {
    var opts = options || {};
    if (opts.quiet && state.refreshing) return;
    var seq = ++state.listSeq;
    state.refreshing = true;
    if (opts.manual) {
      refreshButton.disabled = true;
      refreshButton.textContent = '刷新中…';
    }
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.status !== 'all') params.set('status', state.status);
    params.set('limit', '200');
    try {
      var data = await request('/api/tasks?' + params.toString());
      if (seq !== state.listSeq) return;
      var previousSelected = state.selectedId;
      state.tasks = array(data.tasks);
      state.counts = data.counts || null;
      state.total = Number(data.total) || 0;
      state.listLoaded = true;
      setFormError(listError, '');
      setConnection(true, '已连接');
      renderCounts();
      var tasksJson = JSON.stringify(state.tasks);
      if (tasksJson !== state.tasksJson) {
        state.tasksJson = tasksJson;
        renderList();
      }
      if (previousSelected && !state.tasks.some(function (task) { return task.id === previousSelected; })) {
        clearSelection(true);
      } else if (previousSelected) {
        await loadSelectedDetail(true);
      }
      if (opts.manual && seq === state.listSeq) setGlobalMessage('任务列表已刷新。', 'ok');
    } catch (error) {
      if (seq !== state.listSeq) return;
      if (error.status === 401) {
        state.pendingTask = state.selectedId || state.pendingTask;
        showLogin('登录已过期，请重新输入访问口令');
        return;
      }
      setConnection(false, error.status ? '服务异常' : '连接中断');
      setFormError(listError, state.listLoaded
        ? '刷新任务列表失败：' + error.message + '。当前显示上次读取的结果。'
        : '读取任务列表失败：' + error.message);
    } finally {
      if (seq === state.listSeq) state.refreshing = false;
      if (opts.manual) {
        refreshButton.disabled = false;
        refreshButton.textContent = '刷新';
      }
    }
  }

  function statusTabs() {
    return Array.prototype.slice.call(statusFilter.querySelectorAll('[data-status]'));
  }

  function setStatusFilter(value) {
    state.status = value;
    statusTabs().forEach(function (tab) {
      tab.setAttribute('aria-pressed', tab.getAttribute('data-status') === value ? 'true' : 'false');
    });
  }

  statusFilter.addEventListener('click', function (event) {
    var target = event.target;
    var value = target && target.getAttribute ? target.getAttribute('data-status') : '';
    if (!value || value === state.status) return;
    setStatusFilter(value);
    clearSelection(true);
    refreshAll();
  });

  searchInput.addEventListener('input', function () {
    window.clearTimeout(state.queryTimer);
    state.q = searchInput.value.trim();
    state.queryTimer = window.setTimeout(function () {
      clearSelection(true);
      refreshAll();
    }, 220);
  });

  refreshButton.addEventListener('click', function () { refreshAll({ manual: true }); });

  openComposerButton.addEventListener('click', function () {
    setComposerOpen(true);
    taskTitle.focus();
  });

  cancelTaskButton.addEventListener('click', function () {
    if (state.submittingTask) return;
    resetComposer();
    setComposerOpen(false);
    openComposerButton.focus();
  });

  taskForm.addEventListener('submit', submitComposer);

  loginForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    setFormError(loginError, '');
    var value = passphrase.value;
    if (!value) { setFormError(loginError, '请输入访问口令'); return; }
    loginButton.disabled = true;
    loginButton.textContent = '正在进入…';
    try {
      await request('/api/login', { method: 'POST', body: JSON.stringify({ passphrase: value }) });
      passphrase.value = '';
      showApp();
      await refreshAll();
      if (state.pendingTask) {
        var pending = state.pendingTask;
        state.pendingTask = '';
        selectTask(pending, { updateUrl: true, scrollIntoView: false });
      }
    } catch (error) {
      setFormError(loginError, error.status === 429 ? '尝试次数过多，请稍后再试' : (error.status === 401 ? '口令不正确' : error.message));
    } finally {
      loginButton.disabled = false;
      loginButton.textContent = '进入';
    }
  });

  window.addEventListener('popstate', function () {
    var id = parseTaskFromLocation();
    if (id) selectTask(id, { updateUrl: false, scrollIntoView: false });
    else clearSelection(false);
  });

  window.addEventListener('pagehide', function () { window.clearTimeout(state.queryTimer); });

  window.setInterval(function () {
    if (!document.hidden && state.authenticated) refreshAll({ quiet: true });
  }, 3000);

  (async function init() {
    try {
      var response = await fetch('/api/status', { credentials: 'same-origin' });
      var data = await response.json();
      if (data.authenticated) {
        showApp();
        await refreshAll();
        if (state.pendingTask) {
          var pending = state.pendingTask;
          state.pendingTask = '';
          selectTask(pending, { updateUrl: true, scrollIntoView: false });
        }
      } else {
        showLogin();
      }
    } catch (_) {
      showLogin('无法连接服务，请稍后刷新重试');
    }
  })();
})();
