import { MonitorTarget } from '../../types/config'
import { CompactedMonitorStateWrapper } from './store'
import { pageConfig, workerConfig } from '../../uptime.config'

export function renderStatusPage(state: CompactedMonitorStateWrapper): string {
  const isAllUp = state.data.overallDown === 0
  const totalMonitors = workerConfig.monitors.length
  const upMonitors = state.data.overallUp
  const downMonitors = state.data.overallDown

  let uncompactedState: any = null
  try {
    uncompactedState = state.uncompact()
  } catch (e) {
    console.error('Error uncompacting state:', e)
  }

  const latencyDataMap: Record<string, { time: number; ping: number; loc: string }[]> = {}
  const nowSec = Math.round(Date.now() / 1000)

  // Extract all real incidents from D1 for history section
  interface IncidentItem {
    monitorId: string
    monitorName: string
    start: number
    end: number | null
    durationMin: number
    isResolved: boolean
    error: string
    shamsiDate: string
    gregDate: string
    dateISO: string
  }

  const allIncidents: IncidentItem[] = []

  const shamsiDateFormatter = new Intl.DateTimeFormat('fa-IR', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

  const gregDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })

  let totalAllMonitorsUptimeSum = 0

  const monitorsData = workerConfig.monitors.map((m) => {
    let isUp = true
    let errorMessage = 'عملیاتی'
    const incLen = state.incidentLen(m.id)
    if (incLen > 0) {
      try {
        const lastInc = state.getIncident(m.id, incLen - 1)
        if (lastInc.end === null) {
          isUp = false
          errorMessage = 'اختلال موقت'
        }
      } catch (e) {}
    }

    let lastPing = 0
    let lastLoc = 'CF-Edge'
    try {
      const lat = state.getLastLatency(m.id)
      lastPing = lat.ping
      lastLoc = lat.loc || 'CF-Edge'
    } catch (e) {}

    // Extract latency points for chart
    const points = uncompactedState?.latency?.[m.id] || []
    latencyDataMap[m.id] = points.map((p: any) => ({
      time: p.time,
      ping: p.ping,
      loc: p.loc || 'CF',
    }))

    // Process live incidents for this monitor from D1
    const monitorRawIncidents = uncompactedState?.incident?.[m.id] || []
    const monitorRealIncidents: any[] = []

    for (const inc of monitorRawIncidents) {
      if (!inc.error || inc.error[0] === 'dummy') continue
      monitorRealIncidents.push(inc)

      const start = inc.start[0]
      const end = inc.end
      const durationMin = end
        ? Math.max(1, Math.round((end - start) / 60))
        : Math.max(1, Math.round((nowSec - start) / 60))
      const err = inc.error[inc.error.length - 1] || 'خطای اتصال'

      let shamsiDate = ''
      let gregDate = ''
      try {
        shamsiDate = shamsiDateFormatter.format(new Date(start * 1000))
        gregDate = gregDateFormatter.format(new Date(start * 1000))
      } catch (e) {
        shamsiDate = new Date(start * 1000).toLocaleString('fa-IR')
        gregDate = new Date(start * 1000).toISOString()
      }

      allIncidents.push({
        monitorId: m.id,
        monitorName: m.name,
        start,
        end,
        durationMin,
        isResolved: end !== null,
        error: err,
        shamsiDate,
        gregDate,
        dateISO: new Date(start * 1000).toISOString().split('T')[0],
      })
    }

    // 90 days calculation based purely on real D1 probe records
    const dailyBars: {
      dayLabel: string
      uptime: number
      downMin: number
      statusColor: string
      barTitle: string
    }[] = []

    let totalDownSeconds90d = 0

    for (let i = 0; i < 90; i++) {
      // i = 0 is today (latest bar on right in RTL), i = 89 is 90 days ago
      const dayEnd = nowSec - i * 86400
      const dayStart = dayEnd - 86400
      let dayDownSec = 0

      // Check live incidents in D1
      for (const inc of monitorRealIncidents) {
        const incStart = inc.start[0]
        const incEnd = inc.end || nowSec
        if (incStart < dayEnd && incEnd > dayStart) {
          const overlapStart = Math.max(incStart, dayStart)
          const overlapEnd = Math.min(incEnd, dayEnd)
          dayDownSec += Math.max(0, overlapEnd - overlapStart)
        }
      }

      const dayDate = new Date(dayStart * 1000)
      const dayDateISO = dayDate.toISOString().split('T')[0]

      totalDownSeconds90d += dayDownSec
      const downMin = Math.round(dayDownSec / 60)
      const uptime = Math.max(0, Math.min(100, ((86400 - dayDownSec) / 86400) * 100))

      let dayDateShamsi = ''
      try {
        dayDateShamsi = new Intl.DateTimeFormat('fa-IR', {
          timeZone: 'Asia/Tehran',
          month: 'numeric',
          day: 'numeric',
        }).format(dayDate)
      } catch (e) {
        dayDateShamsi = ''
      }

      const dayLabel = i === 0 ? 'امروز' : i === 1 ? 'دیروز' : `${i} روز قبل (${dayDateShamsi})`

      let statusColor = '#46DEA3' // Default green
      let barTitle = ''

      if (downMin > 0) {
        if (i === 0) {
          // Today (last box on the right in RTL):
          // If the service has recovered and is currently UP, turn it green!
          if (isUp) {
            statusColor = '#46DEA3' // Green because service is currently operational!
            barTitle = `امروز: پایدار و فعال (رفع اختلال ${downMin} دقیقه‌ای قبلی)`
          } else {
            statusColor = '#EF4444' // Red if currently down!
            barTitle = `امروز: دارای اختلال (${downMin} دقیقه قطعی)`
          }
        } else {
          // Earlier days in history (further back / در عقب‌تر):
          // Show the outage in its proper place in the timeline!
          if (uptime >= 98) {
            statusColor = '#F59E0B' // Amber/Orange
          } else {
            statusColor = '#EF4444' // Red
          }
          barTitle = `${dayLabel}: ${uptime.toFixed(3)}% پایداری (${downMin} دقیقه قطعی)`
        }
      } else {
        barTitle = i === 0 ? 'امروز: ۱۰۰.۰۰۰٪ پایداری کامل و فعال' : `${dayLabel}: ۱۰۰.۰۰۰٪ پایداری (بدون قطعی)`
      }

      dailyBars.push({
        dayLabel,
        uptime,
        downMin,
        statusColor,
        barTitle,
      })
    }

    const totalMonitoredSeconds = 90 * 86400
    const monitorOverallUptimeNum = Math.max(
      0,
      ((totalMonitoredSeconds - totalDownSeconds90d) / totalMonitoredSeconds) * 100
    )
    const monitorOverallUptime = monitorOverallUptimeNum.toFixed(3)
    totalAllMonitorsUptimeSum += monitorOverallUptimeNum

    return {
      id: m.id,
      name: m.name,
      tooltip: m.tooltip || '',
      statusPageLink: m.statusPageLink || '',
      isUp,
      errorMessage,
      lastPing,
      lastLoc,
      dailyBars,
      overallUptime: monitorOverallUptime,
    }
  })

  // Sort incidents by start time descending (newest first)
  allIncidents.sort((a, b) => b.start - a.start)

  // Group ALL incidents by date (dateISO) so multiple incidents in a single day are grouped together
  const incidentsByDate: Record<string, IncidentItem[]> = {}
  for (const inc of allIncidents) {
    if (!incidentsByDate[inc.dateISO]) {
      incidentsByDate[inc.dateISO] = []
    }
    incidentsByDate[inc.dateISO].push(inc)
  }

  interface DailyIncidentGroup {
    dateISO: string
    shamsiDate: string
    daysAgo: number
    isRecent: boolean // <= 3 days
    totalDurationMin: number
    items: IncidentItem[]
    services: { name: string; durationMin: number; errors: string[] }[]
    reasons: string[]
  }

  const allDailyGroups: DailyIncidentGroup[] = Object.keys(incidentsByDate)
    .sort((a, b) => b.localeCompare(a)) // Newest dates first
    .map((dateISO) => {
      const items = incidentsByDate[dateISO]
      const firstItem = items[0]
      const daysAgo = Math.max(0, Math.floor((nowSec - firstItem.start) / 86400))
      const isRecent = daysAgo <= 3

      let shamsiDate = ''
      try {
        shamsiDate = new Intl.DateTimeFormat('fa-IR', {
          timeZone: 'Asia/Tehran',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        }).format(new Date(firstItem.start * 1000))
      } catch (e) {
        shamsiDate = firstItem.shamsiDate
      }

      // Group by service on this day
      const serviceMap = new Map<string, { durationMin: number; errors: Set<string> }>()
      for (const it of items) {
        const entry = serviceMap.get(it.monitorName) || { durationMin: 0, errors: new Set<string>() }
        entry.durationMin += it.durationMin
        if (it.error) entry.errors.add(it.error)
        serviceMap.set(it.monitorName, entry)
      }

      const services = Array.from(serviceMap.entries()).map(([name, val]) => ({
        name,
        durationMin: val.durationMin,
        errors: Array.from(val.errors),
      }))

      const totalDurationMin = services.reduce((sum, s) => sum + s.durationMin, 0)
      const reasons = Array.from(new Set(items.map((it) => it.error).filter(Boolean)))

      return {
        dateISO,
        shamsiDate,
        daysAgo,
        isRecent,
        totalDurationMin,
        items,
        services,
        reasons,
      }
    })

  const recentDailyGroups = allDailyGroups.filter((g) => g.isRecent)
  const olderDailyGroups = allDailyGroups.filter((g) => !g.isRecent)

  const overallUptimeAllMonitors =
    totalMonitors > 0 ? (totalAllMonitorsUptimeSum / totalMonitors).toFixed(3) : '100.000'

  let lastUpdateTime = 'در حال پایش...'
  if (state.data.lastUpdate) {
    try {
      lastUpdateTime = new Intl.DateTimeFormat('fa-IR', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(new Date(state.data.lastUpdate * 1000))
    } catch (e) {
      lastUpdateTime = new Date(state.data.lastUpdate * 1000).toLocaleTimeString('fa-IR')
    }
  }

  const serializedLatency = JSON.stringify(latencyDataMap)

  return `<!DOCTYPE html>
<html lang="fa" dir="rtl" class="light">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0">
  <title>${pageConfig.title}</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%2346DEA3'><path d='M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z'/></svg>">
  <script>
    // Suppress Tailwind JIT in-browser development warning in console
    (function() {
      const origWarn = console.warn;
      console.warn = function(...args) {
        if (args[0] && typeof args[0] === 'string' && args[0].includes('cdn.tailwindcss.com should not be used')) return;
        origWarn.apply(console, args);
      };
    })();
  </script>
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"></script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;400;500;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <script>
    tailwind.config = {
      darkMode: 'class',
      theme: {
        extend: {
          fontFamily: {
            sans: ['Vazirmatn', 'Inter', 'sans-serif'],
            mono: ['Inter', 'monospace'],
          },
          colors: {
            themeBg: '#F8F8F5',
            heading: '#272A2B',
            bodyText: '#3D4344',
            muted: '#7E8384',
            cardBg: '#ffffff',
            primaryGreen: '#46DEA3',
            greenLight: '#ADEBD3',
            greenDark: '#13A28A',
            brandLink: '#4FC5DB',
          }
        }
      }
    }
  </script>
  <style>
    *, *::before, *::after {
      box-sizing: border-box;
    }
    html, body {
      font-family: 'Vazirmatn', 'Inter', sans-serif;
      background-color: #F8F8F5;
      color: #3D4344;
      overflow-x: hidden !important;
      max-width: 100% !important;
      width: 100% !important;
    }
    body {
      position: relative;
      margin: 0;
      padding: 0;
    }
    .chart-box {
      position: relative;
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      overflow: hidden;
    }
    .chart-box canvas {
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      height: 100% !important;
      display: block;
    }
    .num { font-family: 'Inter', 'Vazirmatn', sans-serif; direction: ltr; display: inline-block; }
    .pulse-dot {
      animation: pulse-ring 2.5s cubic-bezier(0.4, 0, 0.6, 1) infinite;
    }
    @keyframes pulse-ring {
      0%, 100% { opacity: 0.8; transform: scale(1); }
      50% { opacity: 0.3; transform: scale(1.2); }
    }
    .bar-day:hover, .bar-day:active {
      transform: scaleY(1.35);
      filter: brightness(0.9);
    }
    .top-menu-blur {
      background-color: rgba(255, 255, 255, 0.85);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
    }
  </style>
</head>
<body class="min-h-screen flex flex-col antialiased selection:bg-[#ADEBD3] selection:text-[#13A28A] w-full max-w-full overflow-x-hidden">

  <!-- Header / Top Menu (Fully Mobile Responsive) -->
  <header class="border-b border-[#272A2B]/10 top-menu-blur sticky top-0 z-50 transition-all w-full">
    <div class="max-w-5xl mx-auto px-3 sm:px-6 py-2.5 sm:py-4 flex items-center justify-between gap-2.5">
      <div class="flex items-center gap-2 sm:gap-3.5 min-w-0">
        <div class="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-[#13A28A] to-[#46DEA3] p-0.5 shadow-sm sm:shadow-md shadow-[#46DEA3]/20 shrink-0">
          <div class="w-full h-full bg-white rounded-[9px] sm:rounded-[10px] flex items-center justify-center">
            <svg class="w-4 h-4 sm:w-5 sm:h-5 text-[#13A28A]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline>
            </svg>
          </div>
        </div>
        <div class="min-w-0">
          <h1 class="text-xs sm:text-lg font-bold text-[#272A2B] flex items-center gap-1.5 truncate">
            <span class="truncate">پایش پایداری سرویس‌های پتــیمار</span>
            <span class="text-[9px] sm:text-[11px] font-mono font-bold tracking-wider text-[#13A28A] bg-[#ADEBD3]/40 px-1.5 py-0.5 rounded-full border border-[#46DEA3]/40 shrink-0">LIVE</span>
          </h1>
          <p class="text-[10px] sm:text-xs text-[#7E8384] font-medium truncate">پایش آنلاین و لحظه‌ای وضعیت سامانه‌ها</p>
        </div>
      </div>

      <nav class="flex items-center gap-2 shrink-0">
        <a href="https://petimar.net" target="_blank" rel="noopener" class="px-2.5 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-white hover:bg-slate-50 text-[#272A2B] hover:text-[#4FC5DB] transition-all border border-[#272A2B]/10 shadow-sm text-xs sm:text-sm font-semibold flex items-center gap-1.5 group">
          <span class="hidden xs:inline sm:inline">وبسایت اصلی</span>
          <span class="xs:hidden sm:hidden">سایت</span>
          <svg class="w-3.5 h-3.5 text-[#7E8384] group-hover:text-[#4FC5DB] transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/>
          </svg>
        </a>
      </nav>
    </div>
  </header>

  <!-- Main Content (Constrained & Responsive) -->
  <main class="flex-1 max-w-5xl w-full min-w-0 mx-auto px-3 sm:px-6 py-5 sm:py-8 space-y-4 sm:space-y-6 overflow-hidden">

    <!-- Overall Status Banner -->
    <div class="relative overflow-hidden rounded-2xl p-4 sm:p-7 bg-white border ${
      isAllUp ? 'border-[#46DEA3]/50' : 'border-rose-400'
    } shadow-sm w-full min-w-0">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div class="flex items-center gap-3 sm:gap-4">
          <div class="relative flex items-center justify-center shrink-0">
            <span class="absolute inline-flex h-10 w-10 sm:h-12 sm:w-12 rounded-full ${
              isAllUp ? 'bg-[#ADEBD3]' : 'bg-rose-200'
            } pulse-dot"></span>
            <div class="w-8 h-8 sm:w-10 sm:h-10 rounded-full ${
              isAllUp ? 'bg-[#46DEA3]' : 'bg-rose-500'
            } flex items-center justify-center text-white shadow-md">
              ${
                isAllUp
                  ? '<svg class="w-4 h-4 sm:w-5 sm:h-5 text-slate-900" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/></svg>'
                  : '<svg class="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12"/></svg>'
              }
            </div>
          </div>
          <div class="min-w-0">
            <h2 class="text-sm sm:text-xl font-extrabold text-[#272A2B] truncate">
              ${isAllUp ? 'تمامی سامانه‌ها و سرویس‌ها پایدار هستند' : 'اختلال در برخی سرویس‌ها شناسایی شد'}
            </h2>
            <p class="text-[11px] sm:text-sm text-[#3D4344] mt-0.5">
              ${
                isAllUp
                  ? 'تمام ۵ سرویس تحت نظارت بدون اختلال و با موفقیت پاسخگو هستند.'
                  : 'تیم فنی در حال بررسی وضعیت سرویس‌های متاثر می‌باشد.'
              }
            </p>
          </div>
        </div>

        <!-- 2 Stat Boxes on mobile, flex on desktop -->
        <div class="grid grid-cols-2 gap-2 sm:flex sm:items-center sm:gap-3 text-xs w-full sm:w-auto">
          <div class="bg-[#F8F8F5] px-3 py-2 sm:px-4 sm:py-2.5 rounded-xl border border-[#272A2B]/10 text-center shadow-inner">
            <span class="text-[#7E8384] block text-[10px] sm:text-[11px] mb-0.5">سرویس‌های فعال</span>
            <span class="num text-xs sm:text-base font-bold text-[#13A28A]">${upMonitors} / ${totalMonitors}</span>
          </div>
          <div class="bg-[#F8F8F5] px-3 py-2 sm:px-4 sm:py-2.5 rounded-xl border border-[#272A2B]/10 text-center shadow-inner">
            <span class="text-[#7E8384] block text-[10px] sm:text-[11px] mb-0.5">پایداری کل</span>
            <span class="num text-xs sm:text-base font-bold text-[#13A28A]">${overallUptimeAllMonitors}%</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Monitors Section (Flex Column to Eliminate Grid Blowout) -->
    <div class="space-y-3 sm:space-y-4 w-full min-w-0">
      <div class="flex items-center justify-between text-xs sm:text-sm px-1">
        <h3 class="font-bold text-[#272A2B] text-sm sm:text-base flex items-center gap-1.5 sm:gap-2">
          <span>فهرست سرویس‌های پایش‌شده</span>
        </h3>
        <span class="text-[11px] sm:text-xs text-[#7E8384] flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full bg-[#46DEA3] animate-ping"></span>
          <span>بروزرسانی خودکار زنده</span>
        </span>
      </div>

      <!-- Monitor Cards: space-y instead of grid to guarantee zero overflow -->
      <div class="space-y-3 sm:space-y-4 w-full min-w-0 max-w-full">
        ${monitorsData
          .map(
            (m) => `
        <div class="bg-white border border-[#272A2B]/10 rounded-2xl p-3.5 sm:p-5 hover:border-[#46DEA3] transition-all shadow-sm w-full min-w-0 max-w-full overflow-hidden">
          
          <!-- Card Header (UptimeRobot Style: Name, Overall %, Operational Dot) -->
          <div class="flex items-center justify-between gap-2.5 mb-2.5 sm:mb-3 w-full min-w-0">
            <div class="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <span class="w-3 h-3 rounded-full shrink-0 ${
                m.isUp ? 'bg-[#46DEA3] ring-4 ring-[#ADEBD3]/50' : 'bg-rose-500 ring-4 ring-rose-100'
              }"></span>
              <div class="min-w-0">
                ${
                  m.statusPageLink
                    ? `<a href="${m.statusPageLink}" target="_blank" rel="noopener" class="font-bold text-[#272A2B] hover:text-[#4FC5DB] transition-colors flex items-center gap-1 text-xs sm:text-base truncate">
                        <span class="truncate">${m.name}</span>
                        <svg class="w-3 h-3 text-[#7E8384] opacity-50 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
                      </a>`
                    : `<span class="font-bold text-[#272A2B] text-xs sm:text-base block truncate">${m.name}</span>`
                }
                <p class="text-[10px] sm:text-xs text-[#7E8384] mt-0.5 truncate">${m.tooltip}</p>
              </div>
            </div>

            <div class="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              <div class="hidden sm:flex items-center gap-1.5 text-xs text-[#7E8384] bg-[#F8F8F5] px-2.5 py-1 rounded-lg border border-[#272A2B]/10">
                <svg class="w-3.5 h-3.5 text-[#7E8384]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                <span>پاسخ:</span>
                <span class="num text-[#272A2B] font-bold">${m.lastPing} ms</span>
              </div>

              <span class="px-2 py-0.5 sm:px-3 sm:py-1.5 rounded-lg text-[10px] sm:text-xs font-bold ${
                m.isUp
                  ? 'bg-[#ADEBD3]/50 text-[#13A28A] border border-[#46DEA3]/40'
                  : 'bg-rose-100 text-rose-700 border border-rose-200'
              }">
                ${m.isUp ? 'عملیاتی' : 'اختلال'}
              </span>
            </div>
          </div>

          <!-- 90-Day Uptime Bars Visualization (Like UptimeRobot in User Screenshots) -->
          <div class="pt-2 sm:pt-2.5 pb-2 sm:pb-2.5 border-t border-[#272A2B]/5 w-full min-w-0 max-w-full">
            <div class="flex items-center justify-between text-[11px] sm:text-xs text-[#7E8384] mb-1.5">
              <span id="uptime-label-${m.id}" class="truncate font-medium transition-all">پایداری ۹۰ روز گذشته</span>
              <span class="font-bold text-[#13A28A] num shrink-0">${m.overallUptime}%</span>
            </div>
            
            <!-- 90 Pill Bars: Thin, rounded-full, 100% contained -->
            <div class="flex flex-nowrap items-center gap-[1px] sm:gap-[1.5px] md:gap-[2px] h-4 sm:h-5 w-full min-w-0 max-w-full overflow-hidden">
              ${m.dailyBars
                .map(
                  (bar) => `
                <div class="flex-1 min-w-0 h-3.5 sm:h-4.5 rounded-full transition-all bar-day cursor-pointer"
                  style="background-color: ${bar.statusColor};"
                  data-info="${bar.barTitle}"
                  title="${bar.barTitle}"
                  onmouseenter="document.getElementById('uptime-label-${m.id}').innerText = this.getAttribute('data-info')"
                  onmouseleave="document.getElementById('uptime-label-${m.id}').innerText = 'پایداری ۹۰ روز گذشته'"
                  onclick="document.getElementById('uptime-label-${m.id}').innerText = this.getAttribute('data-info')"></div>
              `
                )
                .join('')}
            </div>
            
            <div class="flex justify-between text-[9px] sm:text-[11px] text-[#7E8384] mt-1 font-medium">
              <span>امروز (اکنون)</span>
              <span>۹۰ روز قبل</span>
            </div>
          </div>

          <!-- Response Time Chart (Line Chart, 100% Contained, Never Overflows) -->
          <div class="pt-2 sm:pt-2.5 border-t border-[#272A2B]/5 w-full min-w-0 max-w-full overflow-hidden">
            <div class="flex items-center justify-between text-xs text-[#7E8384] mb-1.5 px-0.5">
              <span class="font-medium flex items-center gap-1 text-[11px] sm:text-xs truncate">
                <svg class="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#13A28A] shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6"/></svg>
                <span>نمودار زمان پاسخ (۱۲ ساعت گذشته)</span>
              </span>
              <div class="flex items-center gap-1.5 shrink-0">
                <span class="sm:hidden font-mono text-[10px] font-bold text-[#13A28A] bg-[#ADEBD3]/30 px-1.5 py-0.5 rounded border border-[#46DEA3]/30">
                  ${m.lastPing} ms
                </span>
                <span class="text-[10px] text-[#7E8384] font-mono hidden xs:inline">Asia/Tehran</span>
              </div>
            </div>
            <div dir="ltr" class="chart-box h-[95px] sm:h-[120px] bg-[#F8F8F5]/60 rounded-xl p-1.5 sm:p-2 border border-[#272A2B]/5">
              <canvas id="chart-${m.id}"></canvas>
            </div>
            <div class="flex justify-between text-[9px] sm:text-[10px] text-[#7E8384] mt-1 px-1 font-medium">
              <span>اکنون</span>
              <span>۱۲ ساعت قبل</span>
            </div>
          </div>

        </div>
        `
          )
          .join('')}
      </div>
    </div>

    <!-- Incident History Section -->
    <div class="bg-white border border-[#272A2B]/10 rounded-2xl p-4 sm:p-6 shadow-sm w-full min-w-0">
      <div class="flex items-center justify-between mb-3.5 sm:mb-4">
        <h3 class="font-bold text-[#272A2B] text-sm sm:text-base flex items-center gap-1.5 sm:gap-2">
          <svg class="w-4 h-4 sm:w-5 sm:h-5 text-[#13A28A]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          <span>تاریخچه رخدادها و قطعی‌ها</span>
        </h3>
        <span class="text-[10px] sm:text-xs text-[#7E8384] font-medium">سوابق ۹۰ روز گذشته</span>
      </div>

      ${
        allIncidents.length === 0
          ? `
        <div class="p-4 sm:p-5 rounded-xl bg-[#F8F8F5] border border-[#272A2B]/10 text-center">
          <svg class="w-6 h-6 sm:w-8 sm:h-8 text-[#13A28A] mx-auto mb-1.5 opacity-80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          <p class="text-xs sm:text-sm font-semibold text-[#272A2B]">هیچ حادثه یا قطعی ثبت‌شده‌ای در ۹۰ روز گذشته وجود ندارد</p>
          <p class="text-[10px] sm:text-[11px] text-[#7E8384] mt-0.5">کلیه خدمات در پایداری کامل بوده‌اند.</p>
        </div>`
          : `
        <div class="space-y-4 w-full min-w-0">

          <!-- Section 1: Recent Days (<= 3 days) - Daily Grouped with Expandable Details -->
          <div class="space-y-2.5 sm:space-y-3 w-full min-w-0">
            <div class="flex items-center justify-between text-xs font-bold text-[#272A2B] px-0.5">
              <span class="flex items-center gap-1.5">
                <span class="w-2 h-2 rounded-full bg-[#13A28A]"></span>
                <span>رخدادهای اخیر (۳ روز گذشته)</span>
              </span>
              <span class="text-[10px] text-[#7E8384] font-medium">${recentDailyGroups.length} روز دارای سابقه</span>
            </div>

            ${
              recentDailyGroups.length === 0
                ? `
              <div class="p-3 rounded-xl bg-[#F8F8F5] border border-[#272A2B]/10 text-xs text-[#7E8384] flex items-center gap-2">
                <span class="w-2 h-2 rounded-full bg-[#46DEA3] shrink-0"></span>
                <span>در ۳ روز اخیر هیچ اختلال یا قطعی رخ نداده و تمام سرویس‌ها در پایداری کامل بوده‌اند.</span>
              </div>`
                : recentDailyGroups
                    .map(
                      (grp) => `
              <div class="p-3.5 sm:p-4 rounded-xl border bg-[#F8F8F5]/80 border-[#272A2B]/10 hover:border-[#13A28A]/40 transition-all w-full min-w-0">
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-2.5 h-2.5 rounded-full shrink-0 bg-[#13A28A]"></span>
                    <span class="font-bold text-[#272A2B] text-xs sm:text-sm">
                      ${grp.daysAgo === 0 ? 'امروز' : grp.daysAgo === 1 ? 'دیروز' : `${grp.daysAgo} روز قبل`}
                      <span class="text-[#7E8384] font-medium mr-1 text-[11px]">(${grp.shamsiDate})</span>
                    </span>
                    <span class="text-[10px] font-mono text-[#7E8384] bg-white px-2 py-0.5 rounded-full border border-[#272A2B]/10 shrink-0">
                      ${grp.dateISO}
                    </span>
                  </div>

                  <div class="self-start sm:self-center shrink-0">
                    <span class="text-[10px] sm:text-xs px-2.5 py-1 rounded-lg font-bold bg-[#ADEBD3]/50 text-[#13A28A] border border-[#46DEA3]/40">
                      رفع اختلال (مجموعاً ${grp.totalDurationMin} دقیقه در ${grp.services.length} سرویس)
                    </span>
                  </div>
                </div>

                <!-- Affected Services -->
                <div class="text-[11px] text-[#3D4344] pt-2 border-t border-[#272A2B]/5 flex flex-wrap items-center gap-1.5">
                  <span class="text-[#7E8384] text-[10px] sm:text-[11px] shrink-0 font-medium">سرویس‌های متاثر:</span>
                  ${grp.services
                    .map(
                      (s) => `
                    <span class="bg-white px-2 py-0.5 rounded-lg border border-[#272A2B]/10 text-[10px] sm:text-[11px] font-medium text-[#272A2B] inline-flex items-center gap-1">
                      <span>${s.name}</span>
                      <span class="text-rose-600 font-mono font-bold text-[10px]">(${s.durationMin} دقیقه)</span>
                    </span>
                  `
                    )
                    .join('')}
                </div>

                <!-- Primary Causes -->
                <div class="text-[10px] sm:text-[11px] text-[#7E8384] pt-2 flex items-baseline gap-1.5">
                  <span class="shrink-0 font-medium">⚠️ <strong>علت رخداد:</strong></span>
                  <span class="font-mono text-[10px] sm:text-[11px] bg-white px-2 py-0.5 rounded border border-[#272A2B]/10 text-rose-600 inline-block break-all max-w-full">
                    ${grp.reasons.join(' | ')}
                  </span>
                </div>

                <!-- Collapsible Micro-events for Recent Days -->
                ${
                  grp.items.length > 1
                    ? `
                <details class="mt-2.5 pt-2 border-t border-[#272A2B]/5 text-xs text-[#7E8384] group">
                  <summary class="cursor-pointer font-medium hover:text-[#13A28A] flex items-center gap-1 transition-colors select-none text-[11px]">
                    <span>مشاهده ریز رخدادهای ثبت‌شده این روز (${grp.items.length} مورد)</span>
                    <svg class="w-3.5 h-3.5 group-open:rotate-180 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
                  </summary>
                  <div class="mt-2 space-y-1.5">
                    ${grp.items
                      .map(
                        (it) => `
                      <div class="bg-white p-2 rounded-lg border border-[#272A2B]/10 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[10px] sm:text-[11px]">
                        <span class="font-semibold text-[#272A2B] truncate">${it.monitorName}</span>
                        <div class="flex items-center gap-2 text-[#7E8384] shrink-0 font-mono">
                          <span>${it.shamsiDate}</span>
                          <span class="text-rose-600 font-bold">${it.durationMin} دقیقه</span>
                        </div>
                      </div>
                    `
                      )
                      .join('')}
                  </div>
                </details>`
                    : ''
                }

              </div>`
                    )
                    .join('')
            }
          </div>

          <!-- Section 2: Grouped Daily Summaries (> 3 days ago) - Compact & Clean -->
          ${
            olderDailyGroups.length > 0
              ? `
          <div class="space-y-2.5 sm:space-y-3 w-full min-w-0 pt-3 border-t border-[#272A2B]/10">
            <div class="flex items-center justify-between text-xs font-bold text-[#272A2B] px-0.5">
              <span class="flex items-center gap-1.5">
                <span class="w-2 h-2 rounded-full bg-[#7E8384]"></span>
                <span>گزارش تجمیعی روزهای گذشته (بیش از ۳ روز پیش)</span>
              </span>
              <span class="text-[10px] text-[#7E8384] font-medium">${olderDailyGroups.length} روز سابقه اختلال</span>
            </div>

            ${olderDailyGroups
              .map(
                (grp) => `
              <div class="p-3.5 sm:p-4 rounded-xl border bg-[#F8F8F5]/80 border-[#272A2B]/10 hover:border-[#13A28A]/40 transition-all w-full min-w-0">
                
                <!-- Day Header -->
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-2.5 h-2.5 rounded-full shrink-0 bg-[#F59E0B]"></span>
                    <span class="font-bold text-[#272A2B] text-xs sm:text-sm">
                      ${grp.shamsiDate}
                      <span class="font-mono text-[11px] text-[#7E8384] font-normal mr-1">(${grp.dateISO})</span>
                    </span>
                    <span class="text-[10px] text-[#7E8384] bg-white px-2 py-0.5 rounded-full border border-[#272A2B]/10 shrink-0">
                      ${grp.daysAgo} روز قبل
                    </span>
                  </div>

                  <div class="self-start sm:self-center shrink-0">
                    <span class="text-[10px] sm:text-xs px-2.5 py-1 rounded-lg font-bold bg-[#ADEBD3]/50 text-[#13A28A] border border-[#46DEA3]/40">
                      مجموعاً ${grp.totalDurationMin} دقیقه اختلال در ${grp.services.length} سرویس
                    </span>
                  </div>
                </div>

                <!-- Affected Services (Pill Tags) -->
                <div class="text-[11px] text-[#3D4344] pt-2 border-t border-[#272A2B]/5 flex flex-wrap items-center gap-1.5">
                  <span class="text-[#7E8384] text-[10px] sm:text-[11px] shrink-0 font-medium">سرویس‌های متاثر:</span>
                  ${grp.services
                    .map(
                      (s) => `
                    <span class="bg-white px-2 py-0.5 rounded-lg border border-[#272A2B]/10 text-[10px] sm:text-[11px] font-medium text-[#272A2B] inline-flex items-center gap-1">
                      <span>${s.name}</span>
                      <span class="text-rose-600 font-mono font-bold text-[10px]">(${s.durationMin} دقیقه)</span>
                    </span>
                  `
                    )
                    .join('')}
                </div>

                <!-- Primary Reason -->
                <div class="text-[10px] sm:text-[11px] text-[#7E8384] pt-2 flex items-baseline gap-1.5">
                  <span class="shrink-0 font-medium">⚠️ <strong>علت رخداد:</strong></span>
                  <span class="font-mono text-[10px] sm:text-[11px] bg-white px-2 py-0.5 rounded border border-[#272A2B]/10 text-rose-600 inline-block break-all max-w-full">
                    ${grp.reasons.join(' | ')}
                  </span>
                </div>

              </div>
            `
              )
              .join('')}
          </div>`
              : ''
          }

        </div>`
      }
    </div>

  </main>

  <!-- Footer -->
  <footer class="border-t border-[#272A2B]/10 bg-white py-4 sm:py-6 text-xs text-[#7E8384] w-full">
    <div class="max-w-5xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-right">
      
      <!-- Last Check: RTL Styled -->
      <div class="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs" dir="rtl">
        <span class="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full bg-[#46DEA3] shadow-sm"></span>
        <span class="text-[#7E8384]">آخرین بررسی:</span>
        <span class="font-semibold text-[#272A2B]">${lastUpdateTime}</span>
      </div>

      <!-- Studio Attribution -->
      <div class="text-[11px] sm:text-xs text-[#7E8384] flex items-center gap-1" dir="rtl">
        <span>طراحی و توسعه توسط:</span>
        <a href="https://dashsquid.com" target="_blank" rel="noopener" class="font-bold text-[#4FC5DB] hover:underline">
          DashSquid Studio
        </a>
      </div>

    </div>
  </footer>

  <script>
    // Injected Latency Data from D1 Storage
    window.LATENCY_DATA = ${serializedLatency};

    // Render Charts
    document.addEventListener('DOMContentLoaded', () => {
      const dataMap = window.LATENCY_DATA || {};
      const isMobile = window.innerWidth < 640;
      
      Object.keys(dataMap).forEach(id => {
        const canvas = document.getElementById('chart-' + id);
        if (!canvas) return;

        let points = dataMap[id] || [];
        if (points.length === 0) return;

        // Downsample points on mobile to guarantee smooth performance and zero container expansion
        if (isMobile && points.length > 30) {
          const step = Math.ceil(points.length / 30);
          points = points.filter((_, idx) => idx % step === 0 || idx === points.length - 1);
        }

        const labels = points.map(p => {
          const d = new Date(p.time * 1000);
          return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Tehran' });
        });
        const values = points.map(p => p.ping);
        const locations = points.map(p => p.loc);

        new Chart(canvas, {
          type: 'line',
          data: {
            labels: labels,
            datasets: [{
              data: values,
              borderColor: '#13A28A',
              backgroundColor: 'rgba(173, 235, 211, 0.25)',
              borderWidth: isMobile ? 1.5 : 2,
              fill: true,
              tension: 0.35,
              pointRadius: isMobile ? 1 : 2,
              pointHoverRadius: 4,
              pointHoverBackgroundColor: '#13A28A',
              pointHoverBorderColor: '#ffffff',
              pointHoverBorderWidth: 2,
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            resizeDelay: 100,
            animation: false,
            interaction: {
              mode: 'index',
              intersect: false,
            },
            plugins: {
              legend: { display: false },
              tooltip: {
                backgroundColor: '#272A2B',
                titleColor: '#ffffff',
                bodyColor: '#ADEBD3',
                titleFont: { family: 'Inter, sans-serif', size: isMobile ? 10 : 11 },
                bodyFont: { family: 'Inter, sans-serif', size: isMobile ? 11 : 12, weight: 'bold' },
                padding: isMobile ? 6 : 8,
                cornerRadius: 8,
                displayColors: false,
                callbacks: {
                  label: function(context) {
                    const idx = context.dataIndex;
                    const loc = locations[idx] || '';
                    return context.parsed.y + ' ms (' + loc + ')';
                  }
                }
              }
            },
            scales: {
              x: {
                reverse: true,
                grid: {
                  color: 'rgba(39, 42, 43, 0.05)',
                  drawBorder: false,
                },
                ticks: {
                  color: '#7E8384',
                  font: { family: 'Inter, sans-serif', size: isMobile ? 9 : 10 },
                  maxRotation: 0,
                  maxTicksLimit: isMobile ? 3 : 6,
                  autoSkip: true,
                }
              },
              y: {
                beginAtZero: true,
                grid: {
                  color: 'rgba(39, 42, 43, 0.05)',
                  drawBorder: false,
                },
                ticks: {
                  color: '#7E8384',
                  font: { family: 'Inter, sans-serif', size: isMobile ? 9 : 10 },
                  maxTicksLimit: isMobile ? 3 : 4,
                  callback: function(val) { return val + ' ms'; }
                }
              }
            }
          }
        });
      });
    });

    // Live Auto Refresh every 45 seconds (silent)
    setInterval(async () => {
      try {
        await fetch('/api/data');
      } catch (e) {}
    }, 45000);
  </script>
</body>
</html>`
}
