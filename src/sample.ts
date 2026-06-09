import type { RowInput } from './types.ts';

export const SAMPLE_ROWS: RowInput[] = [
  { storeId: 'store-london-01', coffeeType: 'LATTE', price: '3.50', currency: 'EUR', loyaltyCardId: 'card-001' },
  { storeId: 'store-london-01', coffeeType: 'ESPRESSO', price: '2.00', currency: 'EUR', loyaltyCardId: 'card-002' },
  { storeId: 'store-london-01', coffeeType: 'cappuccino', price: '3.25', currency: 'eur', loyaltyCardId: 'card-003' },
  { storeId: 'store-paris-02', coffeeType: 'FLAT_WHITE', price: '4.10', currency: 'EUR', loyaltyCardId: 'card-101' },
  { storeId: 'store-paris-02', coffeeType: 'COLD_BREW', price: '4.50', currency: 'EUR', loyaltyCardId: 'card-102, regular' },
  { storeId: 'store-paris-02', coffeeType: 'MOCHA', price: '0', currency: 'EUR', loyaltyCardId: 'card-103' },
  { storeId: 'store-berlin-03', coffeeType: 'UNICORN_FRAPPE', price: '5.00', currency: 'EUR', loyaltyCardId: 'card-201' },
  { storeId: 'store-berlin-03', coffeeType: 'AMERICANO', price: '2.75', currency: 'EURO', loyaltyCardId: 'card-202' },
  { storeId: 'store-berlin-03', coffeeType: 'CORTADO', price: '2.40', currency: '', loyaltyCardId: 'card-203' },
  { storeId: 'store-madrid-04', coffeeType: 'DOUBLE_ESPRESSO', price: '2.90', currency: 'USD', loyaltyCardId: 'card-301' },
  { storeId: 'store-madrid-04', coffeeType: 'MACCHIATO', price: '2.99', currency: 'GBP', loyaltyCardId: 'card-302' },
];
