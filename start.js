'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const env = { ...process.env };
const persistentMount = '/data';

// Amvera mounts persistent storage here. Keep SQLite and uploads on that disk.
if (!env.DATA_DIR && fs.existsSync(persistentMount)) {
  env.DATA_DIR = persistentMount;
  env.NODE_ENV ||= 'production';
}

// The bundled CA is used for the configured Russian SMTP/API endpoints.
const bundledCa = path.join(__dirname, 'certs', 'russian_trusted_root_ca_pem.crt');
if (!env.NODE_EXTRA_CA_CERTS && fs.existsSync(bundledCa)) env.NODE_EXTRA_CA_CERTS = bundledCa;

const args = process.argv.includes('--watch') ? ['--watch', 'server.js'] : ['server.js'];
const child = spawn(process.execPath, args, { cwd: __dirname, env, stdio: 'inherit' });

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', error => { console.error('Не удалось запустить Pulse:', error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
