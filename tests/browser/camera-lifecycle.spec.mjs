import {test,expect} from '@playwright/test';
async function camera(page,mode='normal'){
  const counters={stopped:0,acquired:0};await page.exposeFunction('__trackStopped',()=>{counters.stopped++;});await page.exposeFunction('__trackAcquired',()=>{counters.acquired++;});
  await page.addInitScript(mode=>{
    const makeStream=()=>{window.__trackAcquired();const stream=new MediaStream();const track={readyState:'live',stop(){if(this.readyState!=='ended'){this.readyState='ended';window.__trackStopped();}}};Object.defineProperty(stream,'getTracks',{value:()=>[track]});return stream;};
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{
      if(mode==='denied')throw new DOMException('fixture denied','NotAllowedError');if(mode==='missing')throw new DOMException('fixture absent','NotFoundError');
      if(mode==='pending')return new Promise(resolve=>{window.__releaseCamera=()=>resolve(makeStream());});return makeStream();
    }});
    HTMLMediaElement.prototype.play=async()=>{if(mode==='play-error')throw Error('fixture playback failure');};
    window.BarcodeDetector=mode==='unsupported'?undefined:class{constructor(){if(mode==='constructor-error')throw Error('fixture detector failure');}async detect(){if(mode==='detect-error')throw Error('fixture detect failure');if(mode==='scan')return[{rawValue:location.origin+'/app/requests#v=1&network=testnet&asset=XLM&to=GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ&amount=1.2'}];if(mode==='external')return[{rawValue:'https://example.invalid/not-a-feyo-request'}];return[];}};
  },mode);await page.goto('/app/requests');return counters;
}
for(const mode of ['constructor-error','play-error','detect-error'])test(`camera stops on ${mode}`,async({page})=>{
  const errors=[];page.on('pageerror',e=>errors.push(e.message));const c=await camera(page,mode);await page.getByRole('button',{name:'Scan',exact:true}).click();
  await expect.poll(()=>c.stopped).toBe(1);expect(c.acquired).toBe(1);expect(errors).toEqual([]);await expect(page.getByRole('button',{name:'Scan',exact:true})).toBeVisible();
});
for(const mode of ['denied','missing','unsupported'])test(`camera explains ${mode}`,async({page})=>{
  const c=await camera(page,mode);await page.getByRole('button',{name:'Scan',exact:true}).click();
  await expect(page.getByText(mode==='denied'?/Camera permission was denied/:mode==='missing'?/No usable camera was found/:/This browser cannot scan QR codes/)).toBeVisible();expect(c.acquired).toBe(0);
});
for(const exit of ['cancel','pagehide','hidden','unmount'])test(`camera stops on ${exit}`,async({page})=>{
  const c=await camera(page);expect(c.acquired).toBe(0);await page.getByRole('button',{name:'Scan',exact:true}).click();await expect(page.getByText(/Camera on\. Point/)).toBeVisible();
  if(exit==='cancel')await page.getByRole('button',{name:'Stop camera',exact:true}).click();
  if(exit==='pagehide')await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  if(exit==='hidden')await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  if(exit==='unmount')await page.getByRole('navigation',{name:'Workspace menu'}).getByRole('link',{name:'Home',exact:true}).click();
  await expect.poll(()=>c.stopped).toBe(1);
});
test('cancelling permission request stops a stream that arrives later',async({page})=>{
  const c=await camera(page,'pending');await page.getByRole('button',{name:'Scan',exact:true}).click();await page.getByRole('button',{name:'Stop camera',exact:true}).click();
  await page.evaluate(()=>window.__releaseCamera());await expect.poll(()=>c.stopped).toBe(1);await expect(page.getByRole('button',{name:'Scan',exact:true})).toBeVisible();
});
for(const mode of ['scan','external'])test(`camera ${mode} stops tracks and respects strict review`,async({page})=>{
  const c=await camera(page,mode);await page.getByRole('button',{name:'Scan',exact:true}).click();await expect.poll(()=>c.stopped).toBe(1);
  if(mode==='scan'){await expect(page).toHaveURL(/#v=1&network=testnet/);await expect(page.getByRole('button',{name:'Use request details',exact:true})).toBeVisible();}
  else{await expect(page.getByText(/Unrecognized QR text \(not opened\)/)).toBeVisible();await expect(page).toHaveURL(/\/app\/requests$/);}
});
