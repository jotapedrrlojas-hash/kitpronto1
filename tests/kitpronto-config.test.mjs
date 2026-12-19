// Fase 1 do Kit Pronto: marca, frete e painel vêm do ambiente; nada da SportsChuteiras fica no código que roda.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { shippingOptionsFrom, reaisToCents, site, statementDescriptor, defaultWhatsappMessage, rastrocode } from '../server/store-config.mjs';
import { checkoutSettings } from '../server/loja-checkout.mjs';
import { configPainel, conexaoJs, indexComCsp, manifestComNome } from '../admin-web/build.mjs';

test('frete: só do ambiente, sem prazo ou preço padrão', () => {
  assert.deepEqual(shippingOptionsFrom({}), []);
  assert.deepEqual(shippingOptionsFrom({ FRETE_GRATIS_DIAS: '5-7' }).map((o) => [o.id, o.cents, o.prazo]), [['gratis', 0, '5 a 7 dias']]);
  assert.deepEqual(shippingOptionsFrom({ FRETE_EXPRESSO_DIAS: '2', FRETE_EXPRESSO_VALOR: '24,90' }).map((o) => [o.id, o.cents, o.prazo]), [['expresso', 2490, 'até 2 dias']]);
  assert.deepEqual(shippingOptionsFrom({ FRETE_EXPRESSO_DIAS: '2' }), [], 'expresso sem valor não entra');
  for (const [v, c] of [['30', 3000], ['30,5', 3050], ['30.00', 3000], [' 9,99 ', 999], ['0', null], ['-1', null], ['abc', null], [undefined, null]]) assert.equal(reaisToCents(v), c, String(v));
});

test('checkout não liga sem frete (os testes usam o frete de exemplo de tests/ambiente.mjs)', async () => {
  const env = { CHECKOUT_ENABLED: 'true', APP_ORIGIN: 'https://loja.example.test', MERCADOPAGO_PUBLIC_KEY: 'TEST-x', MERCADOPAGO_ACCESS_TOKEN: 'TEST-1-2-3' };
  assert.doesNotMatch(checkoutSettings(env).error ?? '', /frete/);
  // Processo novo, sem FRETE_*: o store-config lê o ambiente ao carregar.
  const { execFileSync } = await import('node:child_process');
  const semFrete = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FRETE_')));
  const codigo = `const { checkoutSettings } = await import(${JSON.stringify(new URL('../server/loja-checkout.mjs', import.meta.url).href)});
    const { pendingConfiguration } = await import(${JSON.stringify(new URL('../server/store-config.mjs', import.meta.url).href)});
    console.log(JSON.stringify({ erro: checkoutSettings(${JSON.stringify(env)}).error, pendente: pendingConfiguration().some((p) => p.startsWith('FRETE_')) }));`;
  const saida = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', codigo], { env: semFrete, encoding: 'utf8' }));
  assert.match(saida.erro, /opções de frete/);
  assert.equal(saida.pendente, true);
});

test('marca: nome, slogan, fatura e WhatsApp com o padrão Kit Pronto e nada da loja antiga', () => {
  assert.equal(site.name, 'Kit Pronto');
  assert.equal(statementDescriptor, 'KIT PRONTO');
  assert.ok(statementDescriptor.length <= 13);
  assert.match(defaultWhatsappMessage(), /site da Kit Pronto/);
  assert.equal(site.support.hours, '', 'sem horário inventado');
  assert.equal(rastrocode.widgetSrc, null, 'sem widget de outra conta');
});

test('código que roda não cita a SportsChuteiras nem os domínios dela', async () => {
  const pastas = ['server', 'server/assets', 'admin-web', 'api', 'rastrear-pedido'];
  const achados = [];
  for (const pasta of pastas) {
    for (const f of await readdir(new URL(`../${pasta}/`, import.meta.url))) {
      if (!/\.(m?js|html|css|json|webmanifest)$/.test(f)) continue;
      const texto = await readFile(new URL(`../${pasta}/${f}`, import.meta.url), 'utf8');
      if (/sports\s?chuteiras|começa\s*(<br>)?\s*(<span>)?\s*nos seus pés|nneaotdeglzugxyecztz/i.test(texto)) achados.push(`${pasta}/${f}`);
    }
  }
  assert.deepEqual(achados, []);
});

test('painel: build exige as variáveis e gera conexão, CSP e manifesto com elas', async () => {
  assert.throws(() => configPainel({}), /PAINEL_SUPABASE_URL.*PAINEL_LOJA_URL.*PAINEL_SUPABASE_PUBLISHABLE_KEY/);
  assert.throws(() => configPainel({ PAINEL_SUPABASE_URL: 'http://x.supabase.co', PAINEL_LOJA_URL: 'https://loja.test', PAINEL_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abcdefgh' }), /PAINEL_SUPABASE_URL/);
  const cfg = configPainel({ PAINEL_SUPABASE_URL: 'https://novo.supabase.co/', PAINEL_LOJA_URL: 'https://www.loja.test', PAINEL_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abcdefgh', PAINEL_NOME: 'Kit <Pronto>' });
  assert.deepEqual(cfg, { endpoint: 'https://novo.supabase.co', loja: 'https://www.loja.test', key: 'sb_publishable_abcdefgh', nome: 'Kit Pronto' });
  assert.match(conexaoJs(cfg), /export const endpoint="https:\/\/novo\.supabase\.co";\nexport const loja="https:\/\/www\.loja\.test";/);
  const html = indexComCsp(await readFile(new URL('../admin-web/index.html', import.meta.url), 'utf8'), cfg);
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /connect-src 'self' https:\/\/novo\.supabase\.co https:\/\/www\.loja\.test;/);
  assert.match(csp, /img-src 'self' data: blob: https:\/\/www\.loja\.test https:\/\/novo\.supabase\.co;/);
  const manifest = JSON.parse(manifestComNome(await readFile(new URL('../admin-web/manifest.webmanifest', import.meta.url), 'utf8'), cfg));
  assert.equal(manifest.name, 'Kit Pronto · Painel');
  // O conexao.js do repositório não aponta para banco nenhum.
  assert.match(await readFile(new URL('../admin-web/conexao.js', import.meta.url), 'utf8'), /export const endpoint = '';/);
  const vercel = JSON.parse(await readFile(new URL('../admin-web/vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual([vercel.buildCommand, vercel.outputDirectory], ['node build.mjs', 'dist']);
});

test('logo provisório: selo SVG com as iniciais do nome e nome por extenso, sem imagem da loja antiga', async () => {
  const { brandInitials, brandSvg, brandLockup, brandBadge } = await import('../server/store-markup.mjs');
  assert.equal(brandInitials('Kit Pronto'), 'KP');
  assert.equal(brandInitials('Ábaco'), 'A');
  assert.equal(brandInitials('<script>'), 'S');
  assert.match(brandSvg('Kit Pronto'), /<svg[^>]*aria-label="Kit Pronto"[^]*>KP<\/text><\/svg>$/);
  assert.equal(brandLockup(), '<a class="brand" href="/" aria-label="Kit Pronto: página inicial"><img class="brand-mark" src="/assets/marca.svg" width="40" height="40" alt="" decoding="async"><span class="brand-text">Kit <em>Pronto</em></span></a>');
  assert.match(brandBadge(), /src="\/assets\/marca\.svg"/);
});

test('rodapé: o slogan grande vem de STORE_SLOGAN', async () => {
  const { footSlogan } = await import('../server/store-markup.mjs');
  assert.equal(footSlogan('Material escolar pronto já'), '<p class="foot-slogan">MATERIAL ESCOLAR<br><span>PRONTO JÁ</span></p>');
  assert.equal(footSlogan(''), '');
  assert.equal(footSlogan('<b>'), '<p class="foot-slogan">&lt;B&gt;</p>');
});
