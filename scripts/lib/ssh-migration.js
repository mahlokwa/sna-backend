import { spawn } from 'node:child_process';
import { Duplex } from 'node:stream';

export const migrations = Object.freeze([
  'migrate-booking-updates.js', 'migrate-security.js',
  'migrate-slot-availability.js', 'migrate-active-booking-slots.js',
]);
export const registryMigration = 'migrate-registration-name-registry.js';
export const serviceId = 'd6ff874c-68ba-4fe4-a2fa-8aa369b3ba8e';
export const sshTarget = '5f53f049-8a1b-4668-a3f7-5672d8877d58@ssh.railway.com';
export const tlsIdentity = 'MySQL_Server_9.4.0_Auto_Generated_Server_Certificate';
export function sshArgs(key) {
  return ['-o','StrictHostKeyChecking=yes','-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','-i',key];
}

// Read a COMPLETE greeting, then put every byte back before mysql2 attaches.
// Partial packets, EOF and delayed SSH startup cannot become false readiness.
export function waitForMysqlGreeting(readable, timeoutMs) {
  return new Promise((resolve,reject) => {
    let buffer=Buffer.alloc(0);
    const finish=error=>{
      clearTimeout(timer);
      readable.removeListener('readable',read);
      readable.removeListener('end',ended);
      readable.removeListener('close',ended);
      readable.removeListener('error',failed);
      if(error) reject(error);
      else {readable.unshift(buffer);resolve();}
    };
    const ended=()=>finish(Error('SSH closed before MySQL greeting'));
    const failed=()=>finish(Error('SSH stream failed before MySQL greeting'));
    const read=()=>{
      let chunk;
      while((chunk=readable.read())!==null) buffer=Buffer.concat([buffer,chunk]);
      if(buffer.length<4)return;
      const length=buffer.readUIntLE(0,3);
      if(length<1||length>65536||buffer[3]!==0)return finish(Error('Invalid MySQL greeting header'));
      if(buffer.length<length+4)return;
      if(buffer[4]!==10)return finish(Error('Expected MySQL protocol 10 greeting'));
      finish();
    };
    const timer=setTimeout(()=>finish(Error('SSH MySQL greeting timeout')),timeoutMs);
    readable.on('readable',read).once('end',ended).once('close',ended).once('error',failed);
    read();
  });
}

export async function openSshMysql(key, timeoutMs, spawnSsh = spawn) {
  const child=spawnSsh('ssh',[...sshArgs(key),'-W','127.0.0.1:3306',sshTarget],{stdio:['pipe','pipe','pipe']});
  child.stderr.resume(); // Never log remote stderr or credentials.
  child.on('error',()=>child.stdout.destroy(Error('SSH process failed')));
  try {
    await waitForMysqlGreeting(child.stdout,timeoutMs);
    const stream=Duplex.from({readable:child.stdout,writable:child.stdin});
    return {stream,close(){stream.destroy();child.kill('SIGTERM');}};
  } catch(error) {child.kill('SIGTERM');throw error;}
}

// No automatic retries or resume. A started entry is durable BEFORE execution.
export async function runSequence({apply,runStep,record,registryOnly=false}) {
  const steps=apply?(registryOnly?[registryMigration]:migrations):['check'];
  for(const step of steps) {
    await record({step,status:'started'});
    try {await runStep(step);}
    catch {
      await record({step,status:'failed-or-uncertain'});
      throw Error(`STOP: ${step} failed; it may have started. Inspect the journal and database before any manual retry. No later migration ran.`);
    }
    await record({step,status:'complete'});
  }
}
