import { MaintenanceConfig, PageConfig, WorkerConfig } from './types/config'

const pageConfig: PageConfig = {
  // Title for your status page
  title: 'Service Stability | وضعیت پایداری سرویس‌های پتــیمار',
  // Links shown at the header of your status page
  links: [
    { link: 'https://petimar.net', label: 'وبسایت اصلی' },
  ],
}

const workerConfig: WorkerConfig = {
  // Define all your monitors here
  monitors: [
    // a. وب‌سایت و بلاگ اصلی پتــیمار
    {
      id: 'petimar_net_website',
      name: 'وب‌سایت و بلاگ اصلی پتــیمار',
      method: 'GET',
      target: 'https://petimar.net',
      tooltip: 'سایت اصلی و پایگاه مقالات پتــیمار',
      statusPageLink: 'https://petimar.net',
      expectedCodes: [200],
      timeout: 10000,
      headers: {
        'User-Agent': 'Petimar-UptimeFlare-Monitor/1.0',
      },
    },

    // b. دامنه اپ پتیمار
    {
      id: 'petimar_app_website',
      name: 'دامنه اپ پتیمار',
      method: 'GET',
      target: 'https://petimar.app',
      tooltip: 'دامنه اختصاصی اپلیکیشن و وب‌اپ پتیمار',
      statusPageLink: 'https://petimar.app',
      expectedCodes: [200, 301, 302],
      timeout: 10000,
      headers: {
        'User-Agent': 'Petimar-UptimeFlare-Monitor/1.0',
      },
    },

    // c. سرویس کوتاه‌کننده لینک اختصاصی پتیمار
    {
      id: 'petimar_short_link',
      name: 'سرویس کوتاه‌کننده لینک اختصاصی پتیمار',
      method: 'GET',
      target: 'https://ptmr.cc',
      tooltip: 'سامانه ریدایرکت سریع و کوتاه‌ساز لینک',
      statusPageLink: 'https://ptmr.cc',
      expectedCodes: [200],
      timeout: 10000,
      headers: {
        'User-Agent': 'Petimar-UptimeFlare-Monitor/1.0',
      },
    },

    // d. سرور ارسال ایمیل‌های تراکنشی (No public link for security)
    {
      id: 'petimar_smtp_service',
      name: 'سرور ارسال ایمیل‌های تراکنشی',
      method: 'TCP_PING',
      target: 'mail.petimar.net:587',
      tooltip: 'پروتکل SMTP جهت ارسال فاکتور و اعلان‌ها',
      statusPageLink: '',
      timeout: 5000,
    },

    // e. سرویس ارسال پیامک‌های وب‌سرویس (No public link or token leak for security)
    {
      id: 'mellipayamak_sms_service',
      name: 'سرویس ارسال پیامک‌های وب‌سرویس',
      method: 'GET',
      target: 'https://console.melipayamak.com/api/receive/credit/c2b8767f0a1b4c43b9c27e3515021a67',
      expectedCodes: [200],
      responseKeyword: 'عملیات موفق',
      tooltip: 'سامانه ارسال کدهای تایید و پیامک‌های اطلاع‌رسانی',
      statusPageLink: '',
      timeout: 10000,
      headers: {
        'User-Agent': 'Petimar-UptimeFlare-Monitor/1.0',
      },
    },
  ],

  // Telegram alert notification settings for dual recipients
  notification: {
    webhook: [
      {
        url: 'https://api.telegram.org/bot9235185859:AAEe4jAd5E-o6sDvoxToNxfy0-btckzH_ts/sendMessage',
        payloadType: 'x-www-form-urlencoded',
        payload: {
          chat_id: '91701266',
          text: '$MSG',
        },
        timeout: 10000,
      },
      {
        url: 'https://api.telegram.org/bot9235185859:AAEe4jAd5E-o6sDvoxToNxfy0-btckzH_ts/sendMessage',
        payloadType: 'x-www-form-urlencoded',
        payload: {
          chat_id: '39905995',
          text: '$MSG',
        },
        timeout: 10000,
      },
    ],
    timeZone: 'Asia/Tehran',
    gracePeriod: 2, // Alert after 2 consecutive failed minutes
  },

  // State update cooldown in minutes
  kvWriteCooldownMinutes: 3,
}

// Scheduled maintenances (empty by default)
const maintenances: MaintenanceConfig[] = []

export { pageConfig, workerConfig, maintenances }
