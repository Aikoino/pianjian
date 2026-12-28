import { mergeNotes, shouldApply } from '../../../shared/notes';
import notesStore from '../store/notesStore';
import { getDeviceId, getDeviceName, setPairedDevice, clearPairedDevice } from '../store/syncStore';
import { startBroadcast, stopBroadcast, startListening, stopListening } from './discovery';
import { connect } from './wsClient';
import { createServer } from './wsServer';

const PAIRING_TIMEOUT = 120000;
const CONNECT_TIMEOUT = 15000;

let state = { status: 'idle', role: null };
let statusCallbacks = [];
let server = null;
let client = null;
let pairingTimer = null;
let isApplyingRemote = false;

function notifyStatus() {
  statusCallbacks.forEach(cb => cb({ ...state }));
}

export function onStatusChange(cb) {
  statusCallbacks.push(cb);
  return () => { statusCallbacks = statusCallbacks.filter(c => c !== cb); };
}

export function getStatus() {
  return { ...state };
}

function setStatus(s) {
  const prev = state.status;
  state = { ...state, ...s };
  if (prev !== state.status) {
    console.log(`[sync] 状态: ${prev} → ${state.status}`);
  }
  notifyStatus();
}

function applyRemoteChange(handler) {
  isApplyingRemote = true;
  try { handler(); } finally { isApplyingRemote = false; }
}

function broadcast(msg) {
  if (state.status !== 'connected') return;
  const outgoing = { role: state.role, ...msg };
  if (state.role === 'authority') server?.broadcast(outgoing);
  else client?.send(outgoing);
}

function handleRemoteMessage(msg) {
  applyRemoteChange(() => {
    switch (msg.type) {
      case 'sync_full': {
        if (!Array.isArray(msg.notes)) return;
        const merged = mergeNotes(notesStore.getNotes(), msg.notes, msg.role);
        notesStore.setNotes(merged);
        if (state.role === 'authority' && !msg.initialSync) {
          broadcast({ type: 'sync_full', notes: notesStore.getSyncNotes(), initialSync: true });
        }
        break;
      }
      case 'note_add': {
        if (!msg.note) break;
        notesStore.insertNote(msg.note);
        break;
      }
      case 'note_update': {
        if (!msg.id) break;
        const notes = notesStore.getNotes();
        const note = notes.find(n => n.id === msg.id);
        if (!note) break;
        if (msg.updatedAt && shouldApply(note, msg, msg.role)) {
          notesStore.updateNote(msg.id, msg.changes, msg.updatedAt);
        }
        break;
      }
      case 'note_delete': {
        if (!msg.id) break;
        notesStore.removeNote(msg.id);
        break;
      }
    }
  });
}

// ============================================================
// 方式一：手机发起配对（手机 = authority，WS 服务器）
// ============================================================

export async function startPairing() {
  if (state.status !== 'idle') return null;

  const code = String(100000 + Math.floor(Math.random() * 900000));
  const expiresAt = Date.now() + PAIRING_TIMEOUT;
  const deviceName = await getDeviceName();

  setStatus({ status: 'pairing', code, expiresAt, deviceName, role: 'authority' });

  // 启动 WS 服务器
  try {
    server = await createServer(
      code,
      (msg) => handleRemoteMessage(msg),
      (peerInfo) => {
        clearTimeout(pairingTimer);
        setPairedDevice({
          deviceId: peerInfo.deviceId,
          deviceName: peerInfo.deviceName,
          ip: peerInfo.ip,
          wsPort: server.port,
          pairedAt: new Date().toISOString(),
        });
        stopBroadcast();
        stopListening();
        setStatus({ status: 'connected', peerName: peerInfo.deviceName, role: 'authority' });
      },
      () => {
        stopSync();
        setStatus({ status: 'idle', disconnected: true });
      },
      (err) => {
        setStatus({ status: 'error', error: err });
      }
    );
  } catch (e) {
    console.error('[sync] createServer 异常:', e);
    setStatus({ status: 'error', error: '服务器启动失败: ' + e.message });
    return null;
  }

  if (server.port === 0) {
    setStatus({ status: 'error', error: '无法启动服务器' });
    return null;
  }

  // 开始 UDP 广播
  try {
    startBroadcast(code, server.port, deviceName);
  } catch (e) {
    console.error('[sync] startBroadcast 异常:', e);
  }

  // 同时监听电脑的 beacon（电脑加入时会广播自己的 WS 服务器地址）
  // 这样即使手机的广播被防火墙拦截，电脑的广播到达手机后，手机可以主动连接电脑
  const deviceId = await getDeviceId();
  let desktopFound = false;
  startListening(
    code,
    (peerInfo) => {
      if (desktopFound || state.status !== 'pairing') return;
      desktopFound = true;
      stopBroadcast();
      stopListening();
      clearTimeout(pairingTimer);

      // 电脑的 beacon 到达 → 手机主动连接电脑的 WS 服务器
      setStatus({ status: 'connecting' });
      client = connect(
        peerInfo.ip, peerInfo.wsPort, code,
        (msg) => handleRemoteMessage(msg),
        () => {
          // 认证成功：保存配对信息，发送同步数据，保持连接等待电脑回复
          clearTimeout(pairingTimer);
          setPairedDevice({
            deviceId: peerInfo.deviceId, deviceName: peerInfo.deviceName,
            ip: peerInfo.ip, wsPort: peerInfo.wsPort,
            pairedAt: new Date().toISOString(),
          });
          setStatus({ status: 'connected', peerName: peerInfo.deviceName, role: 'follower' });
          const notes = notesStore.getSyncNotes();
          broadcast({ type: 'sync_full', notes, deviceId, role: 'follower' });
        },
        () => { stopSync(); setStatus({ status: 'idle', disconnected: true }); },
        (err) => { setStatus({ status: 'error', error: err }); },
        deviceName, deviceId
      );
    },
    () => {} // UDP 监听错误静默处理
  );

  // 超时处理
  pairingTimer = setTimeout(() => {
    if (state.status === 'pairing') {
      stopSync();
      setStatus({ status: 'idle', timeout: true });
    }
  }, PAIRING_TIMEOUT);

  return { code, expiresAt };
}

// ============================================================
// 方式二：手机输入配对码加入（UDP 发现，手机 = follower）
// ============================================================

export async function joinWithCode(code) {
  if (state.status !== 'idle') return;

  setStatus({ status: 'discovering', role: 'follower' });

  const deviceName = await getDeviceName();
  const deviceId = await getDeviceId();
  let found = false;

  startListening(
    code,
    (peerInfo) => {
      clearTimeout(pairingTimer);

      if (!found) {
        // 第一次发现：创建连接
        found = true;
        setStatus({ status: 'connecting' });

        pairingTimer = setTimeout(() => {
          stopSync();
          setStatus({ status: 'idle', timeout: true });
        }, CONNECT_TIMEOUT);

        client = connect(
          peerInfo.ip, peerInfo.wsPort, code,
          (msg) => handleRemoteMessage(msg),
          () => {
            clearTimeout(pairingTimer);
            setPairedDevice({
              deviceId: peerInfo.deviceId, deviceName: peerInfo.deviceName,
              ip: peerInfo.ip, wsPort: peerInfo.wsPort,
              pairedAt: new Date().toISOString(),
            });
            setStatus({ status: 'connected', peerName: peerInfo.deviceName, role: 'follower' });
            const notes = notesStore.getSyncNotes();
            broadcast({ type: 'sync_full', notes, deviceId, role: 'follower' });
          },
          () => { stopSync(); setStatus({ status: 'idle', disconnected: true }); },
          (err) => { setStatus({ status: 'error', error: err }); },
          deviceName, deviceId
        );
      } else if (client && client.conn) {
        if (client.conn.port !== peerInfo.wsPort) {
          client.conn.port = peerInfo.wsPort;
        }
      }
    },
    (err) => { setStatus({ status: 'error', error: err }); }
  );

  pairingTimer = setTimeout(() => {
    if (state.status === 'discovering' || state.status === 'connecting') {
      stopSync();
      setStatus({ status: 'idle', timeout: true });
    }
  }, PAIRING_TIMEOUT);
}

// ============================================================
// 方式三：手动输入 IP + 端口（备用方案，手机 = follower）
// ============================================================

export async function connectByIP(ip, port, code) {
  if (state.status !== 'idle') return;

  setStatus({ status: 'connecting', role: 'follower' });

  const deviceName = await getDeviceName();
  const deviceId = await getDeviceId();

  clearTimeout(pairingTimer);
  pairingTimer = setTimeout(() => {
    stopSync();
    setStatus({ status: 'idle', timeout: true });
  }, CONNECT_TIMEOUT);

  client = connect(
    ip, Number(port), code,
    (msg) => handleRemoteMessage(msg),
    () => {
      clearTimeout(pairingTimer);
      setPairedDevice({
        deviceId: '', deviceName: '桌面设备',
        ip, wsPort: Number(port),
        pairedAt: new Date().toISOString(),
      });
      setStatus({ status: 'connected', peerName: '桌面设备', role: 'follower' });
      const notes = notesStore.getSyncNotes();
      broadcast({ type: 'sync_full', notes, deviceId, role: 'follower' });
    },
    () => { stopSync(); setStatus({ status: 'idle', disconnected: true }); },
    (err) => { setStatus({ status: 'error', error: err }); },
    deviceName, deviceId
  );
}

// ---- Cancel / Disconnect ----

function stopSync() {
  if (pairingTimer) { clearTimeout(pairingTimer); pairingTimer = null; }
  stopBroadcast();
  stopListening();
  if (server) { server.stop(); server = null; }
  if (client) { client.disconnect(); client = null; }
}

export function cancelPairing() {
  stopSync();
  setStatus({ status: 'idle', role: null });
}

export function disconnect() {
  stopSync();
  clearPairedDevice();
  setStatus({ status: 'idle', role: null });
}

// ---- Init ----

export function init() {
  return notesStore.onChange((_notes, change) => {
    if (!isApplyingRemote && change) broadcast(change);
  });
}
