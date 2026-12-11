/* =========================================================
   StoreScout settings – edit these values.
   The Supabase "anon public" key is safe to put here: it only
   allows what the security rules in supabase/setup.sql allow.
   NEVER put the "service_role" key in this file.
   ========================================================= */
window.SS_CONFIG = {
  // From Supabase → Project Settings → API. Leave empty to run without accounts (open mode).
  supabaseUrl: '',
  supabaseAnonKey: '',

  // What the upgrade screen shows
  appName: 'StoreScout',
  price: '₦15,000',                   // shown on the upgrade screen
  pricePeriod: 'month',
  trialDays: 3,                       // keep the same as trial_days in setup.sql

  // How people pay you until Paystack is connected
  ownerWhatsApp: '',                  // your WhatsApp number with country code, digits only, e.g. 2348012345678
  paymentInstructions: 'Send your payment by bank transfer, then message us on WhatsApp with your account email. We will activate your account within a few hours.',
  bankDetails: '',                    // e.g. 'Bank: GTBank · Account name: Your Name · Account no: 0123456789'

  // Card payments with Paystack (card only). Leave the key empty until your Paystack account is ready.
  // When set, the upgrade screen shows only "Pay with card" and accounts unlock automatically.
  paystackPublicKey: '',              // pk_test_... while testing, then pk_live_...
  paystackAmount: 1500000,            // price in kobo/cents: ₦15,000 = 1500000. Must match PLAN_AMOUNT on Cloudflare
  paystackCurrency: 'NGN',

  // How many stores to load at most (keeps the page fast)
  maxStoresToLoad: 30000,
};
