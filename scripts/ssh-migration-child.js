// Private child process of migrate-ssh.js. Input credentials arrive only on stdin.
import mysql from 'mysql2';
import { openSshMysql, migrations, registryMigration } from './lib/ssh-migration.js';
let tunnel,db;
try {
  let input='';for await(const chunk of process.stdin)input+=chunk;
  const config=JSON.parse(input);input='';
  if(config.step!=='check'&&config.step!==registryMigration&&!migrations.includes(config.step))throw Error('Unknown migration');
  tunnel=await openSshMysql(config.key,config.greetingTimeoutMs);
  Object.assign(process.env,{
    DB_HOST:'127.0.0.1',DB_PORT:'3306',DB_TLS:'true',DB_TLS_SERVERNAME:config.identity,
    DB_SSL_CA:config.ca,DB_USER:'root',DB_PASSWORD:config.password,DB_NAME:'railway',
    DB_SOCKET:'',DB_POOL_LIMIT:'1',DB_CONNECT_TIMEOUT_MS:'3000',MAINTENANCE_MODE:'false',
  });
  const createPool=mysql.createPool;let used=false;
  mysql.createPool=options=>createPool({...options,stream:()=>{
    if(used)throw Error('SSH connection lost: reconnection/retry is forbidden');
    used=true;return tunnel.stream;
  }});
  ({default:db}=await import('../db/connection.js'));
  const [[identity]]=await db.promise().query({sql:'SELECT DATABASE() db, @@server_uuid uuid',timeout:10000});
  if(identity.db!=='railway'||identity.uuid!==config.uuid)throw Error('Database identity mismatch');
  const [[tls]]=await db.promise().query({sql:"SHOW SESSION STATUS LIKE 'Ssl_cipher'",timeout:10000});
  if(!tls.Value)throw Error('Database TLS missing');
  if(config.step!=='check')await import('./'+config.step);
  else await db.promise().end();
} catch(error) {
  // SQL errors can contain real names, SQL text or credentials; emit only a code.
  console.error('SSH migration child stopped:',/^[A-Z_]+$/.test(error.code||'')?error.code:'PREFLIGHT_OR_EXECUTION_FAILED');
  process.exitCode=1;
} finally {tunnel?.close();}
