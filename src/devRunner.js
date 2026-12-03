import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const watchMode = process.argv.includes('--watch');

function launch(name, scriptFile) {
  const args = watchMode ? ['--watch', scriptFile] : [scriptFile];
  const child = spawn(process.execPath, args, {
    stdio: 'inherit',
    env: process.env,
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      console.log(`[${name}] exited with signal ${signal}`);
    } else if (code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  return child;
}

const apiProc = launch('api', path.join(__dirname, 'server.js'));
const workerProc = launch('worker', path.join(__dirname, 'worker.js'));

function shutdown(signal) {
  apiProc.kill(signal);
  workerProc.kill(signal);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
