// Un proyecto de ejemplo con los patrones típicos: helpers exportados, alias @/, constantes,
// hooks, varios dataLayers, gtag y librerías.
export const PROJECT = {
  '/app/index.html': `<html><head>
<script>(function(w,d,s,l,i){w[l]=w[l]||[];})(window,document,'script','dataLayer','GTM-ABC123');</script>
<script>(function(w,d,s,l,i){w[l]=w[l]||[];})(window,document,'script','dataLayerShop','GTM-XYZ789');</script>
</head><body><script type="module" src="/src/main.js"></script></body></html>`,
  '/app/src/constants/events.ts': `
export const EVENTS = { PURCHASE: 'purchase', LOGIN: 'login' } as const;
export enum Checkout { Begin = 'begin_checkout' }`,
  '/app/src/utils/tracking.js': `
export const sendToData = (eventName, payload) => {
  window.dataLayer.push({ event: eventName, event_data: payload });
};
export function trackLogin(method) {
  sendToData('login', { method });
}`,
  '/app/src/utils/ecommerce.js': `
export const sendEcommerce = (name, ecommerce) => {
  window.dataLayer.push({ ecommerce: null });
  window.dataLayer.push({ event: name, ecommerce });
};`,
  '/app/src/utils/index.js': `export * from './tracking';
export { sendEcommerce as pushEcommerce } from './ecommerce';`,
  '/app/src/shop/analytics.ts': `
export default function trackShop(name: string, data: Record<string, unknown>) {
  window.dataLayerShop.push({ event: name, ...data });
}`,
  '/app/src/hooks/useTracking.js': `
import { useCallback } from 'react';
import { sendToData } from '@/utils/tracking';
export function useTracking(section) {
  const track = useCallback((name, data) => sendToData(name, { section, ...data }), [section]);
  return { track };
}`,
  '/app/src/pages/Checkout.jsx': `
import { pushEcommerce } from '../utils';
import { EVENTS, Checkout } from '@/constants/events';
import shop from '@/shop/analytics';
export function CheckoutPage({ order }) {
  pushEcommerce(Checkout.Begin, { currency: 'PEN', value: order.total, items: order.items });
  const pay = () => pushEcommerce(EVENTS.PURCHASE, { transaction_id: order.id, value: order.total });
  shop('shop_checkout', { step: 2 });
  return <button onClick={pay}>Pagar</button>;
}`,
  '/app/src/pages/Login.jsx': `
import { trackLogin, sendToData } from '@/utils';
import { useTracking } from '../hooks/useTracking';
export function Login({ provider, eventName }) {
  const { track } = useTracking('auth');
  trackLogin(provider);
  track('form_start', { form: 'login' });
  sendToData(eventName, {});
  return null;
}`,
  '/app/src/legacy.js': `
dataLayer.push({ event: 'page_view', page_type: 'home' });
dataLayer.push({ user_id: '123' });
gtag('config', 'G-TEST123');
gtag('event', 'sign_up', { method: 'email' });`,
  '/app/src/next.jsx': `
import { sendGTMEvent } from '@next/third-parties/google';
export const Promo = () => <button onClick={() => sendGTMEvent({ event: 'select_promotion', promotion_id: 'p1' })} />;`,
  '/app/src/unrelated.js': 'export const sum = (a, b) => a + b;',
};
