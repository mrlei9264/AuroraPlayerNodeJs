import React, { useEffect, useState } from 'react'
import { DEFAULT_APP_SETTINGS, type AppSettingsData } from '../../shared/settings'
import { I } from '../../shared/channels'
import { COLOR_THEMES } from '../../shared/colorThemes'
import { p, useRuntime } from '../core/runtime'
import { SettingRow, SettingsSelect, SettingsSwitch } from './settingsControls'
import type { SettingsCopy } from './settingsCopy'

type Category = keyof SettingsCopy['categories']
type Change = (patch:Partial<AppSettingsData>)=>void
export const keywords: Record<Category,string> = {
  general:'语言 备份 导入 导出 配置 导航 性能 language backup import export hud',
  playback:'自动 下一首 续播 记忆 快进 快退 进度 resume autoplay seek',
  audio:'音频 首选 语言 字幕 subtitles language',
  storage:'缓存 封面 预览 清理 日志 cache preview covers logs',
  proxy:'代理 网络 网络源 服务器 network server',
  motion:'启动 动画 预览 透明 效果 视觉 性能 节能 质量 startup animation preview transparency quality',
  shortcuts:'按键 键盘 快捷键 keyboard keys',
  appearance:'主题 颜色 强调色 字体 字号 背景 壁纸 theme color font background',
  about:'版本 更新 格式 检查 version update formats'
}
const keys: Partial<Record<Category,Array<keyof AppSettingsData>>> = {
  playback:['autoplayNextMedia','resumePlayback','seekStep'],
  audio:['audioLanguage','autoSubtitles'],
  storage:['previewLimitMB'],
  shortcuts:['shortcutPlay','shortcutMute','shortcutFullscreen'],
  motion:['startupMode','startupAnimationEnabled','reducedMotion','reduceTransparency','visualQuality']
}
export function defaultsFor(category:Category) {
  return keys[category] && Object.fromEntries(keys[category].map(key=>[key,DEFAULT_APP_SETTINGS[key]]))
}
const numeric = (values:number[],unit:string)=>values.map(n=>({value:String(n),label:n+' '+unit}))

export function Extras({category,change,copy}:{category:Category;change:Change;copy:SettingsCopy}) {
  const { settings:s, confirm, toast } = useRuntime('settings','confirm','toast')
  const zh = s.language==='zh'
  const L = (a:string,b:string)=>zh?a:b
  if (category==='storage') return <Storage zh={zh} change={change}/>
  if (category==='playback') return <div className="settings-rows">
    <SettingRow label={copy.autoplayNext}><SettingsSwitch label={copy.autoplayNext} checked={s.autoplayNextMedia} onChange={autoplayNextMedia=>change({autoplayNextMedia})}/></SettingRow>
    <SettingRow label={copy.resumePlayback} description={copy.resumePlaybackDescription}>
      <SettingsSwitch label={copy.resumePlayback} checked={s.resumePlayback} onChange={async resumePlayback=>{
        if (resumePlayback || await confirm(copy.resumePlayback,copy.resumePlaybackDescription,{danger:true})) change({resumePlayback})
      }}/>
    </SettingRow>
    <SettingRow label={L('快进和快退','Seek interval')}><SettingsSelect label={L('步长','Interval')} value={String(s.seekStep)} options={numeric([5,10,15,30,60],'s')} onChange={v=>change({seekStep:Number(v)})}/></SettingRow>
  </div>
  if (category==='audio') return <div className="settings-rows">
    <SettingRow label={L('首选音轨语言','Preferred audio')} hint={L('下次打开媒体时生效','Applies to the next file')}>
      <SettingsSelect label={copy.language} value={s.audioLanguage} options={['','zho','eng','jpn','kor','fra','deu','spa'].map((value,i)=>({value,label:[L('默认','Default'),'中文','English','日本語','한국어','Français','Deutsch','Español'][i]}))} onChange={audioLanguage=>change({audioLanguage})}/>
    </SettingRow>
    <SettingRow label={L('自动开启字幕','Enable subtitles automatically')}><SettingsSwitch label={L('字幕','Subtitles')} checked={s.autoSubtitles} onChange={autoSubtitles=>change({autoSubtitles})}/></SettingRow>
  </div>
  if (category==='shortcuts') return <div className="settings-rows">
    {(['shortcutPlay','shortcutMute','shortcutFullscreen'] as const).map((key,i)=>{
      const label = [copy.togglePlayback,L('静音','Mute'),L('全屏','Fullscreen')][i]
      return <SettingRow key={key} label={label}>
        <SettingsSelect label={label} value={s[key]} options={Array.from('abcdefghijklmnopqrstuvwxyz0123456789',value=>({value,label:value.toUpperCase()}))} onChange={value=>{
          if (value===s[key]) return
          if ([s.shortcutPlay,s.shortcutMute,s.shortcutFullscreen].includes(value)) return toast('error',L('此键已被占用','Shortcut already in use'))
          change({[key]:value})
        }}/>
      </SettingRow>
    })}
  </div>
  return null
}

export function ThemeOptions({change}:{change:Change}) {
  const {settings:s,toast}=useRuntime('settings','toast')
  const zh=s.language==='zh'
  const base=COLOR_THEMES.find(t=>t.index===s.accentIndex)?.start ?? '#86abff'
  const label=zh?'自定义强调色':'Custom accent'
  const [color,setColor]=useState(s.accentOverride || base)
  useEffect(()=>setColor(s.accentOverride || base),[s.accentOverride,base])
  const saveColor=()=>{
    const [r,g,b]=[1,3,5].map(i=>(parseInt(color.slice(i,i+2),16)/255)**2.2)
    if (.2126*r+.7152*g+.0722*b < .32) return toast('error',zh?'请选择更亮的颜色，以保证文字清晰':'Choose a brighter color for legibility')
    change({accentOverride:color})
  }
  return <>
    <SettingRow label={label}>
      <div className="tool-line">
        <input type="color" aria-label={label} value={color} onChange={e=>setColor(e.target.value)}/>
        <button className="settings-button" onClick={saveColor}>{zh?'应用':'Apply'}</button>
        <button className="settings-button" onClick={()=>{setColor(base);change({accentOverride:''})}}>{zh?'重置':'Reset'}</button>
      </div>
    </SettingRow>
    {s.backgroundImageEnabled && <SettingRow label={zh?'背景遮罩':'Background shade'}>
      <SettingsSelect label={zh?'遮罩':'Shade'} value={String(s.backgroundStrength)} options={numeric([10,20,30,45,60,70,80],'%')} onChange={v=>change({backgroundStrength:Number(v)})}/>
    </SettingRow>}
  </>
}

type Stats={previews:number;covers:number;removed:number;directory:string;sources:Record<number,number>}
const size=(bytes:number)=>(bytes/1048576).toFixed(1)+' MB'
function Storage({zh,change}:{zh:boolean;change:Change}) {
  const {settings,sources,openPath,confirm,toast,appInfo}=useRuntime('settings','sources','openPath','confirm','toast','appInfo')
  const [stats,setStats]=useState<Stats>()
  const [busy,setBusy]=useState(false)
  const run=async(action:'inspect'|'clear'|'trim',source?:number)=>{
    if (action==='clear' && !await confirm(zh?'清空旧版预览缓存？':'Clear legacy previews?',zh?'保留原文件和正在使用的封面。':'Original files and current covers will be kept.',{danger:true})) return
    setBusy(true)
    try {
      const result=await p<Stats>(I.cacheManage,action,source)
      setStats(result)
      if(action!=='inspect')toast('success',(zh?'已释放 ':'Freed ')+size(result.removed))
    } catch(error){toast('error',String(error))} finally {setBusy(false)}
  }
  useEffect(()=>{void run('inspect')},[])
  const clear=(id?:number)=><button className="settings-button" disabled={busy} onClick={()=>void run('clear',id)}>{zh?'清空旧预览':'Clear legacy previews'}</button>
  return <div className="settings-rows">
    <SettingRow label={zh?'旧版预览缓存上限':'Legacy preview cache limit'} hint={zh?'用于清理此前版本生成的预览；新版不再生成拼接图':'Manages existing previews from previous versions; no new contact sheets are generated'}>
      <SettingsSelect label={zh?'容量':'Capacity'} value={String(settings.previewLimitMB)} options={numeric([128,256,512,1024,2048],'MB')} onChange={v=>change({previewLimitMB:Number(v)})}/>
    </SettingRow>
    {stats && <>
      <SettingRow label={(zh?'旧版预览 ':'Legacy previews ')+size(stats.previews)} hint={(zh?'封面 ':'Covers ')+size(stats.covers)}>{clear()}</SettingRow>
      {Object.entries(stats.sources).map(([id,n])=><SettingRow key={id} label={sources.find(s=>s.id===Number(id))?.name || (zh?'本地及其他':'Local and other')} hint={size(n)}>{clear(Number(id))}</SettingRow>)}
    </>}
    <div className="tool-line">
      <button className="settings-button" disabled={busy} onClick={()=>void run('trim')}>{zh?'清理过期缓存':'Trim cache'}</button>
      <button className="settings-button" disabled={!stats} onClick={()=>stats && void openPath(stats.directory)}>{zh?'打开缓存目录':'Open cache'}</button>
      <button className="settings-button" onClick={()=>appInfo && void openPath(appInfo.dataDirectories.logs)}>{zh?'查看日志':'View logs'}</button>
    </div>
  </div>
}
