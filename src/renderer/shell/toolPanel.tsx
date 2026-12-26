import React, { useEffect, useRef, useState } from 'react'
import { p, useRuntime } from '../core/runtime'
import { Icon } from '../core/icons'
import { openTools, type Panel } from './toolEvents'
import { I } from '../../shared/channels'
import type { MediaItem } from '../../shared/types'

const close = () => openTools(null)

export function ToolPanel({ panel, ids }: { panel: Panel; ids: number[] }) {
  const { settings, t, library } = useRuntime('settings','t','library')
  const zh = settings.language === 'zh'
  const title = panel === 'add' ? t('addToPlaylist') : zh ? '编辑媒体' : 'Edit media'
  const modal = useRef<HTMLDialogElement>(null)
  const item = panel === 'edit' ? library.find(row => row.id === ids[0]) : undefined
  useEffect(() => {
    const element = modal.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={modal} className="tools-drawer" aria-label={title} onCancel={close}
    onKeyDown={event => event.stopPropagation()} onClick={event => { if (event.target === modal.current) close() }}>
    <section>
      <header><h2>{title}</h2><button className="btn-icon" onClick={close} aria-label={t('close')}><Icon name="close"/></button></header>
      {panel === 'add' && <AddToList ids={ids} zh={zh}/>}
      {item && <Editor item={item} zh={zh}/>}
    </section>
  </dialog>
}

function AddToList({ ids, zh }: { ids:number[]; zh:boolean }) {
  const { playlists, createPlaylist, addToPlaylist, t, toast } = useRuntime('playlists','createPlaylist','addToPlaylist','t','toast')
  const [title,setTitle] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const add = async (id?:number) => {
    if (busy) return
    setBusy(true)
    try {
      const list = id ?? await createPlaylist(title.trim())
      const added = await addToPlaylist(list,ids)
      toast(added?'success':'info', (zh?'新增 ':'Added ')+added+(zh?' · 跳过 ':' · Skipped ')+(ids.length-added))
      close()
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(false) }
  }
  return <>
    <form className="tool-line" onSubmit={async e=>{e.preventDefault();if (!title.trim()) return; await add()}}>
      <input className="input" autoFocus placeholder={t('newPlaylist')} value={title} onChange={e=>setTitle(e.target.value)}/>
      <button className="btn" type="submit" disabled={busy || !title.trim()}>{t('newPlaylist')}</button>
    </form>
    <small role="alert">{error}</small>
    <div className="tool-results">{playlists.map(list=><button disabled={busy} key={list.id} className="tool-entry" onClick={()=>void add(list.id)}>
      <strong>{list.name}</strong><small>{list.entries.length}</small>
    </button>)}</div>
  </>
}

function Editor({ item, zh }: { item:MediaItem; zh:boolean }) {
  const { updateMeta, t } = useRuntime('updateMeta','t')
  const [error,setError] = useState('')
  const [fields,setFields] = useState({ title:item.title,artist:item.artist,album:item.album })
  return <form className="tool-editor" onSubmit={async e=>{
    e.preventDefault()
    try {await updateMeta(item.id,fields);close()} catch (e) {setError(String(e))}
  }}>
    {(['title','artist','album'] as const).map((key,i)=><label key={key}>{zh?['标题','艺术家','专辑'][i]:['Title','Artist','Album'][i]}
      <input className="input" value={fields[key]} onChange={e=>setFields({...fields,[key]:e.target.value})}/></label>)}
    <button type="button" className="btn" onClick={async()=>{try {
      if(await p(I.libraryPickCover,item.id)) setError(zh?'封面已更新':'Cover updated')
    }catch(e){setError(String(e))}}}>{zh?'更换封面':'Change cover'}</button>
    <small role="status">{error}</small>
    <button className="btn btn-primary">{t('save')}</button>
  </form>
}
