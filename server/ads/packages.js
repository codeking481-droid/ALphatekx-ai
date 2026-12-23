// Founding sponsor packages: flat enquiry/test prices for an early,
// free-for-everyone Biz. No audience, reach, click, or revenue promise
// is attached to any package. Mirror of src/lib/sponsor-packages.js;
// service.test.js asserts the two stay identical.
export const SPONSOR_PACKAGES = [
  { id: 'founding-test', name: 'Founding Test', priceDollars: 10, days: 7, priority: 100, maxCategories: 1 },
  { id: 'founding-starter', name: 'Founding Starter', priceDollars: 25, days: 30, priority: 200, maxCategories: 1 },
  { id: 'founding-partner', name: 'Founding Partner', priceDollars: 50, days: 30, priority: 300, maxCategories: 2 },
]

export function sponsorPackage(id) {
  return SPONSOR_PACKAGES.find((item) => item.id === id) || null
}
