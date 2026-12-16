/* =========================================================
   StoreScout settings – edit these values.
   The Supabase "anon public" key is safe to put here: it only
   allows what the security rules in supabase/setup.sql allow.
   NEVER put the "service_role" key in this file.
   ========================================================= */
window.SS_CONFIG = {
  // From Supabase → Project Settings → API. Leave empty to run without accounts (open mode).
  supabaseUrl: 'https://lyckgohxkwgholtektil.supabase.co',
  supabaseAnonKey: 'sb_publishable_u3__HkbpoBgUX8RdUXRaAQ_xJ-PFhV4',

  // What the upgrade screen shows
  appName: 'StoreScout',
  price: '$25',                   // shown on the upgrade screen
  pricePeriod: 'month',
  trialDays: 3,                       // keep the same as trial_days in setup.sql

  // Support contact and the message shown until Paystack is connected
  ownerTelegram: 'https://t.me/Storescouts',   // Support button (Telegram)
  paymentInstructions: 'Card payments are being set up. Please check back soon, or contact support.',
  bankDetails: '',                    // e.g. 'Bank: GTBank · Account name: Your Name · Account no: 0123456789'

  // Card payments with Paystack (card only). Leave the key empty until your Paystack account is ready.
  // When set, the upgrade screen shows only "Pay with card" and accounts unlock automatically.
  paystackPublicKey: 'pk_live_6fee309a427261d9fe12f96d331d45bffca2d94b',              // pk_test_... while testing, then pk_live_...
  paystackAmount: 3750000,               // price in cents: $25.00 = 2500. Must match PLAN_AMOUNT on Cloudflare
  paystackCurrency: 'NGN',

  // Platforms that are collected now; every other platform shows as "Coming soon"
  livePlatforms: ['Shopify', 'WordPress', 'Magento', 'Ecwid', 'Wix'],

  // How many stores to load at most (keeps the page fast)
  maxStoresToLoad: 30000,
};
