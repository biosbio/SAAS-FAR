import { describe, expect, it } from 'vitest';
import {
  searchCachedCustomers,
  searchCachedProducts,
  type CachedCustomer,
  type CachedProduct,
} from '../src/lib/offline-search';

const products: CachedProduct[] = [
  {
    id: '1',
    sku: 'PARA500-20',
    barcode: '5601234500011',
    name: 'Paracetamol 500 mg 20 comp',
    unit: 'cx',
    sale_price: '350',
    tax_rate: '0',
    stock: '48',
    requires_prescription: false,
  },
  {
    id: '2',
    sku: 'AMOX500-16',
    barcode: '5601234500028',
    name: 'Amoxicilina 500 mg 16 cáps',
    unit: 'cx',
    sale_price: '1200',
    tax_rate: '0',
    stock: '18',
    requires_prescription: true,
  },
];

const customers: CachedCustomer[] = [
  { id: 'c1', name: 'Maria José', phone: '955 123 456' },
  { id: 'c2', name: 'João Semedo', phone: '966000111' },
];

describe('pesquisa offline no catálogo guardado', () => {
  it('encontra por nome sem acentos', () => {
    expect(searchCachedProducts(products, 'amoxicilina')).toHaveLength(1);
    expect(searchCachedProducts(products, 'caps')[0]?.id).toBe('2');
  });

  it('código de barras exato vem primeiro e sozinho', () => {
    const found = searchCachedProducts(products, '5601234500011');
    expect(found).toHaveLength(1);
    expect(found[0]?.sku).toBe('PARA500-20');
  });

  it('encontra por SKU parcial', () => {
    expect(searchCachedProducts(products, 'para500')).toHaveLength(1);
  });

  it('termo vazio não devolve nada', () => {
    expect(searchCachedProducts(products, '  ')).toEqual([]);
  });
});

describe('pesquisa offline de clientes guardados', () => {
  it('encontra por nome sem acentos', () => {
    expect(searchCachedCustomers(customers, 'jose')[0]?.id).toBe('c1');
  });

  it('encontra por telefone', () => {
    expect(searchCachedCustomers(customers, '966000')[0]?.id).toBe('c2');
  });
});
