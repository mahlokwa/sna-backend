// Local rehearsal only: never reads DB_HOST/DB_NAME and never contacts hosted services.
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import mysql from 'mysql2/promise';
const directory = await mkdtemp('/tmp/sna-mysql-');
const binary = process.env.MYSQLD_BIN || 'mysqld';
const data = `${directory}/data`;
await mkdir(data);
const socket = `${directory}/mysql.sock`;
const log = `${directory}/mysql.log`;
let server;
async function command(args, options = {}) {
  const child = spawn(binary, args, options);
  let output = '';
  child.stdout?.on('data', chunk => { output += chunk; });
  child.stderr?.on('data', chunk => { output += chunk; });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(`MySQL command failed: ${output}`);
}
try {
  await command(['--no-defaults', '--initialize-insecure', `--datadir=${data}`]);
  server = spawn(binary, ['--no-defaults', `--datadir=${data}`, `--socket=${socket}`, '--skip-networking', '--mysqlx=OFF', `--pid-file=${directory}/mysql.pid`, `--log-error=${log}`], { stdio:'ignore' });
  let ready = false;
  for (let i=0;i<100;i++) {
    try { const connection=await mysql.createConnection({socketPath:socket,user:'root'});await connection.end();ready=true;break; }
    catch { await new Promise(resolve=>setTimeout(resolve,200)); }
  }
  if(!ready) throw new Error(`Isolated MySQL did not start: ${await readFile(log,'utf8').catch(()=> 'No log available')}`);
  console.log('Running full test suite against a private Unix-socket MySQL instance with synthetic data.');
  const tests=spawn(process.execPath,['--test'],{env:{...process.env,MYSQL_TEST_SOCKET:socket},stdio:'inherit'});
  const [code]=await once(tests,'exit');process.exitCode=code ?? 1;
} catch(error) { console.error(error.message);process.exitCode=1; }
finally {
  if(server && server.exitCode===null && server.signalCode===null) {
    const stopped=once(server,'exit');server.kill('SIGTERM');
    const timer=setTimeout(()=>server.kill('SIGKILL'),10000);
    await stopped;clearTimeout(timer);
  }
  // Only this freshly generated temporary directory is removed.
  if(/^\/tmp\/sna-mysql-[A-Za-z0-9]+$/.test(directory)) await rm(directory,{recursive:true,force:true});
}
