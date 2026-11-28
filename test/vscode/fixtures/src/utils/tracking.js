export const sendToData = (eventName, payload) => {
  window.dataLayer.push({ event: eventName, event_data: payload });
};
