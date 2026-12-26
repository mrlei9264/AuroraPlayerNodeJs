import { useSyncExternalStore } from 'react'

export interface Job {
  id: number
  title: string
  scanned: number
  completed: number
  skipped: number
  failures: number
  errors: string[]
  status: 'running' | 'done' | 'cancelled'
}
let jobs: Job[] = []
let next = 0
const listeners = new Set<() => void>()
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
const snapshot = () => jobs
export const useJobs = () => useSyncExternalStore(subscribe, snapshot, snapshot)
const running = new Map<number, AbortController>()
export function cancelJob(id: number) { running.get(id)?.abort() }

export async function runJob(title: string, work: (job: Job, signal: AbortSignal, update: () => void, fail: (reason: string) => void) => Promise<void>) {
  const controller = new AbortController()
  const job: Job = { id: ++next, title, scanned: 0, completed: 0, skipped: 0, failures: 0, errors: [], status: 'running' }
  running.set(job.id, controller)
  let last = -Infinity
  const update = () => {
    if (job.status === 'running' && performance.now() - last < 100) return
    last = performance.now()
    jobs = [{ ...job, errors: [...job.errors] }, ...jobs.filter(j => j.id !== job.id)]
      .filter((j, i) => i < 20 || j.status === 'running')
    for (const fn of listeners) fn()
  }
  const fail = (reason: string) => { job.failures++; if (job.errors.length < 10) job.errors.push(reason) }
  update()
  try { await work(job, controller.signal, update, fail) }
  catch (error) { if (!controller.signal.aborted) fail(String(error)) }
  finally {
    job.status = controller.signal.aborted ? 'cancelled' : 'done'
    running.delete(job.id)
    update()
  }
  return job
}
