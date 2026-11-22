import {afterEach, expect, it, vi} from 'vitest';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
vi.mock('electron',()=>({app:{},dialog:{},nativeImage:{},shell:{}}));
import {DeviceManager} from '../manager';
let root:string;
afterEach(async()=>{if(root)await fs.rm(root,{recursive:true,force:true})});
it('keeps the newest recording visible when more than 160 older captures exist',async()=>{
 root=await fs.mkdtemp(join(tmpdir(),'phone-library-test-'));
 await fs.mkdir(join(root,'2026-11-17'));
 await fs.mkdir(join(root,'2026-11-23'));
 await Promise.all(Array.from({length:170},(_,i)=>fs.writeFile(join(root,'2026-11-17',`old-${i}.png`),'fixture')));
 const id='2026-11-23/new-recording.png';
 await fs.writeFile(join(root,id),'fixture');
 const manager=Object.create(DeviceManager.prototype) as DeviceManager;
 Object.assign(manager,{
  ensureScreenshotDir:async()=>root,
  readScreenshotIndex:async()=>({items:[{id,createdAt:Date.now()+10000,width:1,height:1,deviceName:'Recording',platform:'android'}]}),
  screenshotFromPath:(_path:string,meta:object)=>meta,
 });
 const shots=await manager.listScreenshots();
 expect(shots[0].id).toBe(id);
 expect(shots).toHaveLength(80);
});
