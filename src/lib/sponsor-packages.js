// Founding sponsor packages. Biz is early and free for everyone, so
// these are flat enquiry/test prices only: no audience size, reach,
// impressions, clicks, or revenue is promised. The server copy in
// server/ads/packages.js is the pricing truth and a test keeps the two
// lists identical.
export const SPONSOR_PACKAGES = [
  {
    id: "founding-test",
    name: "Founding Test",
    priceDollars: 10,
    days: 7,
    priority: 100,
    blurb: "A one-week test of the single sponsored card, in rotation with house cards.",
    includes: ["One sponsored card below an answer", "One context category", "Aggregate impressions + clicks report"],
  },
  {
    id: "founding-starter",
    name: "Founding Starter",
    priceDollars: 25,
    days: 30,
    priority: 200,
    blurb: "Thirty days in the founding rotation while Biz grows.",
    includes: ["One sponsored card below an answer", "One context category", "Aggregate impressions + clicks report", "Pause any time; unused days stay paused, not lost"],
  },
  {
    id: "founding-partner",
    name: "Founding Partner",
    priceDollars: 50,
    days: 30,
    priority: 300,
    blurb: "Thirty days with first rotation among founding sponsors in your category.",
    includes: ["One sponsored card below an answer", "Up to two context categories", "First rotation among founding sponsors", "Aggregate impressions + clicks report"],
  },
];

export const SPONSOR_BLOCKLIST = [
  "Gambling, betting, and casino offers",
  "Adult, dating, or sexual content",
  "Crypto, forex, get-rich-quick, MLM, or guaranteed-income schemes",
  "Loans, debt relief, credit repair, or other predatory finance",
  "Health cures, weight-loss, supplements with medical claims, or before/after photos",
  "Alcohol, tobacco, or vaping",
  "Weapons, political campaigning, or impersonation of another brand",
  "Fake reviews, fake discounts, countdown pressure, or deceptive claims",
  "Anything aimed at under-18s, or that needs personal/conversation data",
];
