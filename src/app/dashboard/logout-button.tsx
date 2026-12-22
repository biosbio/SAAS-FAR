'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  clearOfflineSession,
  clearSessionMarks,
  identityStillCurrent,
  IDENTITY_KEY,
  logoutFailureMessage,
  noteIdentity,
  readQueue,
  type OfflineIdentity,
} from '@/lib/offline-search';

/**
 * Liga o armazenamento offline do POS a quem tem sessão. Corre antes de
 * qualquer ecrã do painel ler cópias/fila: se o utilizador ou a farmácia
 * mudou, as cópias do anterior são apagadas e sincronizações em voo são
 * invalidadas. Sem farmácia (suporte), limpa tudo o que é offline.
 *
 * Se outra aba fizer logout ou entrar com outra conta, esta aba deixa
 * de mostrar a sessão antiga: recarrega o layout do servidor, que
 * redireciona para o login ou mostra o novo utilizador.
 */
export function OfflineStorageGuard({
  identity,
}: {
  identity: OfflineIdentity | null;
}) {
  const router = useRouter();

  // Escrita síncrona na primeira renderização no cliente: os efeitos dos
  // ecrãs filhos correm antes dos do pai, por isso a identidade tem de
  // estar certa antes de qualquer efeito ler o armazenamento.
  useState(() => {
    if (typeof window === 'undefined') return null;
    if (identity) noteIdentity(identity);
    else clearOfflineSession();
    return null;
  });

  useEffect(() => {
    if (identity) noteIdentity(identity);
    else clearOfflineSession();
  }, [identity]);

  useEffect(() => {
    const onStorage = () => {
      // A identidade guardada já não é a desta página: sessão terminada
      // ou trocada noutra aba. Não continuar a apresentar a antiga.
      const stillMine = identity
        ? identityStillCurrent(identity)
        : readQueueIdentityAbsent();
      if (!stillMine) {
        clearSessionMarks();
        router.refresh();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [identity, router]);

  return null;
}

function readQueueIdentityAbsent(): boolean {
  try {
    return window.localStorage.getItem(IDENTITY_KEY) === null;
  } catch {
    return true;
  }
}

export function LogoutButton() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={loading}
        onClick={async () => {
          // Vendas guardadas não são apagadas ao sair (são dinheiro por
          // registar), mas ficam ligadas a quem as fez e invisíveis para
          // o próximo utilizador. Avisar antes de sair.
          const pending = readQueue().items.length;
          if (
            pending > 0 &&
            !window.confirm(
              `Há ${pending} venda(s) guardada(s) neste dispositivo por sincronizar. ` +
                'Elas ficam ligadas à sua conta e só sincronizam quando voltar a entrar. Sair mesmo assim?',
            )
          ) {
            return;
          }
          setError(null);
          setLoading(true);
          let response: Response;
          try {
            response = await fetch('/api/auth/logout', { method: 'POST' });
          } catch {
            // Falha de rede: NÃO apresentar como saiu. A sessão pode
            // continuar ativa no servidor; cópias e UI ficam como estão
            // para a pessoa tentar outra vez.
            setLoading(false);
            setError(logoutFailureMessage(null));
            return;
          }
          if (!response.ok) {
            setLoading(false);
            setError(logoutFailureMessage(response.status));
            return;
          }
          // Só com o logout confirmado pelo servidor é que se apagam as
          // cópias/identidade locais e se sai do painel.
          clearOfflineSession();
          router.replace('/login');
          router.refresh();
        }}
        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-60"
      >
        {loading ? 'A sair…' : 'Sair'}
      </button>
      {error ? (
        <span
          role="alert"
          className="max-w-64 text-right text-xs font-medium text-red-700"
        >
          {error}
        </span>
      ) : null}
    </span>
  );
}
