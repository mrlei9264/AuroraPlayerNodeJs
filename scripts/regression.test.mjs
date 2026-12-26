import test from 'node:test'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const handlers = new Map()
const electron = { app: {isPackaged:false, getAppPath:()=>process.cwd()}, ipcMain: { handle(name, handler) { handlers.set(name, handler) } } }
function load(entry) {
  const result = buildSync({entryPoints:[entry], platform:'node', format:'cjs', bundle:true, write:false, packages:'external'})
  const mod = {exports:{}}
  new Function('module','require','__dirname',result.outputFiles[0].text)(mod, name =>
    name === 'electron' ? electron : require(name),path.dirname(path.resolve(entry)))
  return mod.exports
}
const {reservePath, publishDownload, partialPath, ConnectionPool} = load('src/main/remote/downloadFiles.ts')
const {DownloadManager} = load('src/main/remote/downloads.ts')
const {inspectCache} = load('src/main/media/previewCache.ts')
const {sanitizeSettings} = load('src/main/system/settings.ts')
const {I} = load('src/shared/channels.ts')
const {pageDirection,pageKey} = load('src/renderer/core/pageMotion.ts')
const {COLOR_THEMES} = load('src/shared/colorThemes.ts')
const {buildTheme} = load('src/renderer/core/theme.ts')
const {cancelJob,runJob} = load('src/renderer/core/jobs.ts')

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'aurora-regression-'))
  t.after(()=>{
    assert.equal(path.dirname(dir),path.resolve(os.tmpdir()))
    assert.ok(path.basename(dir).startsWith('aurora-regression-'))
    fs.rmSync(dir,{recursive:true,force:true})
  })
  return dir
}
test('duplicate names and a late file never replace an existing download', async t=>{
  const file=path.join(fixture(t),'song.mp3')
  const reserved=new Set()
  fs.writeFileSync(file,'original')
  const target=reservePath(file,reserved)
  const part=partialPath({id:42,localPath:target})
  assert.notEqual(part,partialPath({id:43,localPath:target}))
  fs.writeFileSync(part,'new')
  fs.writeFileSync(target,'late')
  const published=await publishDownload(part,target,reserved)
  assert.equal(fs.readFileSync(file,'utf8'),'original')
  assert.equal(fs.readFileSync(target,'utf8'),'late')
  assert.equal(fs.readFileSync(published,'utf8'),'new')
  assert.ok(!fs.existsSync(part))
})
test('shared segment slots survive failures',async()=>{
  const pool=new ConnectionPool(8)
  let active=0, peak=0
  const results=await Promise.allSettled(Array.from({length:32},(_,i)=>pool.use(async()=>{
    peak=Math.max(peak,++active)
    await delay(3)
    active--
    if(i===1)throw Error('stopped')
  })))
  assert.equal(peak,8)
  assert.equal(results.filter(r=>r.status==='rejected').length,1)
})
function downloader(dir,remote,rows=[]) {
  const db={prepare(){return {get:()=>undefined,all:()=>rows,run(){}}}}
  const service=new DownloadManager({getSource:()=>({name:'test',protocol:'http'}),...remote},{warn(){}},()=>{},dir,db)
  service.init()
  return service
}
test('three files run at once, duplicates skip and queued pause is respected',async t=>{
  const dir=fixture(t)
  let unlock
  const gate=new Promise(resolve=>{unlock=resolve})
  const service=downloader(dir,{
    async stat(){await gate;return {size:4}},
    async openDownloadStream(){return {contentLength:4,stream:Readable.from([Buffer.from('test')])}}
  })
  const tasks=await Promise.all(Array.from({length:5},(_,i)=>service.start(1,'/'+i+'/clip.mp4')))
  assert.equal(new Set(tasks.map(item=>item.localPath)).size,5)
  assert.equal(await handlers.get(I.downloadEnqueue)(null,1,'/0/clip.mp4'),'duplicate')
  assert.deepEqual(tasks.map(task=>task.status),['running','running','running','queued','queued'])
  await service.pause(tasks[3].id)
  unlock()
  for(let n=0;n<200 && tasks.some(task=>['running','queued'].includes(task.status));n++)await delay(10)
  assert.equal(tasks[3].status,'paused')
  assert.equal(tasks.filter(task=>task.status==='completed').length,4)
  for (const task of tasks.filter(task=>task.status==='completed'))assert.equal(fs.readFileSync(task.localPath,'utf8'),'test')
  await service.remove(tasks[0].id,false)
  assert.ok(fs.existsSync(tasks[0].localPath))
})
test('legacy partial with no recorded progress is left alone',async t=>{
  const file=path.join(fixture(t),'unfinished.mp4')
  fs.writeFileSync(file+'.part','private')
  const service=downloader(path.dirname(file),{},[{id:2,status:'paused',local_path:file,bytes_total:7,bytes_done:0}])
  await service.remove(2,true)
  assert.equal(fs.readFileSync(file+'.part','utf8'),'private')
})
test('cache clearing respects source scope and skips unrelated files and current covers',async t=>{
  const parent=fixture(t),root=path.join(parent,'video-previews')
  const cover=path.join(parent,'1-00000000-0000-0000-0000-000000000000.png')
  fs.writeFileSync(cover,'cover')
  fs.utimesSync(cover,new Date(0),new Date(0))
  const repo={loadAll:()=>[{id:1,sourceId:5,coverPath:cover},{id:2,sourceId:6}]}
  const folder=id=>path.join(root,String(id),'a'.repeat(20)+'-small')
  for (const id of [1,2]) {
    fs.mkdirSync(folder(id),{recursive:true})
    fs.writeFileSync(path.join(folder(id),'0.jpg'),'data')
    fs.writeFileSync(path.join(folder(id),'personal.jpg'),'keep')
  }
  const stats=await inspectCache(root,repo,128,'clear',5)
  assert.equal(stats.removed,4)
  assert.equal(stats.sources[6],4)
  assert.ok(fs.existsSync(path.join(folder(1),'personal.jpg')))
  await inspectCache(root,repo,0,'trim')
  assert.ok(fs.existsSync(cover))
  assert.ok(!fs.existsSync(path.join(folder(2),'0.jpg')))
})
test('settings bounds and theme identity',()=>{
  const snapshot=sanitizeSettings({startupMode:'simple',previewLimitMB:256,seekStep:99,backgroundStrength:550,shortcutMute:'X',shortcutPlay:'invalid'})
  assert.equal(snapshot.startupMode,'simple')
  assert.equal(snapshot.previewLimitMB,256)
  assert.equal(snapshot.seekStep,undefined)
  assert.equal(snapshot.shortcutPlay,undefined)
  assert.equal(snapshot.shortcutMute,'x')
  assert.equal(snapshot.backgroundStrength,80)
  assert.equal(new Set(COLOR_THEMES.map(t=>buildTheme(t.index).id)).size,5)
  for(const theme of COLOR_THEMES)assert.equal(buildTheme(theme.index,'#abcabc').colors.accent,'#abcabc')
})
test('navigation distinguishes details and reverses direction on return',()=>{
  for(const [base,detail] of [[{section:'library'},{mediaId:1}],[{section:'remote'},{remoteTab:'downloads'}],[{section:'playlists'},{playlistId:1}]]){
    const to={...base,...detail}
    assert.notEqual(pageKey(base),pageKey(to))
    assert.equal(pageDirection(base,to),1)
    assert.equal(pageDirection(to,base),-1)
  }
})
test('batch cancellation preserves counts and bounds the error log',async()=>{
  const result=await runJob('test',async(job,signal,update,fail)=>{
    job.completed=3
    for(let i=0;i<15;i++)fail('offline')
    cancelJob(job.id)
    assert.ok(signal.aborted)
  })
  assert.equal(result.status,'cancelled')
  assert.equal(result.completed,3)
  assert.equal(result.failures,15)
  assert.equal(result.errors.length,10)
})

test('removing only the record also preserves partial bytes',async t=>{
  const dir=fixture(t)
  const file=path.join(dir,'paused.mkv')
  const part=partialPath({id:7,localPath:file})
  fs.writeFileSync(part,'data')
  const service=downloader(dir,{},[{id:7,status:'paused',local_path:file,bytes_total:4,bytes_done:2}])
  await service.remove(7,false)
  assert.equal(fs.readFileSync(part,'utf8'),'data')
})
test('local previews expand from six frames to thirty and reuse the cache',async t=>{
  const {resolveMediaCommand}=load('src/main/media/commands.ts')
  const {VideoPreviewService}=load('src/main/media/videoPreviews.ts')
  const dir=fixture(t)
  const file=path.join(dir,'sample.mp4')
  const root=path.join(dir,'video-previews')
  execFileSync(resolveMediaCommand('ffmpeg'),['-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=24:d=6','-c:v','mpeg4',file],{windowsHide:true})
  const item={id:5,protocol:'local',url:file,duration:6,sourceAvailable:true}
  const repo={findById:()=>item}
  const progress=[]
  const warnings=[]
  const service=new VideoPreviewService(repo,{}, {warn(...args){warnings.push(args.join(' '))}},root,()=>null,(_,result)=>progress.push(result.frames.length))
  const job={mediaId:item.id,requestId:'regression',controller:new AbortController()}
  for(const count of [6,30,30]){
    progress.length=0
    const result=await service.generate(job,false,count)
    assert.equal(result.status,'ready',warnings.join(' '))
    assert.equal(result.frames.length,count)
    assert.ok(fs.statSync(result.imagePath).size>0)
    assert.ok(result.frames.every((f,i)=>!i || f.time>result.frames[i-1].time))
    if(count===6)assert.deepEqual(progress,[3,6])
    else if(job.requestId==='expand')assert.equal(progress.length,8)
    else assert.equal(progress.length,0)
    job.requestId=count===6?'expand':'reuse'
  }
})

test('both languages render all settings categories and tool panels',()=>{
  const React=require('react')
  const {renderToStaticMarkup}=require('react-dom/server')
  const data={
    library:[{id:1,title:'Example',fileName:'movie.mp4',artist:'',album:'',lastPlayedAt:10,lastPosition:4}],
    queue:[], playlists:[], downloads:[], folders:[], sources:[], probe:{covers:{}},
    playerRoute:{idle:false,kind:'audio'},win:{fullscreen:false},
    downloadOptions:{threadCount:4,speedLimitMbps:0},updateStatus:{status:'idle'}
  }
  const stub={
    '../core/runtime':{useRuntime:()=>data},
    '../core/visualQuality':{useVisualQuality:()=> 'balanced'},
    '../shared/liquidGlass':{LiquidGlass:()=>null},
    '../shared/floatingMenu':{FloatingMenu:()=>null}
  }
  const bundle=buildSync({
    stdin:{resolveDir:path.resolve('src/renderer/pages'), loader:'tsx',contents:
      fs.readFileSync('src/renderer/pages/settings.tsx','utf8')+
      "\nexport function select(key){lastSettingsCategory=key} export { CATEGORIES, DEFAULT_APP_SETTINGS }; export {ToolPanel} from '../shell/toolPanel';export {makeT} from '../core/i18n'"},
    bundle:true, write:false, platform:'node',format:'cjs',packages:'external',
    define:{'import.meta.hot':'false'},external:Object.keys(stub),loader:{'.png':'empty'}
  })
  const mod={exports:{}}
  new Function('module','require',bundle.outputFiles[0].text)(mod,id=>stub[id]??require(id))
  const {SettingsPage,ToolPanel,select,CATEGORIES,makeT,DEFAULT_APP_SETTINGS}=mod.exports
  assert.deepEqual(CATEGORIES.map(c=>c.key),['general','playback','audio','appearance','motion','shortcuts','storage','proxy','about'])
  for(const language of ['zh','en']){
    data.t=makeT(language)
    data.settings={...DEFAULT_APP_SETTINGS,language}
    for(const {key} of CATEGORIES){
      select(key)
      const html=renderToStaticMarkup(React.createElement(SettingsPage))
      assert.ok(html.includes('settings-panel-'+key))
      assert.equal((html.match(/role="tab"/g)||[]).length,9)
      assert.ok(!html.includes('undefined'),key)
      assert.ok(!/settings-app-icon-control|Ctrl \+ [JKP]|任务中心/.test(html))
      if (key==='motion') assert.ok(html.includes('intro-preview-button'))
    }
    for(const panel of ['edit','add']){
      const html=renderToStaticMarkup(React.createElement(ToolPanel,{panel,ids:[1],sleep:0}))
      assert.ok(html.includes('tools-drawer'))
      assert.ok(!html.includes('undefined'),panel)
    }
  }
})

test('a file appearing at the partial path during queueing is protected',async t=>{
  const dir=fixture(t)
  let unlock
  const gate=new Promise(resolve=>{unlock=resolve})
  const service=downloader(dir,{async stat(){await gate; return {size:100}}})
  const task=await service.start(1,'/new.mp4')
  const temporary=partialPath(task)
  fs.writeFileSync(temporary,'private')
  unlock()
  for(let n=0;n<100 && task.status==='running';n++)await delay(10)
  assert.equal(task.status,'error')
  await service.remove(task.id,true)
  assert.equal(fs.readFileSync(temporary,'utf8'),'private')
})
test('shutdown pauses queued work without starting new transfers',async t=>{
  const dir=fixture(t)
  let unlock
  let count=0
  const gate=new Promise(resolve=>{unlock=resolve})
  const service=downloader(dir,{async stat(){count++; await gate;return {size:5}}})
  const tasks=await Promise.all([1,2,3,4].map(id=>service.start(1,'/'+id+'.mp4')))
  service.shutdown()
  unlock()
  await delay(10)
  assert.ok(tasks.every(task=>task.status==='paused'))
  assert.equal(count,3)
})

test('revisiting a 5,000-item library reuses card data and rows, invalidates on edits',()=>{
  const React=require('react')
  const {renderToStaticMarkup}=require('react-dom/server')
  const library=Array.from({length:5000},(_,id)=>({
    id, fileName:'Film '+id+'.mp4',title:'Film '+id,sourceAvailable:true,
    duration:120,addedAt:id,coverPath:'cover-'+id,protocol:'local',isAudio:id%5===0
  }))
  const data={library,settings:{language:'zh',fontSize:14},currentMediaId:null}
  let covers=0, options, kind='all'
  const stub={
    '../core/runtime':{useLibraryRuntime:()=>data},
    '../core/player':{coverUrl:path=>{covers++;return path}},
    '../shared/liquidGlass':{LiquidGlass:()=>null},
    '../shared/floatingMenu':{FloatingMenu:()=>null},
    '../shared/tabMotion':{useItemRevealAnimation(){},TabHighlight:()=>null},
    '../core/visualQuality':{useVisualQuality:()=> 'high'},
    '@tanstack/react-virtual':{useVirtualizer(props){
      options=props
      return {getTotalSize:()=>0,getVirtualItems:()=>[]}
    }}
  }
  const bundle=buildSync({
    jsx:'automatic',stdin:{resolveDir:process.cwd(),contents:
      "export {LibraryPage} from './src/renderer/pages/library';export {makeT} from './src/renderer/core/i18n'"},
    bundle:true, write:false, platform:'node',format:'cjs',packages:'external',
    define:{'import.meta.hot':'false'},external:Object.keys(stub)
  })
  const mod={exports:{}}
  const win={innerWidth:1280,localStorage:{getItem:()=>null},sessionStorage:{
    getItem:key=>key.includes('browse')?JSON.stringify({kind}):null
  }}
  new Function('module','require','window',bundle.outputFiles[0].text)(mod,id=>stub[id]??require(id),win)
  data.t=mod.exports.makeT('zh')
  const render=()=>renderToStaticMarkup(React.createElement(mod.exports.LibraryPage))
  const first=render()
  assert.equal((first.match(/class="library-category-label"/g)||[]).length,3)
  assert.ok(!first.includes('全部文件'))
  assert.equal(options.count,1000)
  assert.equal(options.overscan,0)
  assert.equal(covers,5000)
  const row=options.getItemKey(0)
  render()
  assert.equal(covers,5000)
  assert.equal(options.getItemKey(0),row)
  data.library=[...library]
  data.library[4999]={...library[4999],isAudio:true}
  render()
  assert.equal(covers,5001)
  assert.notEqual(options.getItemKey(0),row)
  kind='audio'
  render()
  assert.equal(options.count,251)
})
