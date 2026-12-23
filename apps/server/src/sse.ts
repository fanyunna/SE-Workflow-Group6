import type { EventEnvelope } from '@se-workflow/contracts'

export interface SseClient {
  write(chunk: string): void
  close(): void
}

interface Subscriber {
  runId: string
  client: SseClient
  lastSentSeq: number
}

/** 单运行事件流：先回补历史，再无缝切换实时流；去重、缺口回补提示与心跳。 */
export class EventHub {
  private readonly subscribers = new Set<Subscriber>()
  private readonly heartbeat: NodeJS.Timeout

  constructor(heartbeatMs = 15_000) {
    this.heartbeat = setInterval(() => {
      for (const sub of this.subscribers) {
        try {
          sub.client.write(': ping\n\n')
        } catch {
          this.remove(sub)
        }
      }
    }, heartbeatMs)
    this.heartbeat.unref?.()
  }

  close(): void {
    clearInterval(this.heartbeat)
    for (const sub of [...this.subscribers]) {
      try {
        sub.client.close()
      } catch {
        // ignore
      }
    }
    this.subscribers.clear()
  }

  private remove(sub: Subscriber): void {
    this.subscribers.delete(sub)
  }

  /** 订阅一个运行的实时事件；返回取消函数。 */
  subscribe(runId: string, client: SseClient, onError?: (err: unknown) => void): () => void {
    const sub: Subscriber = { runId, client, lastSentSeq: 0 }
    this.subscribers.add(sub)
    return () => {
      this.remove(sub)
      try {
        client.close()
      } catch (err) {
        onError?.(err)
      }
    }
  }

  /** 向某个运行的订阅者推送已提交事件；同一订阅者遇到重复/倒退序号时忽略。 */
  publish(event: EventEnvelope): void {
    const frame = formatFrame(event)
    for (const sub of [...this.subscribers]) {
      if (sub.runId !== event.runId) continue
      if (event.seq <= sub.lastSentSeq) continue
      try {
        sub.client.write(frame)
        sub.lastSentSeq = event.seq
      } catch {
        this.remove(sub)
      }
    }
  }

  /** 发送控制事件（不占运行事件序号），如 snapshot.required。 */
  sendControl(runId: string, event: string, data: Record<string, unknown>): void {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const sub of [...this.subscribers]) {
      if (sub.runId !== runId) continue
      try {
        sub.client.write(frame)
      } catch {
        this.remove(sub)
      }
    }
  }

  /** 订阅时回补历史；若请求的 after 超过当前可用序号或发现缺口，提示客户端重建快照。 */
  replay(runId: string, events: EventEnvelope[], afterSeq: number, lastSeq: number, client: SseClient): { lastSentSeq: number; gap: boolean } {
    let expected = afterSeq + 1
    let lastSent = afterSeq
    if (afterSeq > lastSeq) {
      return { lastSentSeq: afterSeq, gap: true }
    }
    for (const event of events) {
      if (event.seq <= afterSeq) continue
      if (event.seq > expected) {
        return { lastSentSeq: lastSent, gap: true }
      }
      client.write(formatFrame(event))
      lastSent = event.seq
      expected = event.seq + 1
    }
    if (lastSent < lastSeq) return { lastSentSeq: lastSent, gap: true }
    return { lastSentSeq: lastSent, gap: false }
  }

  /** 订阅者当前已发送的最大序号（回补完成后用于去重）。 */
  setLastSent(runId: string, client: SseClient, seq: number): void {
    for (const sub of this.subscribers) {
      if (sub.runId === runId && sub.client === client) sub.lastSentSeq = seq
    }
  }
}

export function formatFrame(event: EventEnvelope): string {
  return `id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`
}
