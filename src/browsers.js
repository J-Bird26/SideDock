// Browsers that can open a web app in its own window, without tabs or an
// address bar (Chromium's --app mode). Extensions keep working there.

const fs = require('fs');
const path = require('path');

const BROWSERS = {
  vivaldi: { name: 'Vivaldi', exe: 'vivaldi.exe', dirs: ['Vivaldi\\Application'], tabTitle: /\s-\sVivaldi$/i },
  edge: { name: 'Microsoft Edge', exe: 'msedge.exe', dirs: ['Microsoft\\Edge\\Application'], tabTitle: /\s-\sMicrosoft\W*Edge$/i },
  chrome: { name: 'Google Chrome', exe: 'chrome.exe', dirs: ['Google\\Chrome\\Application'], tabTitle: /\s-\sGoogle Chrome$/i },
  brave: { name: 'Brave', exe: 'brave.exe', dirs: ['BraveSoftware\\Brave-Browser\\Application'], tabTitle: /\s-\sBrave$/i },
};

/** Usual install locations for a browser: just for this user, or for everyone on the PC. */
function candidatePaths(key, env = process.env) {
  const b = BROWSERS[key];
  if (!b) return [];
  const roots = [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
  return roots.flatMap((r) => b.dirs.map((d) => path.win32.join(r, d, b.exe)));
}

function installedPath(key, env = process.env, exists = fs.existsSync) {
  return candidatePaths(key, env).find((p) => exists(p)) || '';
}

/** Open `url` in app mode. `profile` keeps its sign-ins apart; the browser creates it on first use. */
function appArgs(url, profile) {
  return [...(profile ? [`--profile-directory=${profile}`] : []), `--app=${url}`];
}

/**
 * Pick the window a browser just opened for a web app. An ordinary browser
 * window ends its title with the browser's name and an app window doesn't, so
 * ordinary ones only count once `patient` is false.
 */
function pickNewWindow(key, windows, before, taken, patient) {
  const b = BROWSERS[key];
  const fresh = windows.filter((w) => w.exe === b.exe && !before.has(w.hwnd) && !taken.has(w.hwnd));
  return fresh.find((w) => !b.tabTitle.test(w.title)) || (patient ? null : fresh[0]) || null;
}

module.exports = { BROWSERS, candidatePaths, installedPath, appArgs, pickNewWindow };
