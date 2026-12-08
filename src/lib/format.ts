const XOF = new Intl.NumberFormat('pt-PT', {
  style: 'currency',
  currency: 'XOF',
  maximumFractionDigits: 0,
});

export function formatXof(value: string | number | null | undefined): string {
  const numeric =
    typeof value === 'string' ? Number(value) : (value ?? Number.NaN);

  return XOF.format(Number.isFinite(numeric) ? numeric : 0);
}

const DATE_TIME = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const DATE = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export function formatDateTime(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : DATE_TIME.format(date);
}

export function formatDate(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : DATE.format(date);
}

export function formatNumber(value: number | string): string {
  const numeric = typeof value === 'string' ? Number(value) : value;
  return new Intl.NumberFormat('pt-PT').format(
    Number.isFinite(numeric) ? numeric : 0,
  );
}
