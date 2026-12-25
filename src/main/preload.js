'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, payload) {
  const response = await ipcRenderer.invoke(channel, payload);
  if (response && response.__ok === true) return response.data;
  const error = new Error(response?.error?.message || 'Не удалось выполнить операцию');
  error.code = response?.error?.code || '';
  throw error;
}

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => {
    try { callback(payload); } catch (err) { console.error(err); }
  };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('switcher', {
  app: {
    bootstrap: () => invoke('app:bootstrap'),
    updateSettings: (patch) => invoke('app:update-settings', patch),
    openExternal: (url) => invoke('app:open-external', url),
    openInSteam: (payload) => invoke('app:open-in-steam', payload),
    openPath: (which) => invoke('app:open-path', which),
    copy: (text) => invoke('app:copy', text),
    notify: (title, body) => invoke('app:notify', { title, body }),
    showMain: (route = '') => invoke('app:show-main', { route }),
    quit: () => invoke('app:quit'),
  },
  win: {
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggle-maximize'),
    close: () => invoke('window:close'),
    isMaximized: () => invoke('window:is-maximized'),
    onMaximized: (callback) => subscribe('window:maximized', callback),
  },
  steam: {
    status: () => invoke('steam:status'),
    choosePath: () => invoke('steam:choose-path'),
    launch: () => invoke('steam:launch'),
    switchAccount: (id) => invoke('steam:switch', { id }),
    onProgress: (callback) => subscribe('steam:progress', callback),
  },
  accounts: {
    list: () => invoke('accounts:list'),
    get: (id) => invoke('accounts:get', id),
    create: (data) => invoke('accounts:create', data),
    update: (id, patch) => invoke('accounts:update', { id, patch }),
    refresh: () => invoke('accounts:refresh'),
    remove: (ids) => invoke('accounts:remove', ids),
    toggleFavorite: (id) => invoke('accounts:toggle-favorite', id),
    previewText: (text, options) => invoke('accounts:preview-text', { text, options }),
    importText: (text, options) => invoke('accounts:import-text', { text, options }),
    previewSteam: () => invoke('accounts:preview-steam'),
    previewFolder: (kind, dir) => invoke('accounts:preview-folder', { kind, dir }),
    previewFiles: () => invoke('accounts:preview-files'),
    commitPreview: (token) => invoke('accounts:commit-preview', token),
    exportAccounts: (ids, format = 'txt') => invoke('accounts:export', { ids, format }),
  },
  guard: {
    code: (id) => invoke('guard:code', id),
    loadMaFile: (id) => invoke('guard:load-mafile', id),
  },
  updates: {
    status: () => invoke('updates:status'),
    check: () => invoke('updates:check'),
    download: () => invoke('updates:download'),
    cancel: () => invoke('updates:cancel'),
    install: () => invoke('updates:install'),
    skip: () => invoke('updates:skip'),
    unskip: () => invoke('updates:unskip'),
    openRelease: () => invoke('updates:open-release'),
    openFolder: () => invoke('updates:open-folder'),
    onState: (callback) => subscribe('updates:state', callback),
  },
  nicks: {
    state: () => invoke('nicks:state'),
    page: (payload = {}) => invoke('nicks:page', payload),
    generate: (rel, salt = 0) => invoke('nicks:generate', { rel, salt }),
    chooseFolder: () => invoke('nicks:choose-folder'),
    setFolder: (dir) => invoke('nicks:set-folder', dir),
    refresh: () => invoke('nicks:refresh'),
    openFolder: () => invoke('nicks:open-folder'),
    toggleFavorite: (nick) => invoke('nicks:toggle-favorite', nick),
    clearFavorites: () => invoke('nicks:clear-favorites'),
    onIndexProgress: (callback) => subscribe('nicks:index-progress', callback),
  },
  tray: {
    data: () => invoke('tray:data'),
    resize: (height) => invoke('tray:resize', { height }),
    hide: () => invoke('tray:hide'),
  },
  splash: {
    close: () => invoke('splash:close'),
  },
  events: {
    onDataChanged: (callback) => subscribe('data:changed', callback),
    onTrayRefresh: (callback) => subscribe('tray:refresh', callback),
    onNavigate: (callback) => subscribe('app:navigate', callback),
  },
});
