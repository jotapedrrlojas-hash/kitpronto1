/**
 * Rotas do painel que precisam de segredo do servidor (a chave do CPF nunca vai para o banco nem para o navegador).
 *  - POST /api/painel/cpf { acao: 'ver', numero }        → CPF do comprador (registrado na Auditoria)
 *  - POST /api/painel/cpf { acao: 'salvar', numero, cpf } → grava/corrige o CPF (ex.: pedido manual do WhatsApp)
 *  - POST /api/painel/pagamento { acao: 'conferir', numero, aceitarRevisao? } → relê a cobrança no gateway e aplica o resultado
 *  - POST /api/painel/pagamento { acao: 'pendentes' }   → confere os pedidos recentes que ainda aguardam pagamento
 *  - POST /api/painel/mercadopago { acao: 'listar'|'configurar'|'gerar'|'ler', tipo: 'liberacoes'|'extrato', ... }
 *      → relatórios oficiais do Mercado Pago (saldo a liberar e extrato); somente leitura, nada move dinheiro
 *  - POST /api/painel/migracoes { acao: 'estado' | 'sql', arquivo?, reverter? } → o que já rodou no banco e o SQL para copiar
 * Autenticação: token de sessão do Supabase (o mesmo do painel) + perfil ativo em sports.admins.
 */
import { validCpf } from './loja-checkout.mjs';
import { encryptCpf, decryptCpf, formatarCpf, chaveValida } from './cpf-cripto.mjs';
import { conferirMigracoes, resumoMigracoes, lerArquivo, reversoes } from './migracoes.mjs';
import { TIPOS, ErroMp, lerCsv, resumoLiberacoes, resumoExtrato, ligarReferencias } from './mercadopago-relatorios.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERFIS_CPF = ['superadmin', 'store_admin', 'gerente', 'atendimento'];
const PERFIS_PAGAMENTO = ['superadmin', 'store_admin', 'gerente', 'atendimento'];
// Confirmar um pagamento em revisão (ex.: pago depois do prazo) é decisão de quem administra a loja.
const PERFIS_ACEITAR_REVISAO = ['superadmin', 'store_admin', 'gerente'];
// Saldo e extrato da conta do Mercado Pago: informação financeira da empresa.
export const PERFIS_MP_RELATORIOS = ['superadmin', 'store_admin', 'gerente'];
// Banco de dados (mesmo perfil da tela Configurações → Banco de dados).
const PERFIS_MIGRACOES = ['superadmin'];
const PASTA_MIGRACOES = new URL('../db/migrations/', import.meta.url);
const PASTA_REVERTER = new URL('../db/reverter/', import.meta.url);

/** pagamentos: () => ({ recheckPayment, recheckPending }) do checkout, ou null quando o checkout está desligado. */
export function createPainelRoutes({ db, auth, express, panelOrigins = [], cpfKey = null, pagamentos = () => null, mpRelatorios = () => null }) {
  const router = express.Router();
  const cors = (req, res) => {
    const origin = req.get('origin');
    if (origin && panelOrigins.includes(origin)) {
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '600', Vary: 'Origin' });
    }
    res.set('Cache-Control', 'no-store');
  };
  async function admin(req, res, perfis, negado = 'Seu perfil não pode ver ou alterar o CPF.') {
    const m = /^Bearer ([\w.-]{8,4000})$/.exec(req.get('authorization') ?? '');
    if (!m) { res.status(401).json({ ok: false, mensagem: 'Entre no painel novamente.' }); return null; }
    try {
      const { data, error } = await auth.getUser(m[1]);
      if (error || !UUID.test(data?.user?.id ?? '')) { res.status(401).json({ ok: false, mensagem: 'Sessão expirada. Entre no painel novamente.' }); return null; }
      const { rows: [adm] } = await db.query('SELECT role::text AS role FROM sports.admins WHERE subject_id = $1 AND active', [data.user.id]);
      if (!perfis.includes(adm?.role)) { res.status(403).json({ ok: false, mensagem: negado }); return null; }
      req.perfil = adm.role;
      return data.user.id;
    } catch {
      res.status(503).json({ ok: false, mensagem: 'Não foi possível conferir o acesso agora.' });
      return null;
    }
  }

  router.options('/api/painel/cpf', (req, res) => { cors(req, res); res.status(204).end(); });
  router.post('/api/painel/cpf', express.json({ limit: '2kb' }), async (req, res) => {
    cors(req, res);
    const quem = await admin(req, res, PERFIS_CPF);
    if (!quem) return;
    if (!chaveValida(cpfKey)) return res.status(503).json({ ok: false, mensagem: 'CPF desligado: cadastre CPF_ENCRYPTION_KEY (32+ caracteres) nas variáveis da Vercel e publique a loja de novo.' });
    const { acao, numero } = req.body ?? {};
    if (!/^\d{1,12}$/.test(String(numero ?? ''))) return res.status(400).json({ ok: false, mensagem: 'Pedido inválido.' });
    const { rows: [p] } = await db.query(`SELECT d.order_id, d.cpf_ciphertext FROM sports.orders o JOIN sports.order_private_details d ON d.order_id = o.id
      WHERE o.order_number = $1`, [String(numero)]);
    if (!p) return res.status(404).json({ ok: false, mensagem: 'Pedido sem dados do comprador.' });
    if (acao === 'ver') {
      if (!p.cpf_ciphertext) return res.json({ ok: true, cpf: null, mensagem: 'CPF não registrado neste pedido.' });
      let cpf;
      try { cpf = decryptCpf(p.cpf_ciphertext, cpfKey); } catch { return res.status(500).json({ ok: false, mensagem: 'Não foi possível ler o CPF (a chave CPF_ENCRYPTION_KEY foi trocada?).' }); }
      await db.query("INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, 'ver_cpf', $2)", [quem, String(numero)]);
      return res.json({ ok: true, cpf: formatarCpf(cpf) });
    }
    if (acao === 'salvar') {
      const cpf = String(req.body?.cpf ?? '').replace(/\D/g, '');
      if (!validCpf(cpf)) return res.status(400).json({ ok: false, mensagem: 'CPF inválido.' });
      await db.query('UPDATE sports.order_private_details SET cpf_ciphertext = $2 WHERE order_id = $1', [p.order_id, encryptCpf(cpf, cpfKey)]);
      await db.query("INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, 'salvar_cpf', $2)", [quem, String(numero)]);
      return res.json({ ok: true, mensagem: 'CPF salvo (criptografado).' });
    }
    return res.status(400).json({ ok: false, mensagem: 'Ação inválida.' });
  });

  // Texto para o painel de cada resultado da conferência.
  const TEXTO = {
    confirmado: 'Pagamento confirmado pelo gateway. O pedido foi para "A preparar".',
    revisao: 'O gateway diz que está pago, mas a confirmação automática foi barrada (ex.: pago depois do prazo do Pix). Confira o valor no gateway e confirme manualmente.',
    pendente: 'O gateway ainda mostra este pagamento como pendente (não pago).',
    expirado: 'A cobrança expirou no gateway sem pagamento.',
    recusado: 'O gateway recusou este pagamento.',
    cancelado: 'A cobrança foi cancelada no gateway.',
    estornado: 'O pagamento foi estornado no gateway.',
    nao_encontrado: 'O gateway não encontrou a cobrança deste pedido.',
    sem_cobranca: 'Este pedido não tem cobrança registrada.',
    sem_gateway: 'O gateway desta cobrança não está ligado no servidor da loja.',
    ja_processado: 'Este pedido não está mais aguardando pagamento.',
  };
  router.options('/api/painel/pagamento', (req, res) => { cors(req, res); res.status(204).end(); });
  router.post('/api/painel/pagamento', express.json({ limit: '2kb' }), async (req, res) => {
    cors(req, res);
    const quem = await admin(req, res, PERFIS_PAGAMENTO, 'Seu perfil não pode conferir pagamentos.');
    if (!quem) return;
    const api = pagamentos();
    if (!api) return res.status(503).json({ ok: false, mensagem: 'O checkout está desligado no servidor da loja.' });
    const { acao, numero } = req.body ?? {};
    try {
      if (acao === 'pendentes') return res.json({ ok: true, ...(await api.recheckPending()) });
      if (acao !== 'conferir') return res.status(400).json({ ok: false, mensagem: 'Ação inválida.' });
      if (!/^\d{1,12}$/.test(String(numero ?? ''))) return res.status(400).json({ ok: false, mensagem: 'Pedido inválido.' });
      const aceitarRevisao = req.body.aceitarRevisao === true;
      if (aceitarRevisao && !PERFIS_ACEITAR_REVISAO.includes(req.perfil)) {
        return res.status(403).json({ ok: false, mensagem: 'Só administrador ou gerente pode confirmar um pagamento em revisão.' });
      }
      const { rows: [o] } = await db.query('SELECT id FROM sports.orders WHERE order_number = $1', [String(numero)]);
      if (!o) return res.status(404).json({ ok: false, mensagem: 'Pedido não encontrado.' });
      const r = await api.recheckPayment(o.id, { aceitarRevisao, origem: 'painel', actorId: quem });
      await db.query('INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, $2, $3)',
        [quem, aceitarRevisao ? 'pagamento.confirmar_revisao' : 'pagamento.conferir', String(numero)]).catch(() => {});
      return res.json({ ok: true, ...r, mensagem: TEXTO[r.situacao] ?? 'Conferência concluída.' });
    } catch (error) {
      console.error('painel.pagamento', error?.code ?? 'SEM_CODIGO');
      return res.status(502).json({ ok: false, mensagem: 'Não foi possível consultar o gateway agora. Tente de novo em instantes.' });
    }
  });
  router.options('/api/painel/mercadopago', (req, res) => { cors(req, res); res.status(204).end(); });
  router.post('/api/painel/mercadopago', express.json({ limit: '2kb' }), async (req, res) => {
    cors(req, res);
    const quem = await admin(req, res, PERFIS_MP_RELATORIOS, 'Seu perfil não pode ver o saldo e o extrato do Mercado Pago.');
    if (!quem) return;
    const mp = mpRelatorios();
    if (!mp) return res.status(503).json({ ok: false, mensagem: 'Mercado Pago desligado: cadastre MERCADOPAGO_ACCESS_TOKEN nas variáveis da Vercel e publique a loja de novo.' });
    const { acao, tipo: chave, inicio, fim, arquivo } = req.body ?? {};
    const tipo = TIPOS[chave];
    if (!tipo) return res.status(400).json({ ok: false, mensagem: 'Relatório inválido.' });
    try {
      if (acao === 'listar') {
        const config = await mp.config(tipo);
        if (!config) return res.json({ ok: true, configurado: false, relatorios: [], exemplo: Boolean(mp.exemplo) });
        return res.json({ ok: true, configurado: true, relatorios: await mp.listar(tipo), exemplo: Boolean(mp.exemplo) });
      }
      if (acao === 'configurar') {
        await mp.configurar(tipo);
        await db.query('INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, $2, $3)', [quem, 'mercadopago.relatorio_configurar', tipo]).catch(() => {});
        return res.json({ ok: true, mensagem: 'Relatório ativado na sua conta do Mercado Pago. Agora gere o primeiro período.' });
      }
      if (acao === 'gerar') {
        await mp.gerar(tipo, inicio, fim);
        await db.query('INSERT INTO sports.admin_audit (actor_id, action, entity_id) VALUES ($1, $2, $3)', [quem, 'mercadopago.relatorio_gerar', `${tipo}:${inicio}..${fim}`]).catch(() => {});
        return res.json({ ok: true, mensagem: 'Pedido enviado. O Mercado Pago gera o arquivo em segundo plano: atualize a lista em alguns minutos.' });
      }
      if (acao === 'ler') {
        const linhas = lerCsv(await mp.baixar(tipo, arquivo));
        const r = tipo === TIPOS.liberacoes ? resumoLiberacoes(linhas) : resumoExtrato(linhas);
        await ligarReferencias(db, r.itens);
        return res.json({ ok: true, arquivo, exemplo: Boolean(mp.exemplo), ...r });
      }
      return res.status(400).json({ ok: false, mensagem: 'Ação inválida.' });
    } catch (error) {
      if (error instanceof ErroMp) return res.status(error.status === 401 || error.status === 403 ? 502 : error.status).json({ ok: false, mensagem: error.message });
      console.error('painel.mercadopago', error?.code ?? 'SEM_CODIGO');
      return res.status(502).json({ ok: false, mensagem: 'Não foi possível consultar o Mercado Pago agora. Tente de novo em instantes.' });
    }
  });
  router.options('/api/painel/migracoes', (req, res) => { cors(req, res); res.status(204).end(); });
  router.post('/api/painel/migracoes', express.json({ limit: '1kb' }), async (req, res) => {
    cors(req, res);
    const quem = await admin(req, res, PERFIS_MIGRACOES, 'Só o dono da conta vê as migrações do banco.');
    if (!quem) return;
    const { acao, arquivo, reverter } = req.body ?? {};
    try {
      if (acao === 'estado') {
        const lista = await conferirMigracoes(db);
        const rev = await reversoes(PASTA_REVERTER);
        for (const m of lista) m.reversao = rev.has(m.arquivo);
        return res.json({ ok: true, migracoes: lista, ...resumoMigracoes(lista), conferido: new Date().toISOString() });
      }
      if (acao === 'sql') {
        const sql = reverter === true ? await lerArquivo(PASTA_REVERTER, arquivo, '_down.sql') : await lerArquivo(PASTA_MIGRACOES, arquivo);
        if (sql == null) return res.status(404).json({ ok: false, mensagem: 'Arquivo não encontrado no servidor. Abra-o em db/migrations no repositório.' });
        return res.json({ ok: true, arquivo, sql });
      }
      return res.status(400).json({ ok: false, mensagem: 'Ação inválida.' });
    } catch (error) {
      console.error('painel.migracoes', error?.code ?? 'SEM_CODIGO');
      return res.status(502).json({ ok: false, mensagem: 'Não foi possível conferir o banco agora.' });
    }
  });
  return router;
}
