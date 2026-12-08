import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'SAAS-FAR — Gestão de Farmácias',
  description:
    'Sistema de gestão para farmácias da Guiné-Bissau: vendas, stock, lotes e caixa.',
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="pt">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        {children}
      </body>
    </html>
  );
}
