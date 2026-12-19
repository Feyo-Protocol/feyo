import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const load = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const {encodeQr}=load(root+'/.test-build/src/lib/payments/qr');
const jsQR=load('jsqr');
const recipient='GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';
const issuer='GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const origin='https://feyo-silk.vercel.app';
const native=`${origin}/app/requests#v=1&network=testnet&asset=XLM&to=${recipient}&amount=1.2`;
const issued=`${origin}/app/requests#v=2&network=testnet&code=USD&issuer=${issuer}&to=${recipient}&amount=25.5`;
const receipt=`${origin}/app/receipt#v=1&hash=${'ab'.repeat(32)}&source=${issuer}&destination=${recipient}&amount=1.2&asset=native`;
const reference=load('qrcode');
const output=[];
const versionLengths=[1,18,33,54,79,107,135,155,193,231,272,322,368,426,459,521,587,645,719,793];
const versionInputs=versionLengths.map(n=>'q'+Array.from({length:n-1},(_,i)=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[i%36]).join(''));
for(const input of ['hi',native,issued,receipt,'A'.repeat(350),'B'.repeat(600),'C'.repeat(858),'Stellar € 支払い',...versionInputs]){
 const matrix=encodeQr(input),scale=8,side=(matrix.length+8)*scale;
 const rgba=new Uint8ClampedArray(side*side*4);rgba.fill(255);
 for(let y=0;y<matrix.length;y++)for(let x=0;x<matrix.length;x++)if(matrix[y][x])for(let dy=0;dy<scale;dy++)for(let dx=0;dx<scale;dx++){
  const pos=((y+4)*scale+dy)*side*4+((x+4)*scale+dx)*4;rgba[pos]=rgba[pos+1]=rgba[pos+2]=0;
 }
 const expected=reference.create([{data:input,mode:'byte'}],{version:(matrix.length-17)/4,errorCorrectionLevel:'L',maskPattern:0});
 assert.ok(matrix.every((row,y)=>row.every((value,x)=>value===Boolean(expected.modules.data[y*matrix.length+x]))),'Independent standard matrix mismatch');
 const decoded=jsQR(rgba,side,side,{inversionAttempts:'dontInvert'});
 assert.ok(decoded,`Independent decode failed for ${Buffer.byteLength(input)} bytes`);
 assert.equal(decoded.data,input);
 output.push({input,decoded:decoded.data,bytes:Buffer.byteLength(input),version:decoded.version,matrixSha256:crypto.createHash('sha256').update(matrix.map(row=>row.map(Number).join('')).join('\n')).digest('hex')});
 console.log(JSON.stringify({bytes:Buffer.byteLength(input),version:decoded.version,independentDecode:true}));
}
fs.mkdirSync(root+'/tests/fixtures/qr',{recursive:true});
fs.writeFileSync(root+'/tests/fixtures/qr/decoded.json',JSON.stringify({decoder:'jsQR 1.4.0 (MIT), independent temporary tooling; no project dependency',cases:output},null,2)+'\n');
