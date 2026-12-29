// Run with Node 22 or newer from a complete checkout.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const name='Nuvio-Link-1.2-beta.ipk';
const output=new URL(name,import.meta.url);
const bytes=Buffer.concat(await Promise.all(['00','01','02'].map(n=>readFile(new URL(name+'.part-'+n,import.meta.url)))));
const digest=createHash('sha256').update(bytes).digest('hex');
if(digest!=='76ce2a9dd7732a0dfc166c827c0ebd0e9fd7c928b5b809a10bc07bef3c23c136'){
 throw Error('Installer verification failed. Check that all three files came from the same version.');
}
try {
 await writeFile(output,bytes,{flag:'wx'});
} catch(error) {
 if(error.code!=='EEXIST'||!(await readFile(output)).equals(bytes))throw error;
}
console.log('Verified',fileURLToPath(output),digest);
