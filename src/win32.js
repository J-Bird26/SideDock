// Thin bridge to the Windows APIs SideDock needs: listing top-level windows,
// bringing a window forward, and registering the sidebar as an AppBar so
// maximized programs fill the space beside it.
// On any other platform every call is a harmless no-op (used for UI testing).

const path = require('path');

const isWin = process.platform === 'win32';
let api = null;
let loadError = null;

if (isWin) {
 try {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const shell32 = koffi.load('shell32.dll');
  const dwmapi = koffi.load('dwmapi.dll');

  const RECT = koffi.struct('SD_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  const APPBARDATA = koffi.struct('SD_APPBARDATA', {
    cbSize: 'uint32',
    hWnd: 'intptr',
    uCallbackMessage: 'uint32',
    uEdge: 'uint32',
    rc: RECT,
    lParam: 'intptr',
  });
  const EnumProc = koffi.proto('bool __stdcall SD_EnumWindowsProc(intptr hwnd, intptr lParam)');

  api = {
    EnumWindows: user32.func('bool __stdcall EnumWindows(SD_EnumWindowsProc *cb, intptr lParam)'),
    IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(intptr hwnd)'),
    IsWindow: user32.func('bool __stdcall IsWindow(intptr hwnd)'),
    IsIconic: user32.func('bool __stdcall IsIconic(intptr hwnd)'),
    IsZoomed: user32.func('bool __stdcall IsZoomed(intptr hwnd)'),
    GetWindowTextW: user32.func('int __stdcall GetWindowTextW(intptr hwnd, _Out_ uint8_t *buf, int max)'),
    GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(intptr hwnd)'),
    GetClassNameW: user32.func('int __stdcall GetClassNameW(intptr hwnd, _Out_ uint8_t *buf, int max)'),
    GetWindowThreadProcessId: user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr hwnd, _Out_ uint32 *pid)'),
    GetWindow: user32.func('intptr __stdcall GetWindow(intptr hwnd, uint32 cmd)'),
    GetWindowLongPtrW: user32.func('intptr __stdcall GetWindowLongPtrW(intptr hwnd, int index)'),
    ShowWindow: user32.func('bool __stdcall ShowWindow(intptr hwnd, int cmd)'),
    SetForegroundWindow: user32.func('bool __stdcall SetForegroundWindow(intptr hwnd)'),
    BringWindowToTop: user32.func('bool __stdcall BringWindowToTop(intptr hwnd)'),
    GetForegroundWindow: user32.func('intptr __stdcall GetForegroundWindow()'),
    GetWindowRect: user32.func('bool __stdcall GetWindowRect(intptr hwnd, _Out_ SD_RECT *rc)'),
    SetWindowPos: user32.func('bool __stdcall SetWindowPos(intptr hwnd, intptr after, int x, int y, int cx, int cy, uint32 flags)'),
    PostMessageW: user32.func('bool __stdcall PostMessageW(intptr hwnd, uint32 msg, uintptr wParam, intptr lParam)'),
    GetAsyncKeyState: user32.func('int16 __stdcall GetAsyncKeyState(int vk)'),
    DwmGetWindowRect: dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr hwnd, uint32 attr, _Out_ SD_RECT *rc, uint32 size)'),
    keybd_event: user32.func('void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)'),
    OpenProcess: kernel32.func('intptr __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'),
    CloseHandle: kernel32.func('bool __stdcall CloseHandle(intptr h)'),
    QueryFullProcessImageNameW: kernel32.func('bool __stdcall QueryFullProcessImageNameW(intptr h, uint32 flags, _Out_ uint8_t *buf, _Inout_ uint32 *size)'),
    DwmGetWindowAttribute: dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr hwnd, uint32 attr, _Out_ uint8_t *buf, uint32 size)'),
    SHAppBarMessage: shell32.func('uintptr __stdcall SHAppBarMessage(uint32 msg, _Inout_ SD_APPBARDATA *data)'),
    APPBARDATA_SIZE: koffi.sizeof(APPBARDATA),
  };
 } catch (e) {
  api = null;
  loadError = e;
 }
}

const SW_RESTORE = 9;
const SW_MAXIMIZE = 3;
const SW_SHOW = 5;
const GW_OWNER = 4;
const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x80;
const WS_EX_NOACTIVATE = 0x08000000;
const WS_CHILD = 0x40000000;
const DWMWA_CLOAKED = 14;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const WM_CLOSE = 0x0010;

// Shell windows that are part of Windows itself, not programs.
const SKIP_CLASSES = new Set([
  'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Progman', 'WorkerW',
  'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow',
  'TopLevelWindowForOverflowXamlIsland', 'NotifyIconOverflowWindow',
]);

const exeCache = new Map(); // pid -> exe path (pids get reused, so this is refreshed every poll)

function bufText(buf, chars) {
  return buf.toString('utf16le', 0, Math.max(0, chars) * 2);
}

function windowText(h) {
  const len = api.GetWindowTextLengthW(h);
  if (len <= 0) return '';
  const buf = Buffer.alloc((len + 1) * 2);
  const n = api.GetWindowTextW(h, buf, len + 1);
  return bufText(buf, n);
}

function className(h) {
  const buf = Buffer.alloc(512);
  const n = api.GetClassNameW(h, buf, 256);
  return bufText(buf, n);
}

function pidOf(h) {
  const out = [0];
  api.GetWindowThreadProcessId(h, out);
  return out[0];
}

function exeOfPid(pid, cache) {
  if (cache.has(pid)) return cache.get(pid);
  let result = '';
  const hp = api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (hp) {
    const buf = Buffer.alloc(2048);
    const size = [1024];
    if (api.QueryFullProcessImageNameW(hp, 0, buf, size)) result = bufText(buf, size[0]);
    api.CloseHandle(hp);
  }
  cache.set(pid, result);
  return result;
}

function isCloaked(h) {
  const buf = Buffer.alloc(4);
  const hr = api.DwmGetWindowAttribute(h, DWMWA_CLOAKED, buf, 4);
  return hr === 0 && buf.readUInt32LE(0) !== 0;
}

/**
 * Top-level windows a person would see on the taskbar, in Z order (front first).
 * Each: { hwnd, title, pid, exePath, exe, cls, minimized }
 */
function listWindows(excludePid) {
  if (!api) return [];
  const handles = [];
  api.EnumWindows((h) => { handles.push(h); return true; }, 0);
  const cache = new Map();
  const out = [];
  for (const h of handles) {
    if (!api.IsWindowVisible(h)) continue;
    if (api.GetWindow(h, GW_OWNER)) continue;
    const ex = Number(api.GetWindowLongPtrW(h, GWL_EXSTYLE));
    if (ex & WS_EX_TOOLWINDOW) continue;
    if (ex & WS_EX_NOACTIVATE) continue;
    const style = Number(api.GetWindowLongPtrW(h, GWL_STYLE));
    if (style & WS_CHILD) continue;
    if (isCloaked(h)) continue;
    const title = windowText(h);
    if (!title) continue;
    const cls = className(h);
    if (SKIP_CLASSES.has(cls)) continue;
    const pid = pidOf(h);
    if (pid === excludePid) continue;
    const exePath = exeOfPid(pid, cache);
    out.push({
      hwnd: Number(h),
      title,
      pid,
      exePath,
      exe: exePath ? path.win32.basename(exePath).toLowerCase() : '',
      cls,
      minimized: api.IsIconic(h),
    });
  }
  return out;
}

function foregroundWindow() {
  if (!api) return 0;
  return Number(api.GetForegroundWindow());
}

/** Restore, optionally maximize, and bring a window to the front. */
function focusWindow(hwnd, maximize, workArea) {
  if (!api || !api.IsWindow(hwnd)) return false;
  if (api.IsIconic(hwnd)) api.ShowWindow(hwnd, SW_RESTORE);
  if (maximize) {
    if (!api.IsZoomed(hwnd)) api.ShowWindow(hwnd, SW_MAXIMIZE);
  } else if (workArea) {
    // Not maximizing: just make sure the window isn't hiding under the sidebar.
    const rc = {};
    if (api.GetWindowRect(hwnd, rc) && rc.left < workArea.x) {
      const dx = workArea.x - rc.left;
      api.SetWindowPos(hwnd, 0, rc.left + dx, rc.top, 0, 0, 0x0001 | 0x0004 | 0x0010); // NOSIZE|NOZORDER|NOACTIVATE
    }
  }
  api.ShowWindow(hwnd, SW_SHOW);
  if (!api.SetForegroundWindow(hwnd)) {
    // Windows sometimes refuses; a tap of Alt lifts the foreground lock.
    api.keybd_event(0x12, 0, 0, 0);
    api.keybd_event(0x12, 0, 2, 0);
    api.SetForegroundWindow(hwnd);
  }
  api.BringWindowToTop(hwnd);
  return true;
}

// ---- Keeping windows clear of the sidebar ----

const WS_THICKFRAME = 0x00040000;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_NOOWNERZORDER = 0x0200;
const MIN_WIDTH = 320;

function mouseButtonDown() {
  if (!api) return false;
  return (api.GetAsyncKeyState(0x01) & 0x8000) !== 0 || (api.GetAsyncKeyState(0x02) & 0x8000) !== 0;
}

/**
 * If a window sits partly under the sidebar, move it (and narrow it if needed)
 * so it sits beside the sidebar. All rects are physical pixels.
 * `free` is the screen area beside the sidebar, `monitor` the whole screen.
 * Returns true when the window was moved.
 */
function keepClear(hwnd, free, monitor, edge) {
  if (!api || !api.IsWindow(hwnd) || api.IsIconic(hwnd)) return false;
  const r = {};
  if (!api.GetWindowRect(hwnd, r)) return false;
  const v = {};
  if (api.DwmGetWindowRect(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, v, 16) !== 0) Object.assign(v, r);

  const monRight = monitor.x + monitor.width;
  const monBottom = monitor.y + monitor.height;
  const freeRight = free.x + free.width;
  const zoomed = api.IsZoomed(hwnd);

  // Only windows that are mostly on this screen.
  const cx = (v.left + v.right) / 2;
  if (cx < monitor.x || cx > monRight || v.bottom <= monitor.y || v.top >= monBottom) return false;
  // Leave full-screen video, games and presentations alone.
  if (!zoomed && v.left <= monitor.x && v.top <= monitor.y && v.right >= monRight && v.bottom >= monBottom) return false;

  let left = v.left;
  let right = v.right;
  const resizable = zoomed || (Number(api.GetWindowLongPtrW(hwnd, GWL_STYLE)) & WS_THICKFRAME) !== 0;

  if (edge === 'right') {
    if (v.right <= freeRight + 1) return false;
    const shift = v.right - freeRight;
    right = freeRight;
    left = v.left - shift;
    if (zoomed || (left < free.x && resizable)) left = free.x;
    if (right - left < MIN_WIDTH && resizable) left = right - MIN_WIDTH;
  } else {
    if (v.left >= free.x - 1) return false;
    const shift = free.x - v.left;
    left = free.x;
    right = v.right + shift;
    if (zoomed || (right > freeRight && resizable)) right = freeRight;
    if (right - left < MIN_WIDTH && resizable) right = left + MIN_WIDTH;
  }

  // Convert the visible edges back to the window's outer rect (it has invisible borders).
  const borderL = v.left - r.left;
  const borderR = r.right - v.right;
  const x = left - borderL;
  const w = (right + borderR) - x;
  if (resizable) {
    api.SetWindowPos(hwnd, 0, x, r.top, w, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  } else {
    api.SetWindowPos(hwnd, 0, x, r.top, 0, 0, 0x0001 | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
  }
  return true;
}

/** Move and size a window so its visible frame fills `rect` (physical pixels), and raise it without focusing it. */
function placeWindow(hwnd, rect) {
  if (!api || !api.IsWindow(hwnd)) return false;
  if (api.IsIconic(hwnd)) api.ShowWindow(hwnd, 4); // SW_SHOWNOACTIVATE
  if (api.IsZoomed(hwnd)) api.ShowWindow(hwnd, SW_RESTORE);
  const r = {};
  if (!api.GetWindowRect(hwnd, r)) return false;
  const v = {};
  if (api.DwmGetWindowRect(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, v, 16) !== 0) Object.assign(v, r);
  // Windows 10/11 frames have invisible resize borders; size the window so the visible part lines up.
  const bl = Math.max(0, v.left - r.left);
  const bt = Math.max(0, v.top - r.top);
  const br = Math.max(0, r.right - v.right);
  const bb = Math.max(0, r.bottom - v.bottom);
  return api.SetWindowPos(hwnd, 0 /* HWND_TOP */, rect.x - bl, rect.y - bt, rect.width + bl + br, rect.height + bt + bb,
    SWP_NOACTIVATE | 0x0040 /* SHOWWINDOW */ | SWP_NOOWNERZORDER);
}

function closeWindow(hwnd) {
  if (!api) return false;
  return api.PostMessageW(hwnd, WM_CLOSE, 0, 0);
}

function minimizeWindow(hwnd) {
  if (!api) return false;
  return api.ShowWindow(hwnd, 6); // SW_MINIMIZE
}

// ---- AppBar (reserves a strip of the screen for the sidebar) ----

const ABM_NEW = 0, ABM_REMOVE = 1, ABM_QUERYPOS = 2, ABM_SETPOS = 3, ABM_ACTIVATE = 6, ABM_WINDOWPOSCHANGED = 9;
const ABE_LEFT = 0, ABE_RIGHT = 2;

function abd(hwnd, extra = {}) {
  return {
    cbSize: api.APPBARDATA_SIZE,
    hWnd: hwnd,
    uCallbackMessage: extra.uCallbackMessage || 0,
    uEdge: extra.uEdge || 0,
    rc: extra.rc || { left: 0, top: 0, right: 0, bottom: 0 },
    lParam: 0,
  };
}

function appBarRegister(hwnd, callbackMessage) {
  if (!api) return false;
  return !!api.SHAppBarMessage(ABM_NEW, abd(hwnd, { uCallbackMessage: callbackMessage }));
}

/**
 * Ask Windows for a strip on the given edge of `monitor` (physical pixels).
 * Returns the rect Windows granted, in physical pixels.
 */
function appBarSetPos(hwnd, edge, monitor, width) {
  if (!api) return null;
  const uEdge = edge === 'right' ? ABE_RIGHT : ABE_LEFT;
  const rc = { left: monitor.x, top: monitor.y, right: monitor.x + monitor.width, bottom: monitor.y + monitor.height };
  if (uEdge === ABE_LEFT) rc.right = rc.left + width; else rc.left = rc.right - width;
  const data = abd(hwnd, { uEdge, rc });
  api.SHAppBarMessage(ABM_QUERYPOS, data);
  if (uEdge === ABE_LEFT) data.rc.right = data.rc.left + width; else data.rc.left = data.rc.right - width;
  api.SHAppBarMessage(ABM_SETPOS, data);
  const r = data.rc;
  api.SetWindowPos(hwnd, 0, r.left, r.top, r.right - r.left, r.bottom - r.top, 0x0004 | 0x0010); // NOZORDER|NOACTIVATE
  return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
}

function appBarNotify(hwnd, what) {
  if (!api) return;
  api.SHAppBarMessage(what === 'activate' ? ABM_ACTIVATE : ABM_WINDOWPOSCHANGED, abd(hwnd));
}

function appBarRemove(hwnd) {
  if (!api) return;
  api.SHAppBarMessage(ABM_REMOVE, abd(hwnd));
}

module.exports = {
  available: !!api,
  loadError,
  listWindows,
  foregroundWindow,
  focusWindow,
  keepClear,
  placeWindow,
  mouseButtonDown,
  closeWindow,
  minimizeWindow,
  appBarRegister,
  appBarSetPos,
  appBarNotify,
  appBarRemove,
};
