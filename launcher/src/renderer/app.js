(() => {
  'use strict';

  const api = window.gucia;
  const $ = (id) => document.getElementById(id);

  const els = {
    app: $('app'),
    primaryBtn: $('primaryBtn'),
    primaryLabel: $('primaryLabel'),
    secondaryBtn: $('secondaryBtn'),
    secondaryLabel: $('secondaryLabel'),
    statusPill: $('statusPill'),
    statusLabel: $('statusLabel'),
    statusMessage: $('statusMessage'),
    shortcutHint: $('shortcutHint'),
    versionValue: $('versionValue'),
    footerVersion: $('footerVersion'),
    dataDirLabel: $('dataDirLabel'),
    helpMeta: $('helpMeta'),
    minimizeBtn: $('minimizeBtn'),
    maximizeBtn: $('maximizeBtn'),
    closeBtn: $('closeBtn'),
    helpBtn: $('helpBtn'),
    settingsBtn: $('settingsBtn'),
    settingsDialog: $('settingsDialog'),
    settingsForm: $('settingsForm'),
    portInput: $('portInput'),
    portField: $('portField'),
    portError: $('portError'),
    savePortBtn: $('savePortBtn'),
    helpDialog: $('helpDialog'),
    openDataDirBtn: $('openDataDirBtn'),
    toast: $('toast'),
  };

  const SAVE_DEFAULT = '保存并应用';

  let state = null;
  let pendingAction = null;
  let toastTimer = null;
  let portWasRunning = false;

  const STATUS_COPY = {
    running: {
      pill: '运行中',
      primary: '打开地图',
      secondary: '停止服务',
      message: '本地服务运行正常，可以开始探索了。',
    },
    starting: {
      pill: '准备中',
      primary: '正在准备…',
      secondary: '停止服务',
      message: '正在整理馆藏，请稍候片刻。',
    },
    stopped: {
      pill: '已停止',
      primary: '启动并打开地图',
      secondary: '仅启动服务',
      message: '本地服务已停止，地图暂时无法访问。',
    },
    error: {
      pill: '需要处理',
      primary: '重试启动',
      secondary: '更改端口',
      message: '本地服务没有成功启动，请查看下面的提示。',
    },
    loading: {
      pill: '读取中',
      primary: '正在准备…',
      secondary: '停止服务',
      message: '正在读取本地馆藏，请稍候…',
    },
  };

  function showToast(message, type = 'success') {
    if (toastTimer) clearTimeout(toastTimer);
    els.toast.textContent = message;
    els.toast.dataset.type = type;
    els.toast.classList.add('is-visible');
    toastTimer = setTimeout(() => {
      els.toast.classList.remove('is-visible');
    }, type === 'error' ? 4800 : 3200);
  }

  function setError(message) {
    if (!message) {
      els.portError.hidden = true;
      els.portError.textContent = '';
      els.portField.classList.remove('has-error');
      return;
    }
    els.portError.hidden = false;
    els.portError.textContent = message;
    els.portField.classList.add('has-error');
  }

  function syncControls() {
    const current = state?.status || 'loading';
    const copy = STATUS_COPY[current] || STATUS_COPY.loading;
    const busy = pendingAction !== null;
    const isRunning = current === 'running';
    const isStarting = current === 'starting';
    const isStopped = current === 'stopped';
    const isError = current === 'error';
    const autoPortNote = current === 'running' && state?.autoPort
      ? `端口 ${state.autoPort.from} 已被占用，已自动改用 ${state.autoPort.to} 并保存。`
      : null;

    els.app.dataset.status = current;
    els.statusLabel.textContent = copy.pill;
    els.statusMessage.textContent = isError && state?.error ? state.error : autoPortNote || copy.message;
    els.app.classList.toggle('has-port-note', Boolean(autoPortNote));
    els.versionValue.textContent = state?.upstream?.version ? `v${state.upstream.version}` : '—';

    els.primaryBtn.disabled = busy || !state || isStarting;
    els.primaryBtn.classList.toggle('is-busy', busy || isStarting);
    if (isStarting) {
      els.primaryLabel.textContent = '正在准备…';
    } else if (pendingAction === 'open') {
      els.primaryLabel.textContent = current === 'stopped' || isError ? '正在启动…' : '正在打开…';
    } else if (pendingAction === 'start') {
      els.primaryLabel.textContent = '正在启动…';
    } else if (pendingAction === 'stop') {
      els.primaryLabel.textContent = '正在停止…';
    } else {
      els.primaryLabel.textContent = copy.primary;
    }

    els.secondaryBtn.disabled = busy || !state || isStarting;
    els.secondaryBtn.classList.toggle('is-hidden', isRunning && pendingAction === 'open');
    if (isError) {
      els.secondaryLabel.textContent = '更改端口';
    } else if (isStopped) {
      els.secondaryLabel.textContent = copy.secondary;
    } else if (pendingAction === 'start') {
      els.secondaryLabel.textContent = '正在启动…';
    } else if (pendingAction === 'stop') {
      els.secondaryLabel.textContent = '正在停止…';
    } else {
      els.secondaryLabel.textContent = copy.secondary;
    }

    els.shortcutHint.classList.toggle('is-hidden', !(isRunning || isStopped) || busy);
    els.settingsBtn.disabled = current === 'starting' || pendingAction === 'start' || pendingAction === 'stop';
    els.settingsBtn.setAttribute('aria-disabled', String(els.settingsBtn.disabled));
    els.helpBtn.disabled = false;
    els.app.setAttribute('aria-busy', String(isStarting || pendingAction !== null || !state));

    const footerVersion = state?.upstream?.version ? `Gucia Library v${state.upstream.version}` : 'Gucia Library';
    els.footerVersion.textContent = footerVersion;
    els.dataDirLabel.textContent = state?.dataDir || '—';
    els.dataDirLabel.title = state?.dataDir || '';
    els.helpMeta.textContent = state
      ? `${footerVersion}${state.upstream?.commit ? ` · ${state.upstream.commit.slice(0, 10)}` : ''} · 本地启动器 v${state.launcherVersion || '1.1.0'}`
      : '本地启动器 · Gucia Library';
    els.savePortBtn.textContent = portWasRunning ? '保存并重启' : SAVE_DEFAULT;
  }

  function render(nextState) {
    if (!nextState) return;
    state = nextState;
    syncControls();
  }

  async function withPending(action, work) {
    pendingAction = action;
    syncControls();
    try {
      return await work();
    } catch (error) {
      showToast(error?.message || '操作没有成功，请再试一次。', 'error');
      return null;
    } finally {
      pendingAction = null;
      syncControls();
    }
  }

  async function handlePrimary() {
    if (!state || pendingAction) return;
    if (state.status === 'running') {
      await withPending('open', async () => {
        const result = await api.openMap();
        render(result.state);
        if (result.opened) showToast('已在地图中打开，祝你收集顺利。');
        else if (result.openError) showToast(result.openError, 'error');
      });
      return;
    }

    await withPending('open', async () => {
      const result = await api.openMap();
      render(result.state);
      if (result.opened) showToast('已在地图中打开，祝你收集顺利。');
      else if (result.openError) showToast(result.openError, 'error');
      else if (result.state?.error) showToast(result.state.error, 'error');
    });
  }

  async function handleSecondary() {
    if (!state || pendingAction) return;
    if (state.status === 'running') {
      await withPending('stop', async () => {
        const next = await api.stop();
        render(next);
        showToast('本地服务已停止。');
      });
      return;
    }
    if (state.status === 'error') {
      openSettings();
      return;
    }
    await withPending('start', async () => {
      const next = await api.start();
      render(next);
      if (next.status === 'running') showToast('本地服务已启动，可以打开地图了。');
      else if (next.error) showToast(next.error, 'error');
    });
  }

  function openSettings() {
    if (!state || state.status === 'starting') return;
    portWasRunning = state.status === 'running' || Boolean(state.runningSince);
    els.settingsForm.reset();
    els.portInput.value = String(state.configuredPort || state.port || 41731);
    setError('');
    syncControls();
    els.settingsDialog.showModal();
    requestAnimationFrame(() => {
      els.portInput.focus();
      els.portInput.select();
    });
  }

  function openHelp() {
    if (els.settingsDialog.open) els.settingsDialog.close();
    if (els.helpDialog.open) return;
    els.helpDialog.showModal();
  }

  function closeDialogFromButton(event) {
    const button = event.target.closest('[data-close]');
    if (!button) return;
    const dialog = button.closest('dialog');
    if (dialog) dialog.close();
  }

  function bindDialogs() {
    for (const dialog of [els.settingsDialog, els.helpDialog]) {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dialog.close();
      });
      dialog.addEventListener('click', closeDialogFromButton);
      dialog.addEventListener('close', () => {
        setError('');
        syncControls();
        if (dialog === els.settingsDialog && !els.helpDialog.open && els.settingsBtn && !els.settingsBtn.disabled) {
          els.settingsBtn.focus();
        }
      });
    }
  }

  function validatePort(rawValue) {
    const value = String(rawValue).trim();
    if (!/^\d+$/.test(value)) return { error: '端口只能填写数字，请输入 1024–65535 之间的整数。' };
    const port = Number(value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      return { error: '端口需在 1024–65535 之间，请换一个数字再试。' };
    }
    return { port };
  }

  async function handleSavePort(event) {
    event.preventDefault();
    if (!state) return;
    const check = validatePort(els.portInput.value);
    if (check.error) {
      setError(check.error);
      els.portInput.focus();
      return;
    }
    setError('');
    const previousPort = state.configuredPort || state.port;
    const previousStatus = state.status;
    els.savePortBtn.disabled = true;
    els.savePortBtn.classList.add('is-busy');
    els.savePortBtn.textContent = '正在应用…';
    try {
      const result = await api.savePort(check.port);
      if (result.settingsError) {
        render(result);
        setError(result.settingsError);
        els.portInput.focus();
        els.portInput.select();
        return;
      }
      if (check.port === previousPort && result.status === 'error') {
        render(result);
        setError(result.error || '本地服务仍未能启动，请检查端口或被占用的程序。');
        els.portInput.focus();
        els.portInput.select();
        return;
      }
      render(result);
      els.settingsDialog.close();
      if (check.port === previousPort) {
        showToast(previousStatus === 'error' ? '已重新尝试启动本地服务。' : '端口设置没有变化。');
      } else if (result.status === 'running') {
        showToast(`已切换到端口 ${check.port}，本地服务已重新启动。`);
      } else {
        showToast(`端口已保存为 ${check.port}，下次启动服务时生效。`);
      }
    } catch (error) {
      setError(error?.message || '设置没有保存成功，请再试一次。');
    } finally {
      els.savePortBtn.disabled = false;
      els.savePortBtn.classList.remove('is-busy');
      els.savePortBtn.textContent = portWasRunning ? '保存并重启' : SAVE_DEFAULT;
    }
  }

  async function handleOpenDataDir() {
    try {
      const result = await api.openDataFolder();
      if (!result?.ok) showToast(result?.error || '无法打开数据目录，请查看启动器日志或系统应用数据目录。', 'error');
    } catch (error) {
      showToast(error?.message || '无法打开数据目录。', 'error');
    }
  }

  async function handleOpenExternal(event) {
    const kind = event.currentTarget?.dataset?.link;
    if (!kind) return;
    try {
      const result = await api.openExternal(kind);
      if (!result?.ok) showToast(result?.error || '无法打开浏览器，请稍后再试。', 'error');
    } catch (error) {
      showToast(error?.message || '无法打开浏览器，请稍后再试。', 'error');
    }
  }

  function handleMaximized(maximized) {
    els.app.classList.toggle('is-maximized', Boolean(maximized));
    els.maximizeBtn.setAttribute('aria-label', maximized ? '还原窗口' : '最大化');
    els.maximizeBtn.title = maximized ? '还原窗口' : '最大化';
  }

  function bindEvents() {
    els.primaryBtn.addEventListener('click', handlePrimary);
    els.secondaryBtn.addEventListener('click', handleSecondary);
    els.settingsBtn.addEventListener('click', openSettings);
    els.helpBtn.addEventListener('click', openHelp);
    els.settingsForm.addEventListener('submit', handleSavePort);
    els.openDataDirBtn.addEventListener('click', handleOpenDataDir);
    for (const link of document.querySelectorAll('[data-link]')) {
      link.addEventListener('click', handleOpenExternal);
    }
    els.minimizeBtn.addEventListener('click', () => api.minimize());
    els.maximizeBtn.addEventListener('click', () => api.toggleMaximize());
    els.closeBtn.addEventListener('click', () => api.close());

    els.portInput.addEventListener('input', () => {
      if (!els.portError.hidden) setError('');
    });

    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        if (els.settingsDialog.open || els.helpDialog.open) return;
        event.preventDefault();
        els.primaryBtn.click();
      }
    });

    api.onMaximized(handleMaximized);
    api.onState(render);
  }

  async function boot() {
    bindEvents();
    bindDialogs();
    try {
      const initial = await api.getState();
      render(initial);
      els.app.dataset.ready = 'true';
    } catch (error) {
      state = {
        status: 'error',
        error: `无法读取启动器状态：${error?.message || '未知错误'}`,
        url: 'http://127.0.0.1:41731/',
        configuredPort: 41731,
        upstream: {},
        dataDir: '—',
        launcherVersion: '1.1.0',
      };
      render(state);
      showToast('启动器界面未能连接后台，请重新打开启动器。', 'error');
    }
  }

  boot();
})();
