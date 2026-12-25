const { contextBridge, ipcRenderer } = require('electron');

const allowed = new Set([
  'activate', 'focus-window', 'context-app', 'context-group', 'context-window', 'main-menu',
  'toggle-group', 'move-app', 'open-editor', 'get-state', 'nav', 'toolbar-ready',
  'editor-init', 'editor-save', 'editor-delete', 'editor-cancel', 'browse-exe',
  'running-programs', 'create-shortcut', 'editor-size',
  'pick-icon', 'site-icon', 'window-icon', 'resize-sidebar',
  'add-widget-menu', 'context-widget', 'update-widget', 'find-place', 'weather', 'timer-done', 'system-stats',
  'get-theme', 'get-appearance', 'set-theme', 'set-background', 'pick-picture', 'add-icon-pack', 'fonts',
  'set-layout', 'open-arrangement', 'context-arrangement',
]);

contextBridge.exposeInMainWorld('sd', {
  invoke: (channel, ...args) => {
    if (!allowed.has(channel)) throw new Error('blocked channel ' + channel);
    return ipcRenderer.invoke(channel, ...args);
  },
  on: (channel, fn) => {
    if (!['state', 'toolbar', 'window-icon', 'theme'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
