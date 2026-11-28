import { DurableObject } from 'cloudflare:workers'
import { MonitorTarget } from '../../types/config'
import { workerConfig } from '../../uptime.config'
import { doMonitor, getStatus } from './monitor'
import { formatAndNotify, getServiceDisplayLink, getWorkerLocation } from './util'
import { CompactedMonitorStateWrapper, getFromStore, setToStore } from './store'
import { renderStatusPage } from './render'
import pLimit from 'p-limit'

export interface Env {
  REMOTE_CHECKER_DO: DurableObjectNamespace<RemoteChecker>
  UPTIMEFLARE_D1: D1Database
}

const Worker = {
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const workerLocation = (await getWorkerLocation()) || 'ERROR'
    console.log(`Running scheduled event on ${workerLocation}...`)

    // Create a wrapped MonitorState from stored compacted state
    const state = new CompactedMonitorStateWrapper(await getFromStore(env, 'state'))
    state.data.overallDown = 0
    state.data.overallUp = 0

    let statusChanged = false
    const currentTimeSecond = Math.round(Date.now() / 1000)

    // Parallel check multiple monitors
    // Max concurrent connection is 6 limited by Cloudflare Workers, we use 5 here to be safe
    type CheckResult = { id: string; location: string; status: { ping: number; up: boolean; err: string } }
    let checkQueue: Promise<CheckResult>[] = []
    let checkResult: Record<string, CheckResult> = {};
    const limit = pLimit(5);
    for (const monitor of workerConfig.monitors) {
      checkQueue.push(limit(() => doMonitor(monitor, workerLocation, env)))
    }
    for (const result of await Promise.all(checkQueue)) {
      checkResult[result.id] = result
    }

    // Update each monitor's state based on check results
    for (const monitor of workerConfig.monitors) {
      console.log(`Processing monitor result: ${monitor.name} (${monitor.id})`)

      let monitorStatusChanged = false
      const { location: checkLocation, status } = checkResult[monitor.id]

      // Update counters
      status.up ? state.data.overallUp++ : state.data.overallDown++

      // Update incidents
      // Create a dummy incident to store the start time of the monitoring and simplify logic
      if (state.incidentLen(monitor.id) === 0) {
        state.appendIncident(monitor.id, {
          start: [currentTimeSecond],
          end: currentTimeSecond,
          error: ['dummy'],
        })
      }

      // Then lastIncident here must not be null
      let lastIncident = state.getIncident(monitor.id, state.incidentLen(monitor.id) - 1)

      if (status.up) {
        // Current status is up
        // close existing incident if any
        if (lastIncident.end === null) {
          lastIncident.end = currentTimeSecond
          // write back the modified last incident
          state.setIncident(monitor.id, state.incidentLen(monitor.id) - 1, lastIncident)

          monitorStatusChanged = true
          try {
            if (
              // grace period not set OR ...
              workerConfig.notification?.gracePeriod === undefined ||
              // only when we have sent a notification for DOWN status, we will send a notification for UP status (within 30 seconds of possible drift)
              currentTimeSecond - lastIncident.start[0] >=
                (workerConfig.notification.gracePeriod + 1) * 60 - 30
            ) {
              await formatAndNotify(monitor, true, lastIncident.start[0], currentTimeSecond, 'OK')
            } else {
              console.log(
                `grace period (${workerConfig.notification?.gracePeriod}m) not met, skipping webhook UP notification for ${monitor.name}`
              )
            }

            console.log('Calling config onStatusChange callback...')
            await workerConfig.callbacks?.onStatusChange?.(
              env,
              monitor,
              true,
              lastIncident.start[0],
              currentTimeSecond,
              'OK'
            )
          } catch (e) {
            console.log('Error calling callback: ')
            console.log(e)
          }
        }
      } else {
        // Current status is down
        // open new incident if not already open
        if (lastIncident.end !== null) {
          state.appendIncident(monitor.id, {
            start: [currentTimeSecond],
            end: null,
            error: [status.err],
          })
          monitorStatusChanged = true
        } else if (lastIncident.end === null && lastIncident.error.slice(-1)[0] !== status.err) {
          // append if the error message changes
          lastIncident.start.push(currentTimeSecond)
          lastIncident.error.push(status.err)

          // write back the modified last incident
          state.setIncident(monitor.id, state.incidentLen(monitor.id) - 1, lastIncident)
          monitorStatusChanged = true
        }

        const currentIncident = state.getIncident(monitor.id, state.incidentLen(monitor.id) - 1)
        try {
          if (
            // monitor status changed AND...
            (monitorStatusChanged &&
              // grace period not set OR ...
              (workerConfig.notification?.gracePeriod === undefined ||
                // have sent a notification for DOWN status
                currentTimeSecond - currentIncident.start[0] >=
                  (workerConfig.notification.gracePeriod + 1) * 60 - 30)) ||
            // grace period is set AND...
            (workerConfig.notification?.gracePeriod !== undefined &&
              // grace period is met
              currentTimeSecond - currentIncident.start[0] >=
                workerConfig.notification.gracePeriod * 60 - 30 &&
              currentTimeSecond - currentIncident.start[0] <
                workerConfig.notification.gracePeriod * 60 + 30)
          ) {
            if (
              currentIncident.start[0] !== currentTimeSecond &&
              workerConfig.notification?.skipErrorChangeNotification
            ) {
              console.log(
                'Skipping notification for following error reason change due to user config'
              )
            } else {
              await formatAndNotify(
                monitor,
                false,
                currentIncident.start[0],
                currentTimeSecond,
                status.err
              )
            }
          } else {
            console.log(
              `Grace period (${workerConfig.notification
                ?.gracePeriod}m) not met or no change (currently down for ${
                currentTimeSecond - currentIncident.start[0]
              }s, changed ${monitorStatusChanged}), skipping webhook DOWN notification for ${
                monitor.name
              }`
            )
          }

          if (monitorStatusChanged) {
            console.log('Calling config onStatusChange callback...')
            await workerConfig.callbacks?.onStatusChange?.(
              env,
              monitor,
              false,
              currentIncident.start[0],
              currentTimeSecond,
              status.err
            )
          }
        } catch (e) {
          console.log('Error calling callback: ')
          console.log(e)
        }

        try {
          console.log('Calling config onIncident callback...')
          await workerConfig.callbacks?.onIncident?.(
            env,
            monitor,
            currentIncident.start[0],
            currentTimeSecond,
            status.err
          )
        } catch (e) {
          console.log('Error calling callback: ')
          console.log(e)
        }
      }

      // append to latency data
      state.appendLatency(monitor.id, {
        loc: checkLocation,
        ping: status.ping,
        time: currentTimeSecond,
      })

      // discard old data
      while (state.getFirstLatency(monitor.id).time < currentTimeSecond - 12 * 60 * 60) {
        state.unshiftLatency(monitor.id)
      }

      // discard old incidents
      while (
        state.incidentLen(monitor.id) > 0 &&
        state.getIncident(monitor.id, 0).end &&
        state.getIncident(monitor.id, 0).end! < currentTimeSecond - 90 * 24 * 60 * 60
      ) {
        state.shiftIncident(monitor.id)
      }

      if (
        state.incidentLen(monitor.id) === 0 ||
        (state.getIncident(monitor.id, 0).start[0] > currentTimeSecond - 90 * 24 * 60 * 60 &&
          state.getIncident(monitor.id, 0).error[0] != 'dummy')
      ) {
        // put the dummy incident back
        state.unshiftIncident(monitor.id, {
          start: [currentTimeSecond - 90 * 24 * 60 * 60],
          end: currentTimeSecond - 90 * 24 * 60 * 60,
          error: ['dummy'],
        })
      }

      statusChanged ||= monitorStatusChanged
    }

    console.log(
      `statusChanged: ${statusChanged}, lastUpdate: ${state.data.lastUpdate}, currentTime: ${currentTimeSecond}`
    )
    // Update state
    // Allow for a cooldown period before writing to storage
    if (
      statusChanged ||
      currentTimeSecond - state.data.lastUpdate >=
        (workerConfig.kvWriteCooldownMinutes ?? 3) * 60 - 10 // Allow for 10 seconds of clock drift
    ) {
      console.log('Updating state...')
      state.data.lastUpdate = currentTimeSecond
      await setToStore(env, 'state', state.getCompactedStateStr())
    } else {
      console.log('Skipping state update due to cooldown period.')
    }
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const state = new CompactedMonitorStateWrapper(await getFromStore(env, 'state'))

    const BOT_TOKEN = '9235185859:AAEe4jAd5E-o6sDvoxToNxfy0-btckzH_ts'
    const AUTHORIZED_CHATS = ['91701266', '39905995']

    // 1. Telegram Webhook Handler (For /start, access verification, and /status)
    if (request.method === 'POST' && url.pathname === '/telegram-webhook') {
      try {
        const update = await request.json<any>()
        const message = update?.message || update?.edited_message
        if (message && message.chat && message.chat.id) {
          const chatId = String(message.chat.id)
          const firstName = message.from?.first_name || 'کاربر گرامی'
          const text = (message.text || '').trim()

          const isAuthorized = AUTHORIZED_CHATS.includes(chatId)

          let replyText = ''

          if (isAuthorized) {
            if (text === '/status') {
              let monitorStatuses = ''
              let totalUptimeSum = 0

              for (const m of workerConfig.monitors) {
                const incLen = state.incidentLen(m.id)
                let isUp = true
                let downSec = 0

                for (let i = 0; i < incLen; i++) {
                  try {
                    const inc = state.getIncident(m.id, i)
                    if (!inc.error || inc.error[0] === 'dummy') continue
                    const start = inc.start[0]
                    const end = inc.end || Math.round(Date.now() / 1000)
                    downSec += Math.max(0, end - start)
                  } catch (e) {}
                }

                if (incLen > 0) {
                  try {
                    const lastInc = state.getIncident(m.id, incLen - 1)
                    if (lastInc.end === null) isUp = false
                  } catch (e) {}
                }

                const totalSec = 90 * 86400
                const uptimeNum = Math.max(0, Math.min(100, ((totalSec - downSec) / totalSec) * 100))
                totalUptimeSum += uptimeNum
                const uptimeVal = uptimeNum.toFixed(3) + '%'

                const icon = isUp ? '✅' : '🔴'
                const statusStr = isUp ? 'پایدار و آنلاین' : 'دارای اختلال'
                const link = getServiceDisplayLink(m)
                monitorStatuses += `${icon} *${m.name}*\n   └ نشانی: ${link}\n   └ وضعیت: ${statusStr}\n   └ پایداری ۹۰ روزه: ${uptimeVal}\n\n`
              }

              const overallUptimeVal =
                workerConfig.monitors.length > 0
                  ? (totalUptimeSum / workerConfig.monitors.length).toFixed(3) + '%'
                  : '100.000%'

              const shamsiTime = new Intl.DateTimeFormat('fa-IR', {
                timeZone: 'Asia/Tehran',
                dateStyle: 'short',
                timeStyle: 'medium',
              }).format(new Date())

              replyText = `📊 وضعیت لحظه‌ای سرویس‌های پتــیمار:\n🔹 پایداری کل سامانه‌ها: ${overallUptimeVal}\n\n${monitorStatuses}⏰ زمان استعلام: ${shamsiTime}\n🌐 مشاهده زنده: https://status.petimar.net`
            } else {
              // Welcome message for /start and greetings
              replyText = `👋 سلام ${firstName} عزیز،\n\n✅ شما دسترسی مجاز به سامانه پایشگر پایداری سرویس‌های پتــیمار را دارید و خوش آمدید.\n\n🔔 تمام هشدارهای لحظه‌ای مربوط به بروز اختلال، قطعی یا رفع مشکل سرویس‌ها به صورت خودکار برای شما ارسال خواهد شد.\n\n🌐 صفحه وضعیت زنده:\nhttps://status.petimar.net\n\n💡 برای بررسی وضعیت فعلی در هر زمان، می‌توانید دستور /status را ارسال فرمایید.`
            }
          } else {
            // Unauthorized user
            replyText = `⛔️ دسترسی غیرمجاز!\n\nسلام ${firstName} گرامی،\nشما در حال حاضر دسترسی به دریافت هشدارهای سامانه پایشگر پتــیمار را ندارید.\n\nلطفاً جهت هماهنگی و فعال‌سازی دسترسی، با مدیر فنی تماس حاصل فرمایید.\n\n🆔 شناسه کاربری شما (Chat ID):\n\`${chatId}\``
          }

          // Send response back to Telegram chat
          await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: replyText,
              parse_mode: 'Markdown',
            }),
          })
        }
        return new Response('OK', { status: 200 })
      } catch (err: any) {
        console.error('Error handling Telegram webhook:', err)
        return new Response('OK', { status: 200 })
      }
    }

    if (url.pathname === '/setup-bot-webhook') {
      const webhookUrl = 'https://status.petimar.net/telegram-webhook'
      const tgRes = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/setWebhook?url=${encodeURIComponent(
          webhookUrl
        )}&drop_pending_updates=true`
      )
      const data = await tgRes.json()
      return new Response(JSON.stringify({ webhookUrl, telegramResponse: data }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/setup-bot-profile') {
      const results: any = {}

      // 1. setMyName
      const nameRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setMyName`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'پایشگر پایداری پتــیمار' }),
      })
      results.name = await nameRes.json()

      // 2. setMyShortDescription (About)
      const aboutRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setMyShortDescription`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          short_description: 'سامانه پایش آنلاین و لحظه‌ای پایداری وب‌سایت، سرویس‌ها و زیرساخت‌های پتــیمار',
        }),
      })
      results.about = await aboutRes.json()

      // 3. setMyDescription (Description before start)
      const descText =
        'سامانه رسمی پایش وضعیت و آپ‌تایم سرویس‌های پتــیمار (Petimar).\n\n🔔 اطلاع‌رسانی خودکار و لحظه‌ای در صورت بروز اختلال یا قطعی\n✅ اعلام رفع اختلال و بازگشت به شرایط پایدار\n📊 استعلام آنلاین سلامت سرویس‌ها با دستور /status\n\n🌐 مشاهده داشبورد زنده:\nhttps://status.petimar.net'
      const descRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setMyDescription`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: descText }),
      })
      results.description = await descRes.json()

      // 4. setMyCommands
      const commandsRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setMyCommands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          commands: [
            { command: 'start', description: 'بررسی سطح دسترسی و راهنمای ربات' },
            { command: 'status', description: 'استعلام لحظه‌ای وضعیت کلیه سرویس‌ها' },
          ],
        }),
      })
      results.commands = await commandsRes.json()

      return new Response(JSON.stringify(results), {
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (url.pathname === '/trigger') {
      try {
        await Worker.scheduled({} as any, env, ctx)
        return new Response(JSON.stringify({ status: 'success', message: 'Manual check completed' }), {
          headers: { 'Content-Type': 'application/json' },
        })
      } catch (err: any) {
        return new Response(JSON.stringify({ status: 'error', error: err?.message || String(err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/bot-info') {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getMe`)
      return new Response(await res.text(), { headers: { 'Content-Type': 'application/json' } })
    }

    if (url.pathname === '/bot-updates') {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getUpdates`)
      return new Response(await res.text(), { headers: { 'Content-Type': 'application/json' } })
    }

    if (url.pathname === '/test-telegram') {
      try {
        const shamsiTime = new Intl.DateTimeFormat('fa-IR', {
          timeZone: 'Asia/Tehran',
          dateStyle: 'short',
          timeStyle: 'medium',
        }).format(new Date())

        const gregTime = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Tehran',
          dateStyle: 'short',
          timeStyle: 'medium',
        }).format(new Date())

        const testMsg = `🔔 [پایشگر پایداری سرویس‌های پتــیمار]\n✅ تست موفقیت‌آمیز قالب جدید اعلان‌های تلگرام همراه با درج نشانی سرویس‌ها.\n\n🔗 نشانی نمونه: https://petimar.net\n📅 تاریخ شمسی: ${shamsiTime}\n🗓 تاریخ میلادی: ${gregTime}\n🌐 سامانه وضعیت: https://status.petimar.net`

        const results: any[] = []
        for (const chatId of AUTHORIZED_CHATS) {
          const tgRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: testMsg,
            }),
          })
          results.push({ chatId, ok: tgRes.ok, status: tgRes.status, data: await tgRes.json() })
        }
        return new Response(JSON.stringify({ success: true, results }), {
          headers: { 'Content-Type': 'application/json' },
        })
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err?.message || String(err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })
      }
    }

    if (url.pathname === '/api/data') {
      let monitors: Record<string, any> = {}
      for (const m of workerConfig.monitors) {
        const incLen = state.incidentLen(m.id)
        let isUp = true
        let error = 'OK'
        if (incLen > 0) {
          try {
            const lastInc = state.getIncident(m.id, incLen - 1)
            if (lastInc.end === null) {
              isUp = false
              error = lastInc.error[lastInc.error.length - 1]
            }
          } catch (e) {}
        }
        const lat = state.getLastLatency(m.id)
        monitors[m.id] = {
          name: m.name,
          tooltip: m.tooltip,
          up: isUp,
          latency: lat.ping,
          location: lat.loc,
          message: error,
        }
      }

      return new Response(
        JSON.stringify({
          success: true,
          up: state.data.overallUp,
          down: state.data.overallDown,
          lastUpdate: state.data.lastUpdate,
          monitors,
        }),
        {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
          },
        }
      )
    }

    if (url.pathname === '/api/badge') {
      const isUp = state.data.overallDown === 0
      const color = isUp ? '#46DEA3' : '#EF4444'
      const textColor = isUp ? '#13A28A' : '#ffffff'
      const statusText = isUp ? 'عملیاتی' : 'اختلال'
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="135" height="22" viewBox="0 0 135 22">
        <rect width="68" height="22" rx="4" fill="${color}"/>
        <rect x="67" width="68" height="22" rx="4" fill="#272A2B"/>
        <rect x="64" width="6" height="22" fill="#272A2B"/>
        <text x="34" y="15" fill="${textColor}" text-anchor="middle" font-family="'Vazirmatn', -apple-system, sans-serif" font-size="11" font-weight="700">${statusText}</text>
        <text x="101" y="15" fill="#ffffff" text-anchor="middle" font-family="'Vazirmatn', -apple-system, sans-serif" font-size="11" font-weight="700">پتــیمار</text>
      </svg>`
      return new Response(svg, {
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        },
      })
    }

    // Default route: Render beautiful Status Page HTML
    const html = renderStatusPage(state)
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
      },
    })
  },
}

export default Worker

export class RemoteChecker extends DurableObject {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
  }

  async getLocationAndStatus(
    monitor: MonitorTarget
  ): Promise<{ location: string; status: { ping: number; up: boolean; err: string } }> {
    const colo = (await getWorkerLocation()) as string
    console.log(`Running remote checker (DurableObject) at ${colo}...`)
    const status = await getStatus(monitor)
    return {
      location: colo,
      status: status,
    }
  }

  async kill() {
    // Throwing an error in `blockConcurrencyWhile` will terminate the Durable Object instance
    // https://developers.cloudflare.com/durable-objects/api/state/#blockconcurrencywhile
    this.ctx.blockConcurrencyWhile(async () => {
      throw 'killed'
    })
  }
}
