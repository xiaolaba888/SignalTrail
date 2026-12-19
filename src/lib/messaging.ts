import type { Message } from './types'

/** 发送消息给后台并解包 { ok, data | error } */
export async function send<T = unknown>(msg: Message): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as { ok: boolean; data?: T; error?: string } | undefined
  if (!res) throw new Error('后台无响应')
  if (!res.ok) throw new Error(res.error ?? '未知错误')
  return res.data as T
}
