import { MonitorTarget, WebhookConfig } from '../../types/config'
import { maintenances, workerConfig } from '../../uptime.config'

async function getWorkerLocation() {
  const res = await fetch('https://cloudflare.com/cdn-cgi/trace')
  const text = await res.text()

  const colo = /^colo=(.*)$/m.exec(text)?.[1]
  return colo
}

const fetchTimeout = (
  url: string,
  ms: number,
  { signal, ...options }: RequestInit<RequestInitCfProperties> | undefined = {}
): Promise<Response> => {
  const controller = new AbortController()
  const promise = fetch(url, { signal: controller.signal, ...options })
  if (signal) signal.addEventListener('abort', () => controller.abort())
  const timeout = setTimeout(() => controller.abort(), ms)
  return promise.finally(() => clearTimeout(timeout))
}

function withTimeout<T>(millis: number, promise: Promise<T>): Promise<T> {
  const timeout = new Promise<T>((resolve, reject) =>
    setTimeout(() => reject(new Error(`Promise timed out after ${millis}ms`)), millis)
  )

  return Promise.race([promise, timeout])
}

function getServiceDisplayLink(monitor: any): string {
  if (!monitor) return ''
  if (monitor.id === 'mellipayamak_sms_service') {
    return 'https://console.melipayamak.com'
  }
  if (monitor.target) {
    if (monitor.target.startsWith('http://') || monitor.target.startsWith('https://')) {
      try {
        const u = new URL(monitor.target)
        if (u.hostname.includes('melipayamak.com')) {
          return 'https://console.melipayamak.com'
        }
        return monitor.target
      } catch (e) {
        return monitor.target
      }
    }
    return monitor.target
  }
  return monitor.statusPageLink || ''
}

function formatStatusChangeNotification(
  monitor: any,
  isUp: boolean,
  timeIncidentStart: number,
  timeNow: number,
  reason: string,
  timeZone: string
) {
  const shamsiFormatter = new Intl.DateTimeFormat('fa-IR', {
    timeZone: timeZone || 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  const gregFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  const downtimeDuration = Math.max(1, Math.round((timeNow - timeIncidentStart) / 60))
  const shamsiNow = shamsiFormatter.format(new Date(timeNow * 1000))
  const gregNow = gregFormatter.format(new Date(timeNow * 1000))
  const shamsiStart = shamsiFormatter.format(new Date(timeIncidentStart * 1000))
  const gregStart = gregFormatter.format(new Date(timeIncidentStart * 1000))

  const serviceLink = getServiceDisplayLink(monitor)
  const linkLine = serviceLink ? `\n🔗 نشانی سرویس: ${serviceLink}` : ''

  if (isUp) {
    return `✅ رفع اختلال: ${monitor.name}\nسرویس مجدداً فعال و پایدار گردید.${linkLine}\n\n⏱ مدت زمان قطعی: ${downtimeDuration} دقیقه\n📅 تاریخ شمسی: ${shamsiNow}\n🗓 تاریخ میلادی: ${gregNow}\n🌐 سامانه وضعیت: https://status.petimar.net`
  } else if (timeNow == timeIncidentStart) {
    return `🔴 هشدار قطعی: ${monitor.name}\nسرویس از دسترس خارج شده است.${linkLine}\n\n⚠️ جزئیات خطا: ${reason || 'عدم دریافت پاسخ'}\n📅 تاریخ شمسی: ${shamsiNow}\n🗓 تاریخ میلادی: ${gregNow}\n🌐 سامانه وضعیت: https://status.petimar.net`
  } else {
    return `🔴 تداوم قطعی: ${monitor.name}\nسرویس همچنان در دسترس نمی‌باشد.${linkLine}\n\n⏱ مدت زمان قطعی تا این لحظه: ${downtimeDuration} دقیقه\n⚠️ جزئیات خطا: ${reason || 'عدم دریافت پاسخ'}\n📅 زمان شروع (شمسی): ${shamsiStart}\n🗓 زمان شروع (میلادی): ${gregStart}\n🌐 سامانه وضعیت: https://status.petimar.net`
  }
}

function templateWebhookPlayload(payload: any, message: string) {
  for (const key in payload) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      if (payload[key] === '$MSG') {
        payload[key] = message
      } else if (typeof payload[key] === 'object' && payload[key] !== null) {
        templateWebhookPlayload(payload[key], message)
      }
    }
  }
}

async function webhookNotify(webhook: WebhookConfig, message: string) {
  if (Array.isArray(webhook)) {
    for (const w of webhook) {
      await webhookNotify(w, message)
    }
    return
  }

  console.log(
    'Sending webhook notification: ' + JSON.stringify(message) + ' to webhook ' + webhook.url
  )
  try {
    let url = webhook.url
    let method = webhook.method
    let headers = new Headers(webhook.headers as any)
    let payloadTemplated: { [key: string]: string | number } = JSON.parse(
      JSON.stringify(webhook.payload)
    )
    templateWebhookPlayload(payloadTemplated, message)
    let body = undefined

    switch (webhook.payloadType) {
      case 'param':
        method = method ?? 'GET'
        const urlTmp = new URL(url)
        for (const [k, v] of Object.entries(payloadTemplated)) {
          urlTmp.searchParams.append(k, v.toString())
        }
        url = urlTmp.toString()
        break
      case 'json':
        method = method ?? 'POST'
        if (headers.get('content-type') === null) {
          headers.set('content-type', 'application/json')
        }
        body = JSON.stringify(payloadTemplated)
        break
      case 'x-www-form-urlencoded':
        method = method ?? 'POST'
        if (headers.get('content-type') === null) {
          headers.set('content-type', 'application/x-www-form-urlencoded')
        }
        body = new URLSearchParams(payloadTemplated as any).toString()
        break
      default:
        throw 'Unrecognized payload type: ' + webhook.payloadType
    }

    console.log(
      `Webhook finalized parameters: ${method} ${url}, headers ${JSON.stringify(
        Object.fromEntries(headers.entries())
      )}, body ${JSON.stringify(body)}`
    )
    const resp = await fetchTimeout(url, webhook.timeout ?? 5000, { method, headers, body })

    if (!resp.ok) {
      console.log(
        'Error calling webhook server, code: ' + resp.status + ', response: ' + (await resp.text())
      )
    } else {
      console.log('Webhook notification sent successfully, code: ' + resp.status)
    }
  } catch (e) {
    console.log('Error calling webhook server: ' + e)
  }
}

// Auxiliary function to format notification and send it via webhook
const formatAndNotify = async (
  monitor: MonitorTarget,
  isUp: boolean,
  timeIncidentStart: number,
  timeNow: number,
  reason: string
) => {
  // Skip notification if monitor is in the skip list
  const skipList = workerConfig.notification?.skipNotificationIds
  if (skipList && skipList.includes(monitor.id)) {
    console.log(`Skipping notification for ${monitor.name} (${monitor.id} in skipNotificationIds)`)
    return
  }

  // Skip notification if monitor is in maintenance
  const maintenanceList = maintenances
    .filter(
      (m) =>
        new Date(timeNow * 1000) >= new Date(m.start) &&
        (!m.end || new Date(timeNow * 1000) <= new Date(m.end))
    )
    .map((e) => e.monitors || [])
    .flat()

  if (maintenanceList.includes(monitor.id)) {
    console.log(`Skipping notification for ${monitor.name} (in maintenance)`)
    return
  }

  if (workerConfig.notification?.webhook) {
    const notification = formatStatusChangeNotification(
      monitor,
      isUp,
      timeIncidentStart,
      timeNow,
      reason,
      workerConfig.notification?.timeZone ?? 'Etc/GMT'
    )
    await webhookNotify(workerConfig.notification.webhook, notification)
  } else {
    console.log(`Webhook not set, skipping notification for ${monitor.name}`)
  }
}

export {
  getWorkerLocation,
  fetchTimeout,
  withTimeout,
  webhookNotify,
  getServiceDisplayLink,
  formatStatusChangeNotification,
  formatAndNotify,
}
