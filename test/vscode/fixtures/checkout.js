dataLayer.push({
  event: 'purchase',
  ecommerce: {
    transaction_id: order.id,
    value: '120.50',
    items: [{ item_id: 'A', price: 120.5 }]
  }
});
