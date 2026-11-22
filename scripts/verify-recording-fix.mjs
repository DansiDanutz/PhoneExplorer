import {_electron as electron} from 'playwright-core';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// Real-phone smoke test. Does not tap the phone, join games, or touch the user's Library.
const data=process.env.PHONEEXPLORER_RECORDING_TEST_DIR || await mkdtemp(join(tmpdir(),'phoneexplorer-recording-fix-'));
await mkdir(data,{recursive:true});
const env={...process.env,PHONEEXPLORER_DATA_DIR:data,PHONEEXPLORER_SCREENSHOT_DIR:data+'/screenshots',PHONEEXPLORER_ARTEFACT_DIR:data+'/Artefacts',PHONEEXPLORER_TESSERACT:'/nonexistent/ocr-for-fallback-test'};delete env.ELECTRON_RUN_AS_NODE;
const app=await electron.launch({args:['.'],env,timeout:60000});
try{
 const page=await app.firstWindow(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.getByRole('button',{name:'Choose recording mode',exact:true}).waitFor();
 await page.getByRole('button',{name:'Choose recording mode',exact:true}).click();
 await page.getByRole('menuitem',{name:/Manual recording/}).click();
 await page.locator('.recording-hud').waitFor();
 await page.waitForTimeout(6500);
 await page.getByRole('button',{name:'Stop recording',exact:true}).first().click();
 await page.locator('.artefact-page').first().waitFor({timeout:120000});
 assert.ok(await page.locator('.artefact-page img').count()>0);
 const shots=await page.evaluate(()=>window.phone.listScreenshots());
 assert.ok(shots.some(s=>s.group==='recording'));
 assert.deepEqual(errors,[]);
 await page.screenshot({path:data+'/recording-artifact.png'});
 console.log(JSON.stringify({screenshots:shots.length,pages:await page.locator('.artefact-page').count(),ocrFailureFallback:'pass',errors}));
}finally{await app.close()}
