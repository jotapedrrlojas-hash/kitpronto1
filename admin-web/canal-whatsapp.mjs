// Link do Canal do WhatsApp (Painel → Página inicial → "Canal do WhatsApp"). Usado pela loja e pelo painel.
// Só aceita o endereço oficial de um canal; qualquer outro link vira '' e o botão não aparece na loja.
export function canalWhatsapp(valor) {
  const m = /^(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]{10,60})\/?(?:[?#]\S*)?$/i.exec(typeof valor === 'string' ? valor.trim() : '');
  return m ? 'https://whatsapp.com/channel/' + m[1] : '';
}

/** Canal oficial da loja: vale enquanto o painel nunca salvou este campo. Salvo vazio = botão desligado. */
export const CANAL_PADRAO = 'https://whatsapp.com/channel/0029Vb9ri4oFy72B27S0a42d';
export const canalSalvo = (valor) => (valor === undefined ? CANAL_PADRAO : canalWhatsapp(valor));
