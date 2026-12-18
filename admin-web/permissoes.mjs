// Quem abre as telas de produtos em lote (o banco confere de novo). Separado para o menu não carregar as telas inteiras.
const PERFIS = ['superadmin', 'store_admin', 'gerente', 'estoque'];
export const podeEditarLote = (ctx) => PERFIS.includes(ctx.role) && ctx.pode('catalogo');
export const podeImportarPastas = podeEditarLote;
