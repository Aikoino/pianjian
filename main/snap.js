// 贴边隐藏/显示逻辑
const { screen } = require('electron');
const { getSnapClickOnly, getIsPinned, setWindowBounds, setSnapState, clearSnapState } = require('../server/config-store');

const SNAP = 50;
const HANDLE_VISIBLE = 28;
const HOVER_DELAY = 500;
const LEAVE_DELAY = 800;
const UNSNAP_DISTANCE = 40;
const COOLDOWN_MS = 500;

const DEBUG = !require('electron').app.isPackaged;
function log(...args) { if (DEBUG) console.log('[snap]', ...args); }

let mainWindow = null;
let snapState = null;
let ignoreMove = false;
let ignoreMoveTimer = null;
let snapPending = null;
let cooldownTimer = null;
let unsnapCooldown = false;
let hoverTimer = null;
let leavePoll = null;

// ---- Resize ----
let isResizing = false;
let resizePoll = null;
let resizeStartBounds = null;
let resizeStartCursor = null;

// ---- 位置持久化 ----
let saveBoundsTimer = null;

function setPosSafely(x, y) {
  ignoreMove = true;
  mainWindow.setPosition(x, y);
  if (ignoreMoveTimer) clearTimeout(ignoreMoveTimer);
  ignoreMoveTimer = setTimeout(() => { ignoreMove = false; }, 150);
}

function scheduleSaveBounds() {
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (snapState) return;
    const bounds = mainWindow.getBounds();
    setWindowBounds(bounds);
  }, 300);
}

// ---- 贴边检测 ----
function dockAfterMove() {
  snapPending = null;
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || snapState || unsnapCooldown || isResizing) return;
  const bounds = mainWindow.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const left = bounds.x - area.x;
  const right = area.x + area.width - bounds.x - bounds.width;
  if (Math.min(left, right) > SNAP) return;
  const edge = left < right ? 'left' : 'right';
  const visibleX = edge === 'left' ? area.x : area.x + area.width - bounds.width;
  const visibleY = Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height));
  const hiddenX = edge === 'left' ? area.x - bounds.width + HANDLE_VISIBLE : area.x + area.width - HANDLE_VISIBLE;
  snapState = { edge, visibleX, visibleY, hiddenX, hiddenY: visibleY };
  setWindowBounds({ ...bounds, x: visibleX, y: visibleY });
  setSnapState(snapState);
  hideWindow();
}

function setupSnap() {
  mainWindow.on('move', () => {
    if (ignoreMove || !mainWindow) return;

    // 贴边状态下：检测用户主动拖拽取消
    if (snapState) {
      const bounds = mainWindow.getBounds();
      const refX = snapState.isShowing ? snapState.visibleX : snapState.hiddenX;
      const refY = snapState.isShowing ? snapState.visibleY : snapState.hiddenY;
      const dist = Math.abs(bounds.x - refX) + Math.abs(bounds.y - refY);
      log(`拖拽取消检测: dist=${dist} threshold=${UNSNAP_DISTANCE}`);
      if (dist > UNSNAP_DISTANCE) {
        unsnap();
      }
      return;
    }

    clearTimeout(snapPending);
    if (!unsnapCooldown) snapPending = setTimeout(dockAfterMove, 500);
  });
}

// ---- Resize 约束 ----
function setupResizeConstraints() {
  mainWindow.on('will-resize', (_event, newBounds) => {
    if (isResizing) return;
    const display = screen.getDisplayMatching(newBounds);
    const { width: sw, height: sh } = display.workArea;
    const maxW = Math.round(sw * 0.8);
    const maxH = Math.round(sh * 0.8);

    if (newBounds.width > maxW || newBounds.height > maxH) {
      _event.preventDefault();
      mainWindow.setBounds({
        x: newBounds.x,
        y: newBounds.y,
        width: Math.min(newBounds.width, maxW),
        height: Math.min(newBounds.height, maxH)
      });
    }
  });
}

function startResizePoll() {
  stopResizePoll();
  isResizing = true;
  resizeStartBounds = mainWindow.getBounds();
  resizeStartCursor = screen.getCursorScreenPoint();

  resizePoll = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) { stopResizePoll(); return; }
    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - resizeStartCursor.x;
    const dy = cursor.y - resizeStartCursor.y;

    let newW = resizeStartBounds.width + dx;
    let newH = resizeStartBounds.height + dy;

    const display = screen.getDisplayMatching(resizeStartBounds);
    const maxW = Math.round(display.workArea.width * 0.8);
    const maxH = Math.round(display.workArea.height * 0.8);
    newW = Math.max(200, Math.min(newW, maxW));
    newH = Math.max(300, Math.min(newH, maxH));

    mainWindow.setSize(Math.round(newW), Math.round(newH));
  }, 16);
}

function stopResizePoll() {
  if (resizePoll) { clearInterval(resizePoll); resizePoll = null; }
  isResizing = false;
}

// 只有鼠标真正进入书签时才计时。隐藏时无需轮询整个屏幕边缘。
function hoverHandle(inside) {
  clearTimeout(hoverTimer);
  if (!inside || !snapState || snapState.isShowing || getSnapClickOnly()) return;
  hoverTimer = setTimeout(() => {
    if (snapState && !snapState.isShowing && mainWindow.isVisible() && !getSnapClickOnly()) showWindow();
  }, HOVER_DELAY);
}

function stopTimers() {
  clearTimeout(hoverTimer);
  clearInterval(leavePoll);
}

function watchLeave() {
  stopTimers();
  let outsideSince = 0;
  leavePoll = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || !snapState?.isShowing) return stopTimers();
    const cursor = screen.getCursorScreenPoint();
    const bounds = mainWindow.getBounds();
    const inside = cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width &&
      cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height;
    if (inside || isResizing || !mainWindow.isVisible()) outsideSince = 0;
    else if (!outsideSince) outsideSince = Date.now();
    else if (Date.now() - outsideSince >= LEAVE_DELAY) hideWindow();
  }, 150);
}

// ---- 公共操作 ----
function unsnap() {
  if (!snapState || !mainWindow) return;
  stopTimers();
  mainWindow.setAlwaysOnTop(getIsPinned());
  clearTimeout(snapPending);
  snapState = null;
  clearSnapState();
  unsnapCooldown = true;
  if (cooldownTimer) clearTimeout(cooldownTimer);
  cooldownTimer = setTimeout(() => {
    unsnapCooldown = false;
    cooldownTimer = null;
  }, COOLDOWN_MS);
  mainWindow.webContents.send('snap:changed', { snapped: false, edge: null });
}

function showWindow() {
  if (!snapState || !mainWindow) return;
  snapState.isShowing = true;
  setPosSafely(snapState.visibleX, snapState.visibleY);
  mainWindow.setAlwaysOnTop(getIsPinned());
  mainWindow.moveTop();
  watchLeave();
  mainWindow.webContents.send('snap:changed', { snapped: true, edge: snapState.edge, showing: true });
}

function hideWindow() {
  if (!snapState || !mainWindow) return;
  stopTimers();
  snapState.isShowing = false;
  mainWindow.setAlwaysOnTop(true);
  setPosSafely(snapState.hiddenX, snapState.hiddenY);
  mainWindow.webContents.send('snap:changed', { snapped: true, edge: snapState.edge, showing: false });
}

function getState() {
  return snapState;
}

function restoreSnap(win, savedSnap) {
  mainWindow = win;
  const display = screen.getDisplayMatching({ x: savedSnap.visibleX, y: savedSnap.visibleY, width: 100, height: 100 });
  const { x: wx, y: wy, width: ww, height: wh } = display.workArea;
  const validX = savedSnap.visibleX >= wx && savedSnap.visibleX < wx + ww;
  const validY = savedSnap.visibleY >= wy && savedSnap.visibleY < wy + wh;
  if (validX && validY) {
    const width = win.getBounds().width;
    const hiddenX = savedSnap.edge === 'left' ? wx - width + HANDLE_VISIBLE : wx + ww - HANDLE_VISIBLE;
    snapState = { ...savedSnap, hiddenX, isShowing: false };
    hideWindow();
    return true;
  } else {
    clearSnapState();
    return false;
  }
}

function initSnap(win) {
  mainWindow = win;
  setupSnap();
  setupResizeConstraints();
  win.on('move', scheduleSaveBounds);
  win.on('resize', scheduleSaveBounds);
}

function cleanup() {
  stopTimers();
  stopResizePoll();
  if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
  if (snapPending) { clearTimeout(snapPending); snapPending = null; }
  if (saveBoundsTimer) { clearTimeout(saveBoundsTimer); saveBoundsTimer = null; }
  if (ignoreMoveTimer) { clearTimeout(ignoreMoveTimer); ignoreMoveTimer = null; }
}

module.exports = {
  initSnap, cleanup, scheduleSaveBounds,
  showWindow, hideWindow, unsnap,
  getState, hoverHandle, restoreSnap,
  startResizePoll, stopResizePoll
};
