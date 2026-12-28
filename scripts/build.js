// 打包 Windows x64 便携版。ZIP 可直接解压，7z 用于小体积分发。
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { path7za } = require('7zip-bin');
const { listPackage } = require('@electron/asar');
const { rcedit } = require('rcedit');
const pkg = require('../package.json');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const folder = '片笺-portable';

function checkPackage(portable) {
  const archive = path.join(portable, 'resources', 'app.asar');
  const files = new Set(listPackage(archive).map(file => file.split(path.sep).join('/')));
  for (const file of ['main.js', 'preload.js', 'main/snap.js', 'main/ipc-handlers.js',
    'main/reminder.js', 'shared/notes.js', 'renderer/index.html', 'server/data-store.js', 'node_modules/ws/index.js']) {
    if (!files.has('/' + file)) throw new Error('打包缺少 ' + file);
  }
}

async function build() {
  fs.mkdirSync(dist, { recursive: true });
  const staging = fs.mkdtempSync(path.join(dist, '.build-'));
  try {
    const cli = require.resolve('electron-builder/out/cli/cli.js');
    execFileSync(process.execPath, [cli, '--win', '--x64', '--dir'], {
      cwd: root, stdio: 'inherit', windowsHide: true
    });
    const portable = path.join(staging, folder);
    fs.renameSync(path.join(dist, 'win-unpacked'), portable);
    checkPackage(portable);
    await rcedit(path.join(portable, '片笺.exe'), { icon: path.join(root, 'build', 'icon.ico') });

    const options = { cwd: staging, windowsHide: true, stdio: 'inherit' };
    // 仅输出压缩包，避免覆盖用户已经解压并正在运行的便携版。
    for (const format of ['zip', '7z']) {
      const name = '片笺_v' + pkg.version + '_portable.' + format;
      execFileSync(path7za, ['a', '-t' + format, '-mx=9', '-bso0', name, folder], options);
      execFileSync(path7za, ['t', '-bso0', name], options);
      fs.renameSync(path.join(staging, name), path.join(dist, name));
      const size = fs.statSync(path.join(dist, name)).size / 1024 / 1024;
      console.log(name, size.toFixed(2), 'MiB');
    }
  } finally {
    if (path.dirname(staging) === dist && path.basename(staging).startsWith('.build-')) {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}

build().catch(err => {
  console.error('构建失败:', err);
  process.exitCode = 1;
});
