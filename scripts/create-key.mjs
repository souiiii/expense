import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';

// The raw sign-in key stays in an ignored file. Only its digest goes to the host.
const key = randomBytes(32).toString('base64url');
mkdirSync('data',{recursive:true,mode:0o700});
const path = 'data/sign-in-' + Date.now() + '.txt';
writeFileSync(path,key+'\n',{flag:'wx', mode:0o600});
console.log('Sign-in key saved privately at ' + path);
console.log('KHAATA_KEY_HASH=' + createHash('sha256').update(key).digest('hex'));
