const WINDOW_MS = 60_000
const RATE_LIMIT_MAX = 10
const KV_TTL_SECONDS = 120 // Cloudflare KV requires expirationTtl >= 60

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export function getClientIp(headers: Headers): string {
  const cfIp = headers.get('cf-connecting-ip')?.trim()
  if (cfIp) return cfIp

  const forwarded = headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }

  return 'local'
}

export async function checkIpRateLimit(
  kv: KVNamespace | undefined,
  ip: string,
): Promise<RateLimitResult> {
  if (!kv) {
    return { allowed: true, remaining: RATE_LIMIT_MAX, retryAfterSeconds: 0 }
  }

  const now = Date.now()
  const bucket = Math.floor(now / WINDOW_MS)
  const retryAfterSeconds = Math.max(1, Math.ceil(((bucket + 1) * WINDOW_MS - now) / 1000))
  const key = `rl:${ip}:${bucket}`

  try {
    const raw = await kv.get(key)
    const count = raw ? Number.parseInt(raw, 10) : 0
    const current = Number.isFinite(count) && count > 0 ? count : 0

    if (current >= RATE_LIMIT_MAX) {
      return { allowed: false, remaining: 0, retryAfterSeconds }
    }

    const next = current + 1
    await kv.put(key, String(next), { expirationTtl: KV_TTL_SECONDS })
    return {
      allowed: true,
      remaining: Math.max(0, RATE_LIMIT_MAX - next),
      retryAfterSeconds: 0,
    }
  } catch {
    // Fail open if KV is temporarily unavailable
    return { allowed: true, remaining: RATE_LIMIT_MAX, retryAfterSeconds: 0 }
  }
}
