import { execFile, spawn } from 'node:child_process';
import { readFile, open } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { integerOption } from '../db/options.js';
import { runSequence, sshArgs, sshTarget, serviceId, tlsIdentity } from './lib/ssh-migration.js';

let journal,active,interrupted=false;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{interrupted=true;active?.kill('SIGTERM');});
try {
  const args=process.argv.slice(2), values={};
  const flags=new Set(['--check','--apply','--registry-only','--maintenance-confirmed','--backup-verified']);
  const options=new Set(['--ssh-key','--ca','--journal','--greeting-timeout-ms','--step-timeout-ms','--tls-servername']);
  for(let i=0;i<args.length;i++) {
    const key=args[i];if(key in values)throw Error('Duplicate argument');
    if(flags.has(key))values[key]=true;
    else if(options.has(key)&&args[i+1]&&!args[i+1].startsWith('--'))values[key]=args[++i];
    else throw Error('Unknown or missing argument');
  }
  const apply=Boolean(values['--apply']);
  if(Boolean(values['--check'])===apply)throw Error('Choose exactly one of --check or --apply');
  if(apply&&(!values['--maintenance-confirmed']||!values['--backup-verified']))throw Error('--apply requires --maintenance-confirmed and --backup-verified');
  for(const key of ['--ssh-key','--ca','--journal'])if(!values[key])throw Error(`${key} is required`);
  const greetingTimeoutMs=integerOption(values['--greeting-timeout-ms'],60000,'greeting timeout',1000,120000);
  const stepTimeoutMs=integerOption(values['--step-timeout-ms'],600000,'step timeout',1000,1800000);
  // Never overwrite a previous or uncertain run's audit trail.
  journal=await open(resolve(values['--journal']),'wx',0o600);
  const record=async entry=>{await journal.writeFile(JSON.stringify({time:new Date().toISOString(),...entry})+'\n');await journal.sync();};
  const ca=await readFile(values['--ca'],'utf8');
  const trustedCa=new X509Certificate(ca);
  const remote=`test "$RAILWAY_SERVICE_ID" = ${serviceId} || exit 42
printf '%s\\0' "$MYSQL_ROOT_PASSWORD"
cat /var/lib/mysql/ca.pem
printf '\\0'
MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --no-defaults --no-login-paths --protocol=SOCKET --ssl-mode=REQUIRED --user=root --database=railway --batch --skip-column-names --execute='SELECT @@server_uuid;'
`;
  const captured=await new Promise((yes,no)=>{
    active=execFile('ssh',[...sshArgs(values['--ssh-key']),sshTarget,remote],{timeout:60000,maxBuffer:65536},(error,stdout)=>error?no(Error('SSH identity/bootstrap failed; no migration started')):yes(stdout));
  });active=undefined;
  const [password,remoteCa,uuid]=captured.split('\0').filter(Boolean);
  if(!password||!uuid||!/^[0-9a-f-]{36}$/i.test(uuid.trim())||new X509Certificate(remoteCa).fingerprint256!==trustedCa.fingerprint256)throw Error('Pinned CA or server identity verification failed');
  const root=dirname(dirname(fileURLToPath(import.meta.url)));
  await runSequence({apply,record,registryOnly:Boolean(values['--registry-only']),runStep:step=>new Promise((yes,no)=>{
    if(interrupted)return no(Error('Interrupted'));
    const env={PATH:process.env.PATH,HOME:process.env.HOME,SSH_AUTH_SOCK:process.env.SSH_AUTH_SOCK,NODE_ENV:'production'};
    const child=spawn(process.execPath,['scripts/ssh-migration-child.js'],{cwd:root,env,stdio:['pipe','ignore','pipe']});active=child;
    // Do not forward SQL errors or learner details into logs.
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify({step,key:values['--ssh-key'],greetingTimeoutMs,ca,password,uuid:uuid.trim(),identity:values['--tls-servername']||tlsIdentity}));
    let timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},stepTimeoutMs);
    child.once('error',()=>{clearTimeout(timer);active=undefined;no(Error('Child failed'));});
    child.once('exit',(code,signal)=>{clearTimeout(timer);active=undefined;code===0&&!signal&&!timedOut&&!interrupted?yes():no(Error('Child stopped'));});
  })});
  console.log(apply?(values['--registry-only']?'Registry-only migration completed. Keep maintenance enabled for deployment/checks.':'All four migrations completed. Keep maintenance enabled for deployment/checks.'):'Read-only SSH/MySQL preflight passed. No migration ran.');
} catch(error) {console.error(error.message?.startsWith('STOP:')?error.message:'SSH migration runner stopped before completion. Check arguments, SSH access, CA and journal; do not retry an uncertain migration.');process.exitCode=1;}
finally {await journal?.close();}
