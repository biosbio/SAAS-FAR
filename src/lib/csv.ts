/**
 * Escapa uma célula CSV (delimitador ';', mas seguro também se o ficheiro
 * for importado com vírgula/tab — achado 88):
 * - formula injection: se o primeiro carácter não-branco/não-controlo for
 *   = + - @ | % prefixa-se com apóstrofo (números negativos legítimos
 *   passam). Caracteres de controlo antes do sinal (=HYPERLINK escondido
 *   atrás de \x01) também são neutralizados;
 * - aspas quando a célula contém ; , tab, aspas ou quebra de linha, para
 *   um nome como "x,=HYPERLINK(...)" nunca se partir em duas células.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);

  const stripped = text.replace(/^[\s\u0000-\u001f\u007f\ufeff]+/, '');
  if (
    /^[=+\-@|%]/.test(stripped) &&
    !/^-?\d+([.,]\d+)?$/.test(stripped)
  ) {
    text = `'${text}`;
  }

  return /[";,\t\n\r]/.test(text)
    ? `"${text.replace(/"/g, '""')}"`
    : text;
}
