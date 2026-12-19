import { AdminAccessError } from './admin-access.mjs';
import { site } from './store-config.mjs';

const pageSize = 25;
const maxPage = 1000;
const states = new Map([['draft','Rascunho'],['published','Publicado'],['scheduled','Agendado']]);
const stocks = new Map([['empty','Sem variantes ativas'],['unlimited','Ilimitado'],['finite','Finito'],['mixed','Misto']]);
const accessRoles = new Set(['store_admin','superadmin']);
const safeHeaders = {
  'Cache-Control':'no-store',
  'Referrer-Policy':'same-origin',
  'X-Robots-Tag':'noindex, nofollow',
  'X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const sql = `
SELECT slug, product_name, category_name, state, stock_mode, variant_count, active_count
FROM sports.admin_catalog_products
WHERE ($1::text IS NULL OR state = $1)
ORDER BY created_at DESC, slug ASC
LIMIT $2 OFFSET $3`;
const esc = v => String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const document = (title,body) => '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+` | ${site.name}</title><link rel="stylesheet" href="/admin/style.css"><main><a href="/admin">Voltar ao painel</a><h1>`+title+'</h1>'+body+'</main></html>';
const bounded = (v,max) => typeof v==='string' && v.length<=max && v.length>0;
const slugOk = v => bounded(v,100) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v);
const int = v => Number.isSafeInteger(v) && v>=0;
const rowOk = r => r && slugOk(r.slug) && bounded(r.product_name,500) && bounded(r.category_name,150) &&
  states.has(r.state) && stocks.has(r.stock_mode) && int(r.variant_count) && int(r.active_count)
  && r.active_count<=r.variant_count && ((r.active_count===0)===(r.stock_mode==='empty'));
const safePath = v => typeof v==='string' && /^\/admin\/[a-z0-9-]+$/.test(v);
const pageLink = (path,state,page) => {
  const params=new URLSearchParams();
  if(state)params.set('estado',state);
  if(page>1)params.set('pagina',String(page));
  const suffix=params.toString();
  return path+(suffix?'?'+suffix:'');
};

function view(path,state,page,rows,next){
  const options=[['','Todos os estados'],...states].map(([value,text])=>'<option value="'+value+'"'+(value===state?' selected':'')+'>'+text+'</option>').join('');
  const list=rows.map(r=>'<li><strong>'+esc(r.product_name)+'</strong><p>'+esc(r.category_name)+' · '+states.get(r.state)+' · Estoque: '+stocks.get(r.stock_mode)+'<br>Variantes: '+r.variant_count+' · Ativas: '+r.active_count+'<br>Identificador: <code>'+r.slug+'</code></p></li>').join('');
  const paging=(page>1||next)?'<nav aria-label="Paginação">'+(page>1?'<a href="'+esc(pageLink(path,state,page-1))+'">Anterior</a> · ':'')+'Página '+page+(next? ' · <a href="'+esc(pageLink(path,state,page+1))+'">Próxima</a>':'')+'</nav>':'';
  return document('Catálogo administrativo','<form action="'+path+'" method="get"><label for="estado">Estado</label><select id="estado" name="estado">'+options+'</select> <button>Filtrar</button></form>'+(list?'<ul>'+list+'</ul>':'<p>Nenhum produto encontrado.</p>')+paging);
}

/**
 * Opt-in only: app.get(path, createAdminCatalogHandler({ requireAdmin: guard, db, path }));
 * Host must pass the same verified-session guard used by createAdminApp, not a client role.
 * Database role must have access to the administrative listing view, not base catalog tables.
 */
export function createAdminCatalogHandler({requireAdmin,db,path='/admin/catalogo'}={}){
  if(typeof requireAdmin!=='function'||!db||typeof db.query!=='function'||!safePath(path))throw new TypeError('Configuração de catálogo administrativo inválida.');
  return async function adminCatalog(req,res){
    res.set(safeHeaders);
    const send=(status,title,detail)=>res.status(status).type('html').send(document(title,'<p>'+detail+'</p>'));
    try {
      const actor=await requireAdmin(req,'catalog:manage');
      if(!actor?.subjectId||!accessRoles.has(actor.role))return send(403,'Acesso não autorizado','A conta não pode acessar este painel.');
      const {estado,pagina}=req.query??{};
      if((estado!==undefined && estado!=='' && !states.has(estado))||
         (pagina!==undefined && (typeof pagina!=='string'||!(/^[1-9][0-9]{0,3}$/).test(pagina)||Number(pagina)>maxPage)))
        return send(400,'Filtro inválido','Selecione um estado ou número de página válido.');
      const state=estado||'', page=pagina===undefined?1:Number(pagina);
      const {rows}=await db.query(sql,[state||null,pageSize+1,(page-1)*pageSize]);
      if(!Array.isArray(rows)||rows.length>pageSize+1||!rows.every(r=>rowOk(r)&&(!state||r.state===state)))throw new Error('Lista administrativa indisponível');
      return res.status(200).type('html').send(view(path,state,page,rows.slice(0,pageSize),rows.length>pageSize&&page<maxPage));
    } catch(error) {
      if(error instanceof AdminAccessError && error.status===401)return send(401,'Autenticação necessária','Entre no painel administrativo para continuar.');
      if(error instanceof AdminAccessError && error.status===403)return send(403,'Acesso não autorizado','A conta não pode acessar este painel.');
      return send(503,'Catálogo indisponível','Tente novamente mais tarde.');
    }
  };
}
