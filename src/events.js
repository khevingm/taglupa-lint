// Eventos recomendados de GA4 para el autocompletado, con sus parámetros principales.
// https://developers.google.com/analytics/devguides/collection/ga4/reference/events
export const GA4_EVENTS = [
  { name: 'add_payment_info', params: ['currency', 'value', 'payment_type', 'items'], ecommerce: true },
  { name: 'add_shipping_info', params: ['currency', 'value', 'shipping_tier', 'items'], ecommerce: true },
  { name: 'add_to_cart', params: ['currency', 'value', 'items'], ecommerce: true },
  { name: 'add_to_wishlist', params: ['currency', 'value', 'items'], ecommerce: true },
  { name: 'begin_checkout', params: ['currency', 'value', 'coupon', 'items'], ecommerce: true },
  { name: 'purchase', params: ['transaction_id', 'currency', 'value', 'tax', 'shipping', 'coupon', 'items'], ecommerce: true },
  { name: 'refund', params: ['transaction_id', 'currency', 'value', 'items'], ecommerce: true },
  { name: 'remove_from_cart', params: ['currency', 'value', 'items'], ecommerce: true },
  { name: 'select_item', params: ['item_list_id', 'item_list_name', 'items'], ecommerce: true },
  { name: 'select_promotion', params: ['promotion_id', 'promotion_name', 'creative_name', 'items'], ecommerce: true },
  { name: 'view_cart', params: ['currency', 'value', 'items'], ecommerce: true },
  { name: 'view_item', params: ['currency', 'value', 'items'], ecommerce: true },
  { name: 'view_item_list', params: ['item_list_id', 'item_list_name', 'items'], ecommerce: true },
  { name: 'view_promotion', params: ['promotion_id', 'promotion_name', 'creative_name', 'items'], ecommerce: true },
  { name: 'generate_lead', params: ['currency', 'value', 'lead_source'] },
  { name: 'qualify_lead', params: ['currency', 'value'] },
  { name: 'disqualify_lead', params: ['currency', 'value', 'disqualified_lead_reason'] },
  { name: 'working_lead', params: ['currency', 'value', 'lead_status'] },
  { name: 'close_convert_lead', params: ['currency', 'value'] },
  { name: 'close_unconvert_lead', params: ['currency', 'value', 'unconvert_lead_reason'] },
  { name: 'login', params: ['method'] },
  { name: 'sign_up', params: ['method'] },
  { name: 'search', params: ['search_term'] },
  { name: 'select_content', params: ['content_type', 'content_id'] },
  { name: 'share', params: ['method', 'content_type', 'item_id'] },
  { name: 'page_view', params: ['page_location', 'page_title', 'page_referrer'] },
  { name: 'view_search_results', params: ['search_term'] },
  { name: 'file_download', params: ['file_name', 'file_extension', 'link_url'] },
  { name: 'form_start', params: ['form_id', 'form_name'] },
  { name: 'form_submit', params: ['form_id', 'form_name'] },
  { name: 'video_start', params: ['video_title', 'video_url', 'video_provider'] },
  { name: 'video_progress', params: ['video_title', 'video_percent'] },
  { name: 'video_complete', params: ['video_title', 'video_url'] },
  { name: 'join_group', params: ['group_id'] },
  { name: 'earn_virtual_currency', params: ['virtual_currency_name', 'value'] },
  { name: 'spend_virtual_currency', params: ['virtual_currency_name', 'value', 'item_name'] },
  { name: 'tutorial_begin', params: [] },
  { name: 'tutorial_complete', params: [] },
  { name: 'level_start', params: ['level_name'] },
  { name: 'level_end', params: ['level_name', 'success'] },
  { name: 'level_up', params: ['level', 'character'] },
  { name: 'post_score', params: ['score', 'level', 'character'] },
  { name: 'unlock_achievement', params: ['achievement_id'] },
  { name: 'exception', params: ['description', 'fatal'] },
];

// Texto antes del cursor que pide un nombre de evento:  event: 'add_   o   gtag('event', 'add_
const EVENT_KEY = /\bevent\s*:\s*['"`]([\w]*)$/;
const GTAG_EVENT = /\bgtag\s*\(\s*(['"])event\1\s*,\s*['"`]([\w]*)$/;

// Devuelve lo que ya se escribió del nombre, o null si el cursor no está en un nombre de evento.
export function eventNamePrefix(linePrefix) {
  const key = EVENT_KEY.exec(linePrefix);
  if (key) return key[1];
  const gtag = GTAG_EVENT.exec(linePrefix);
  return gtag ? gtag[2] : null;
}
